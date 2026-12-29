-- Migração 041: promoções da tabela de preços (parcelamento sem juros, vale para todas as vendas do produto).
-- Aditiva: só cria a tabela nova. Nada existente é alterado.
CREATE TABLE IF NOT EXISTS price_promotions (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  product_id TEXT NOT NULL REFERENCES products(id),
  kind TEXT NOT NULL CHECK (kind = 'no_interest'),
  installments INTEGER[] NOT NULL DEFAULT '{6}',
  name TEXT NOT NULL,
  starts_at TIMESTAMPTZ NULL,
  ends_at TIMESTAMPTZ NULL,
  active BOOLEAN NOT NULL DEFAULT false,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS idx_price_promotions_product_active ON price_promotions (product_id, active);
