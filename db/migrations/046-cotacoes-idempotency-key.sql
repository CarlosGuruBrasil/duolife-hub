-- Chave de idempotência da criação de cotação pela API interna (WebCorr): repetir o pedido com a
-- mesma chave devolve a cotação que já existe em vez de criar outra. Única só quando preenchida.
ALTER TABLE cotacoes ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_cotacoes_idempotency_key
  ON cotacoes (idempotency_key) WHERE idempotency_key IS NOT NULL;
