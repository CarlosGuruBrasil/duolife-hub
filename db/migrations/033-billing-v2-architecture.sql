-- Migração 033: Arquitetura de cobranças v2 (Asaas) — ADITIVA E NÃO DESTRUTIVA
--
-- Objetivo: permitir que o modelo novo (entrada avulsa + parcelamento do saldo para boleto,
-- Pix à vista e cartão nativo) coexista permanentemente com o modelo legado (parcelamento
-- nativo único do Asaas), sem alterar nenhum dado financeiro existente.
--
-- Garantias:
--   * Nenhum DROP, nenhum DELETE, nenhum UPDATE de valores, IDs externos ou vencimentos.
--   * Todas as ordens já existentes passam a ser identificadas como 'legacy' (via DEFAULT da
--     nova coluna, sem reescrever a tabela no PostgreSQL 11+). Nenhum ID externo, valor, vencimento
--     ou histórico é tocado.
--   * O billing_model é definido UMA VEZ, na criação da ordem, e nunca é alterado depois: todos os
--     fluxos (webhook, conciliação, saldo, inadimplência) seguem o modelo persistido, mesmo que a
--     chave billing_v2_enabled seja desligada posteriormente.
--   * Colunas novas em tabelas existentes são todas anuláveis ou com DEFAULT seguro.
--   * Tabelas novas usam ON DELETE RESTRICT para impedir que rotinas antigas de expurgo apaguem
--     o histórico das ordens v2 por cascata.

-- ---------------------------------------------------------------------------------------------
-- 1. Identificação persistida da arquitetura financeira de cada ordem
-- ---------------------------------------------------------------------------------------------
-- Valores:
--   legacy                  -> qualquer ordem criada antes da v2 ou pelo fluxo antigo (inalterada)
--   boleto_entry_balance_v2 -> boleto parcelado: entrada avulsa + parcelamento do saldo
--   single_v2               -> cobrança única à vista (Pix ou boleto 1x) criada pela v2
--   card_native_v2          -> cartão de crédito com parcelamento nativo, criado pela v2
ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS billing_model TEXT NOT NULL DEFAULT 'legacy';

-- Agrupamento externo (installment do Asaas) do SALDO no modelo boleto_entry_balance_v2.
-- Mantido separado de external_installment_id para que rotinas legadas (que tratam
-- external_installment_id como "o carnê da cotação") nunca confundam o saldo com o contrato todo.
ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS balance_external_installment_id TEXT;

CREATE INDEX IF NOT EXISTS payment_orders_billing_model ON payment_orders (billing_model);
CREATE INDEX IF NOT EXISTS payment_orders_balance_installment ON payment_orders (balance_external_installment_id);

-- ---------------------------------------------------------------------------------------------
-- 2. Metadados adicionais das cobranças reais (todas anuláveis — legado permanece NULL)
-- ---------------------------------------------------------------------------------------------
-- billing_role: 'entry' | 'balance' | 'single' | 'card' (NULL = legado)
ALTER TABLE payment_installments ADD COLUMN IF NOT EXISTS billing_role TEXT;
-- Data efetiva do pagamento informada pelo Asaas (clientPaymentDate/paymentDate), distinta de
-- paid_at (instante em que a DuoLife registrou a confirmação).
ALTER TABLE payment_installments ADD COLUMN IF NOT EXISTS effective_payment_date DATE;
-- Instante em que o Asaas informou o cancelamento do REGISTRO BANCÁRIO do boleto
-- (PAYMENT_BANK_SLIP_CANCELLED). Não significa cancelamento da cobrança nem do contrato.
ALTER TABLE payment_installments ADD COLUMN IF NOT EXISTS bank_slip_cancelled_at TIMESTAMPTZ;
-- Cancelamento ADMINISTRATIVO na DuoLife (não implica bloqueio do pagamento no Asaas).
ALTER TABLE payment_installments ADD COLUMN IF NOT EXISTS admin_cancelled_at TIMESTAMPTZ;
ALTER TABLE payment_installments ADD COLUMN IF NOT EXISTS admin_cancel_reason TEXT;
-- Coluna notes já é usada pelo código de inadimplência; garante a existência em bases antigas.
ALTER TABLE payment_installments ADD COLUMN IF NOT EXISTS notes TEXT;

-- ---------------------------------------------------------------------------------------------
-- 3. Cronograma contratual completo (parcelas previstas ainda sem cobrança no Asaas)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS payment_schedule_items (
  id                     TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  payment_order_id       TEXT NOT NULL REFERENCES payment_orders(id) ON DELETE RESTRICT,
  cotacao_id             TEXT NOT NULL,
  sequence               INTEGER NOT NULL,              -- numeração contratual: 1 = entrada
  role                   TEXT NOT NULL,                 -- 'entry' | 'balance' | 'single'
  amount                 NUMERIC(12,2) NOT NULL,
  due_date               DATE NOT NULL,                 -- vencimento contratual original (imutável)
  status                 TEXT NOT NULL DEFAULT 'scheduled', -- scheduled | issued | not_issued_cancelled
  payment_installment_id TEXT REFERENCES payment_installments(id) ON DELETE RESTRICT,
  external_payment_id    TEXT,
  asaas_due_date         DATE,                          -- vencimento efetivamente registrado no Asaas
  notes                  TEXT,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (payment_order_id, sequence)
);
CREATE INDEX IF NOT EXISTS payment_schedule_items_cotacao ON payment_schedule_items (cotacao_id);
CREATE UNIQUE INDEX IF NOT EXISTS payment_schedule_items_external
  ON payment_schedule_items (external_payment_id) WHERE external_payment_id IS NOT NULL;
