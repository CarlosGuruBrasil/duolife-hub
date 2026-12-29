-- Comissão paga via split (o repasse ocorre por parcela paga, direto na carteira da corretora/parceiro).
-- 'nenhum' = fluxo atual (comissão controlada e paga manualmente).
ALTER TABLE commissions ADD COLUMN IF NOT EXISTS split_status TEXT NOT NULL DEFAULT 'nenhum';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'commissions_split_status_check') THEN
    ALTER TABLE commissions ADD CONSTRAINT commissions_split_status_check CHECK (split_status IN ('nenhum', 'via_split'));
  END IF;
END $$;
