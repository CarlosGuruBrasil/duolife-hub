-- Migração 032: Registro de alterações feitas pela sincronização com o Asaas
-- Cada linha = uma cotação cujo estado local (cotação, ordem, parcelas ou venda) MUDOU durante uma
-- sincronização (lote ou manual). Guarda o antes/depois para revisão caso a caso em
-- /admin/revisao-sync-asaas (menu Desenvolvimento). Somente leitura para a sincronização; não dispara nada.

CREATE TABLE IF NOT EXISTS asaas_sync_reviews (
  id               TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  cotacao_id       TEXT NOT NULL,
  client_name      TEXT,
  source           TEXT NOT NULL,
  run_id           TEXT,
  triggered_by     TEXT,
  status_before    TEXT,
  status_after     TEXT,
  changes          JSONB NOT NULL DEFAULT '[]',
  snapshot_before  JSONB NOT NULL DEFAULT '{}',
  snapshot_after   JSONB NOT NULL DEFAULT '{}',
  result           JSONB NOT NULL DEFAULT '{}',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at      TIMESTAMPTZ,
  reviewed_by      TEXT,
  review_outcome   TEXT,
  review_note      TEXT
);

CREATE INDEX IF NOT EXISTS idx_asaas_sync_reviews_pending ON asaas_sync_reviews (created_at DESC) WHERE reviewed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_asaas_sync_reviews_cotacao ON asaas_sync_reviews (cotacao_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_asaas_sync_reviews_run     ON asaas_sync_reviews (run_id);