-- Relação 1:1 entre parcela prevista e cobrança efetivamente emitida (sem duplicidade).
-- Relatórios financeiros continuam lendo apenas payment_installments (cobranças reais); o cronograma
-- é informativo e nunca deve ser somado junto com as cobranças.
CREATE UNIQUE INDEX IF NOT EXISTS payment_schedule_items_installment
  ON payment_schedule_items (payment_installment_id) WHERE payment_installment_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------
-- 4. Controle idempotente da emissão do saldo (uma linha por ordem = trava lógica)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS billing_balance_issuances (
  payment_order_id        TEXT PRIMARY KEY REFERENCES payment_orders(id) ON DELETE RESTRICT,
  cotacao_id              TEXT NOT NULL,
  -- awaiting_entry | issuing | unknown | failed | issued | needs_review | not_issued_cancelled
  status                  TEXT NOT NULL DEFAULT 'awaiting_entry',
  correlation_id          TEXT NOT NULL DEFAULT gen_random_uuid()::text,
  attempts                INTEGER NOT NULL DEFAULT 0,
  locked_until            TIMESTAMPTZ,
  entry_paid_at           TIMESTAMPTZ,
  entry_effective_date    DATE,
  external_installment_id TEXT,
  last_error              TEXT,
  last_request            JSONB NOT NULL DEFAULT '{}',
  last_response           JSONB NOT NULL DEFAULT '{}',
  requested_at            TIMESTAMPTZ,
  issued_at               TIMESTAMPTZ,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS billing_balance_issuances_status ON billing_balance_issuances (status);

-- ---------------------------------------------------------------------------------------------
-- 5. Ocorrências financeiras para análise (ponto de integração do futuro sistema de tickets)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS financial_occurrences (
  id                     TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  cotacao_id             TEXT,
  payment_order_id       TEXT,
  payment_installment_id TEXT,
  external_payment_id    TEXT,
  occurrence_type        TEXT NOT NULL,
  severity               TEXT NOT NULL DEFAULT 'warning', -- info | warning | critical
  status                 TEXT NOT NULL DEFAULT 'open',    -- open | in_review | resolved | rejected
  amount                 NUMERIC(12,2),
  details                JSONB NOT NULL DEFAULT '{}',
  dedup_key              TEXT NOT NULL UNIQUE,
  ticket_id              TEXT,                              -- reservado para o sistema de chamados
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at            TIMESTAMPTZ,
  resolved_by            TEXT,
  resolution_note        TEXT
);
CREATE INDEX IF NOT EXISTS financial_occurrences_open ON financial_occurrences (created_at DESC) WHERE status IN ('open', 'in_review');
CREATE INDEX IF NOT EXISTS financial_occurrences_cotacao ON financial_occurrences (cotacao_id);

-- ---------------------------------------------------------------------------------------------
-- 6. Tentativas de pagamento com cartão (limite por contratação, histórico preservado)
--    Nunca armazenar número completo, CVV ou validade do cartão.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS card_payment_attempts (
  id                  TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  cotacao_id          TEXT NOT NULL,
  payment_order_id    TEXT,
  external_payment_id TEXT,
  source              TEXT NOT NULL,          -- 'api' | 'webhook'
  outcome             TEXT NOT NULL,          -- approved | refused | pending_risk_analysis | communication_error | unknown
  counts_as_refusal   BOOLEAN NOT NULL DEFAULT FALSE,
  card_brand          TEXT,
  card_last4          TEXT,
  error_code          TEXT,
  error_message       TEXT,
  dedup_key           TEXT UNIQUE,
  raw                 JSONB NOT NULL DEFAULT '{}',
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS card_payment_attempts_cotacao ON card_payment_attempts (cotacao_id, created_at);

-- ---------------------------------------------------------------------------------------------
-- 7. Solicitações de troca de modalidade (rastreabilidade da decisão)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS payment_modality_change_requests (
  id                    TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  cotacao_id            TEXT NOT NULL,
  payment_order_id      TEXT,
  from_billing_type     TEXT,
  to_billing_type       TEXT NOT NULL,
  to_installment_count  INTEGER NOT NULL DEFAULT 1,
  original_due_date     DATE,
  tolerance_deadline    DATE,
  -- auto_approved | pending_broker_review | approved | rejected | blocked | executed
  status                TEXT NOT NULL,
  decision_reason       TEXT,
  requested_by          TEXT,
  decided_by            TEXT,
  decided_at            TIMESTAMPTZ,
  decision_note         TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS payment_modality_change_requests_cotacao ON payment_modality_change_requests (cotacao_id, created_at DESC);
-- No máximo uma solicitação aberta por contratação (bloqueio de cobranças concorrentes)
CREATE UNIQUE INDEX IF NOT EXISTS payment_modality_change_requests_one_open
  ON payment_modality_change_requests (cotacao_id) WHERE status IN ('pending_broker_review', 'approved', 'auto_approved');

-- ---------------------------------------------------------------------------------------------
-- 8. Arquivo de histórico financeiro: cópia integral de linhas antes de qualquer remoção física
--    realizada por rotinas de manutenção (regerar cobrança, correção de contrato, expurgos).
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS financial_record_archive (
  id           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  source_table TEXT NOT NULL,
  source_id    TEXT NOT NULL,
  cotacao_id   TEXT,
  reason       TEXT NOT NULL,
  payload      JSONB NOT NULL,
  archived_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS financial_record_archive_cotacao ON financial_record_archive (cotacao_id, archived_at DESC);
