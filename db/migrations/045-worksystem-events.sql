-- Registro dos eventos que o Hub envia ao WorkSystem (WebCorr) para cotações da Net4Life.
-- Antes, uma falha do WorkSystem só virava aviso no log e o evento se perdia. Agora cada evento
-- é gravado antes do envio e reenviado com espera crescente até dar certo ou esgotar as tentativas.
CREATE TABLE IF NOT EXISTS worksystem_events (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  cotacao_id TEXT NOT NULL,
  event TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'enviado', 'esgotado')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_status INTEGER,
  last_error TEXT,
  payload JSONB,                      -- apagado depois do envio (dados pessoais do cliente)
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_worksystem_events_pendentes
  ON worksystem_events (next_attempt_at) WHERE status = 'pendente';
CREATE INDEX IF NOT EXISTS idx_worksystem_events_cotacao ON worksystem_events (cotacao_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_worksystem_events_esgotados ON worksystem_events (created_at DESC) WHERE status = 'esgotado';
