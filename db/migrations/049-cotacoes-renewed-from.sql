-- Colunas usadas pelo código que só existiam via ajuste em tempo de execução (ou à mão), nunca por migração.
-- Onde já existem (produção) não há efeito; em banco novo ou restaurado, evitam erro ao criar cotação.
ALTER TABLE cotacoes ADD COLUMN IF NOT EXISTS renewed_from_cotacao_id TEXT;
ALTER TABLE cotacoes ADD COLUMN IF NOT EXISTS is_renewal BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS status_cliente TEXT;
