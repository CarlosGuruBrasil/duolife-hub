-- Migração 034: prazo limite de assinatura do contrato (ZapSign)
-- A coluna era criada apenas pelo ensureSchema() em runtime (ALLOW_RUNTIME_SCHEMA=true);
-- com o runtime DDL desligado ela nunca chegava ao banco e as telas de cotação quebravam
-- com "column deadline_at does not exist".

ALTER TABLE signature_documents ADD COLUMN IF NOT EXISTS deadline_at TIMESTAMPTZ;
