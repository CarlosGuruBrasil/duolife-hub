-- Registro dos eventos que o Hub envia ao atendimento por WhatsApp (contrato, boleto, conflito resolvido).
-- Sem registro, uma falha de envio só virava aviso no log e o boleto se perdia. Não guarda dados do
-- cliente: o reenvio remonta o corpo a partir da cotação.
CREATE TABLE IF NOT EXISTS whatsapp_events (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  cotacao_id TEXT NOT NULL,
  event TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'enviado', 'esgotado')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_status INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_whatsapp_events_pendentes
  ON whatsapp_events (next_attempt_at) WHERE status = 'pendente';
