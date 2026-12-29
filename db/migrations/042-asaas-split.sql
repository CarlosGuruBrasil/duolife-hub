-- Migração 042: split de pagamento no Asaas (carteiras, rotas por tabela de preços, registro).
-- Aditiva e idempotente. Nada existente é alterado além de colunas novas nulas em corretoras/partners.
-- Tudo nasce desligado: o split só atua com split_enabled = 'true' E a tabela de preços habilitada.

CREATE TABLE IF NOT EXISTS split_wallets (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  label TEXT NOT NULL,
  wallet_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'formato_ok' CHECK (status IN ('formato_ok', 'subconta_verificada', 'confirmada')),
  active BOOLEAN NOT NULL DEFAULT true,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS split_table_config (
  price_table_id TEXT PRIMARY KEY REFERENCES price_tables(id),
  enabled BOOLEAN NOT NULL DEFAULT false,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS split_party_routes (
  price_table_id TEXT NOT NULL REFERENCES price_tables(id),
  party_code TEXT NOT NULL,
  destination_kind TEXT NOT NULL CHECK (destination_kind IN ('issuer', 'wallet', 'sale_corretora', 'sale_partner')),
  split_wallet_id TEXT REFERENCES split_wallets(id),
  PRIMARY KEY (price_table_id, party_code),
  CHECK ((destination_kind = 'wallet') = (split_wallet_id IS NOT NULL))
);

ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS asaas_wallet_id TEXT;
ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS asaas_wallet_status TEXT
  CHECK (asaas_wallet_status IN ('formato_ok', 'subconta_verificada', 'confirmada'));
CREATE UNIQUE INDEX IF NOT EXISTS uq_corretoras_asaas_wallet_id
  ON corretoras (asaas_wallet_id) WHERE asaas_wallet_id IS NOT NULL;

ALTER TABLE partners ADD COLUMN IF NOT EXISTS asaas_wallet_id TEXT;
ALTER TABLE partners ADD COLUMN IF NOT EXISTS asaas_wallet_status TEXT
  CHECK (asaas_wallet_status IN ('formato_ok', 'subconta_verificada', 'confirmada'));
CREATE UNIQUE INDEX IF NOT EXISTS uq_partners_asaas_wallet_id
  ON partners (asaas_wallet_id) WHERE asaas_wallet_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS asaas_split_log (
  id BIGSERIAL PRIMARY KEY,
  cotacao_id TEXT,
  asaas_payment_id TEXT,
  billing_role TEXT,
  status TEXT NOT NULL CHECK (status IN ('aplicado', 'sem_split', 'pendente_revisao')),
  reason TEXT,
  split JSONB,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ,
  resolved_by TEXT,
  resolution_note TEXT
);
CREATE INDEX IF NOT EXISTS idx_asaas_split_log_cotacao ON asaas_split_log (cotacao_id);
CREATE INDEX IF NOT EXISTS idx_asaas_split_log_revisao ON asaas_split_log (created_at DESC) WHERE status = 'pendente_revisao' AND resolved_at IS NULL;
