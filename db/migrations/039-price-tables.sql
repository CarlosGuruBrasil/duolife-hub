-- Migração 039: tabela de preços, faixas de desconto e comissões por produto
--
-- Desenho: docs/superpowers/specs/2026-12-09-tabela-precos-por-produto-design.md (§4, §11.15 e §14).
-- Esta migração só cria a estrutura. Nada no cálculo de venda, contrato ou Asaas lê estas tabelas.
-- Aditiva: não altera nenhuma tabela existente.
--
-- Precisão (decisão D-B): valores em NUMERIC(14,6) e taxas em NUMERIC(9,6). Nada é arredondado ao gravar;
-- só a tela e os relatórios arredondam. O valor arredondado da planilha é o valor principal.
--
-- Tabela publicada/arquivada é imutável: edição = nova versão em rascunho.
-- As regras de integridade levantam SQLSTATE 23000 com mensagem em português (a API as devolve ao usuário).

CREATE TABLE IF NOT EXISTS price_tables (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  name TEXT NOT NULL DEFAULT 'Tabela padrão',
  iof_rate NUMERIC(9,6) NOT NULL DEFAULT 0.0738 CHECK (iof_rate >= 0),
  interest_month NUMERIC(9,6) NOT NULL DEFAULT 0 CHECK (interest_month >= 0),      -- 0.02 = 2% a.m.
  interest_from_installments INTEGER NOT NULL DEFAULT 2 CHECK (interest_from_installments BETWEEN 2 AND 12),  -- juros só de N parcelas em diante (RC Advogados: 5; 2x-4x sem juros)
  interest_party TEXT,                                                              -- obrigatório se interest_month > 0
  max_installments INTEGER NOT NULL DEFAULT 6 CHECK (max_installments BETWEEN 1 AND 12),
  allowed_installments INTEGER[] NOT NULL DEFAULT '{1,2,3,4,6}',                    -- parcelamentos oferecidos (sem 5x)
  parent_table_id TEXT REFERENCES price_tables(id),                                  -- só proveniência da cópia
  source_type TEXT CHECK (source_type IN ('spreadsheet', 'manual', 'copy', 'legacy_code')),
  source_ref TEXT,
  source_hash TEXT,
  created_by TEXT,
  published_by TEXT,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (product_id, version),
  UNIQUE (id, product_id)
);
CREATE INDEX IF NOT EXISTS idx_price_tables_product ON price_tables (product_id, status);

CREATE TABLE IF NOT EXISTS price_plans (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  price_table_id TEXT NOT NULL REFERENCES price_tables(id) ON DELETE RESTRICT,
  plan_code TEXT NOT NULL,                       -- '300k', '1mi' (= tipoDePlano)
  group_code TEXT,                               -- grupo tarifário (RC Médicos G1..G8); NULL nos demais
  display_name TEXT NOT NULL,
  coverage NUMERIC(14,2) NOT NULL,
  deductible NUMERIC(12,2),
  list_price NUMERIC(14,6) NOT NULL CHECK (list_price > 0),   -- preço de tabela (sem desconto)
  max_installments INTEGER CHECK (max_installments BETWEEN 1 AND 12),   -- NULL = da tabela (100k = 1)
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE NULLS NOT DISTINCT (price_table_id, plan_code, group_code),
  UNIQUE (price_table_id, id)
);

-- Quem recebe e COMO é calculado. Exatamente um 'residual' (ADM) por tabela, validado na publicação.
CREATE TABLE IF NOT EXISTS price_parties (
  price_table_id TEXT NOT NULL REFERENCES price_tables(id) ON DELETE RESTRICT,
  party_code TEXT NOT NULL,                      -- 'kev', 'broker', 'estipulante', 'adm'
  label TEXT NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('fixed_amount', 'pct_of_net', 'pct_of_price', 'residual')),
  payee_kind TEXT NOT NULL DEFAULT 'external'
    CHECK (payee_kind IN ('insurer', 'sale_partner', 'sale_corretora', 'company', 'external')),
  payee_ref TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (price_table_id, party_code)
);
CREATE UNIQUE INDEX IF NOT EXISTS price_parties_one_residual ON price_parties (price_table_id) WHERE method = 'residual';

ALTER TABLE price_tables ADD CONSTRAINT price_tables_interest_party_fk
  FOREIGN KEY (id, interest_party) REFERENCES price_parties (price_table_id, party_code) DEFERRABLE INITIALLY DEFERRED;

-- Valor fixo por plano (método fixed_amount). Existe porque a API da tela o consulta; RC Advogados não usa.
CREATE TABLE IF NOT EXISTS price_plan_fixed (
  price_table_id TEXT NOT NULL,
  price_plan_id TEXT NOT NULL,
  party_code TEXT NOT NULL,
  amount NUMERIC(14,6) NOT NULL CHECK (amount >= 0),
  PRIMARY KEY (price_plan_id, party_code),
  FOREIGN KEY (price_table_id, price_plan_id) REFERENCES price_plans (price_table_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (price_table_id, party_code) REFERENCES price_parties (price_table_id, party_code) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS price_tiers (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  price_table_id TEXT NOT NULL REFERENCES price_tables(id) ON DELETE RESTRICT,
  discount_pct NUMERIC(5,2) NOT NULL CHECK (discount_pct BETWEEN 0 AND 40),   -- BR-001: máximo 40%
  UNIQUE (price_table_id, discount_pct),
  UNIQUE (price_table_id, id)
);

-- Percentual do valor da parcela cobrada, por faixa e beneficiário. from_installments: vale de N parcelas em diante
-- (1 = à vista até 4x; 5 = 5x/6x). A taxa do residual não é gravada: ele recebe o que sobra.
CREATE TABLE IF NOT EXISTS price_tier_rates (
  price_table_id TEXT NOT NULL,
  tier_id TEXT NOT NULL,
  party_code TEXT NOT NULL,
  from_installments INTEGER NOT NULL DEFAULT 1 CHECK (from_installments BETWEEN 1 AND 12),
  rate NUMERIC(9,6) NOT NULL CHECK (rate >= 0 AND rate <= 1),
  PRIMARY KEY (tier_id, party_code, from_installments),
  FOREIGN KEY (price_table_id, tier_id) REFERENCES price_tiers (price_table_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (price_table_id, party_code) REFERENCES price_parties (price_table_id, party_code) ON DELETE RESTRICT
);

-- Histórico apendável: nunca UPDATE nem DELETE.
CREATE TABLE IF NOT EXISTS price_audit (
  id BIGSERIAL PRIMARY KEY,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL,
  before JSONB,
  after JSONB,
  user_id TEXT,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_price_audit_entity ON price_audit (entity, entity_id, at DESC);

CREATE OR REPLACE FUNCTION price_audit_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'O histórico de tabelas de preço não pode ser alterado nem apagado.' USING ERRCODE = '23000';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER price_audit_no_change BEFORE UPDATE OR DELETE ON price_audit
  FOR EACH ROW EXECUTE FUNCTION price_audit_append_only();
CREATE TRIGGER price_audit_no_truncate BEFORE TRUNCATE ON price_audit
  FOR EACH STATEMENT EXECUTE FUNCTION price_audit_append_only();

-- Imutabilidade: filhos só mudam enquanto a tabela-mãe é rascunho.
CREATE OR REPLACE FUNCTION price_child_guard() RETURNS trigger AS $$
DECLARE
  tid TEXT;
  st TEXT;
BEGIN
  -- em UPDATE olha a tabela de origem e a de destino: mover uma linha para fora de uma tabela publicada também a altera
  FOREACH tid IN ARRAY ARRAY[
    CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD.price_table_id END,
    CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE NEW.price_table_id END
  ] LOOP
    CONTINUE WHEN tid IS NULL;
    SELECT status INTO st FROM price_tables WHERE id = tid;
    IF st IS NOT NULL AND st <> 'draft' THEN
      RAISE EXCEPTION 'Tabela publicada não pode ser alterada. Crie uma nova versão (rascunho).' USING ERRCODE = '23000';
    END IF;
  END LOOP;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER price_plans_guard BEFORE INSERT OR UPDATE OR DELETE ON price_plans
  FOR EACH ROW EXECUTE FUNCTION price_child_guard();
CREATE TRIGGER price_parties_guard BEFORE INSERT OR UPDATE OR DELETE ON price_parties
  FOR EACH ROW EXECUTE FUNCTION price_child_guard();
CREATE TRIGGER price_plan_fixed_guard BEFORE INSERT OR UPDATE OR DELETE ON price_plan_fixed
  FOR EACH ROW EXECUTE FUNCTION price_child_guard();
CREATE TRIGGER price_tiers_guard BEFORE INSERT OR UPDATE OR DELETE ON price_tiers
  FOR EACH ROW EXECUTE FUNCTION price_child_guard();
CREATE TRIGGER price_tier_rates_guard BEFORE INSERT OR UPDATE OR DELETE ON price_tier_rates
  FOR EACH ROW EXECUTE FUNCTION price_child_guard();

-- Publicação: valida a tabela inteira. Depois de publicada, só pode ser arquivada.
CREATE OR REPLACE FUNCTION price_tables_guard() RETURNS trigger AS $$
DECLARE
  n INTEGER;
  tier RECORD;
  party RECORD;
  total NUMERIC;
  rate_v NUMERIC;
  from_v INTEGER;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'A tabela nasce como rascunho; a publicação passa pela validação completa.' USING ERRCODE = '23000';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'Tabela publicada não pode ser apagada.' USING ERRCODE = '23000';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status = 'archived' THEN
    RAISE EXCEPTION 'Tabela publicada não pode ser alterada. Crie uma nova versão (rascunho).' USING ERRCODE = '23000';
  END IF;
  IF OLD.status = 'published' THEN
    IF NEW.status = 'archived' AND (to_jsonb(NEW) - 'status') = (to_jsonb(OLD) - 'status') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Tabela publicada não pode ser alterada. Crie uma nova versão (rascunho).' USING ERRCODE = '23000';
  END IF;

  IF NEW.status = 'published' THEN
    IF NOT EXISTS (SELECT 1 FROM price_plans WHERE price_table_id = NEW.id) THEN
      RAISE EXCEPTION 'A tabela precisa ter ao menos um plano para ser publicada.' USING ERRCODE = '23000';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM price_parties WHERE price_table_id = NEW.id AND method = 'residual') THEN
      RAISE EXCEPTION 'A tabela precisa de um beneficiário "resto" (ADM) para ser publicada.' USING ERRCODE = '23000';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM price_tiers WHERE price_table_id = NEW.id) THEN
      RAISE EXCEPTION 'A tabela precisa ter ao menos uma faixa de desconto para ser publicada.' USING ERRCODE = '23000';
    END IF;
    IF NEW.interest_month > 0 AND (NEW.interest_party IS NULL
        OR NOT EXISTS (SELECT 1 FROM price_parties WHERE price_table_id = NEW.id AND party_code = NEW.interest_party)) THEN
      RAISE EXCEPTION 'Juros maior que zero exige definir quem recebe o juros.' USING ERRCODE = '23000';
    END IF;
    IF EXISTS (SELECT 1 FROM unnest(NEW.allowed_installments) a WHERE a < 1 OR a > NEW.max_installments) THEN
      RAISE EXCEPTION 'Há parcelamento permitido acima do máximo de parcelas da tabela.' USING ERRCODE = '23000';
    END IF;

    FOR tier IN SELECT id, discount_pct FROM price_tiers WHERE price_table_id = NEW.id LOOP
      FOREACH n IN ARRAY NEW.allowed_installments LOOP
        total := 0;
        FOR party IN SELECT party_code FROM price_parties WHERE price_table_id = NEW.id AND method <> 'residual' LOOP
          SELECT r.rate, r.from_installments INTO rate_v, from_v FROM price_tier_rates r
           WHERE r.tier_id = tier.id AND r.party_code = party.party_code AND r.from_installments <= n
           ORDER BY r.from_installments DESC LIMIT 1;
          IF NOT FOUND THEN
            RAISE EXCEPTION 'A faixa de % %% não tem percentual de todos os beneficiários em %x.', tier.discount_pct, n
              USING ERRCODE = '23000';
          END IF;
          -- parcelamento com juros precisa usar o conjunto de percentuais "de N parcelas em diante" das parcelas com juros,
          -- não o do à vista: o percentual escolhido para esta parcela (o de maior from_installments <= n) tem de ser desse conjunto
          IF NEW.interest_month > 0 AND n >= NEW.interest_from_installments AND from_v < NEW.interest_from_installments THEN
            RAISE EXCEPTION 'A faixa de % %% usa os percentuais do à vista em %x, que tem juros: o conjunto de percentuais das parcelas com juros precisa começar em %x.',
              tier.discount_pct, n, NEW.interest_from_installments USING ERRCODE = '23000';
          END IF;
          total := total + rate_v;
        END LOOP;
        IF total > 1 THEN
          RAISE EXCEPTION 'Na faixa de % %% a soma dos percentuais passa de 100%% em %x.', tier.discount_pct, n
            USING ERRCODE = '23000';
        END IF;
      END LOOP;
    END LOOP;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER price_tables_publish_guard BEFORE INSERT OR UPDATE OR DELETE ON price_tables
  FOR EACH ROW EXECUTE FUNCTION price_tables_guard();
