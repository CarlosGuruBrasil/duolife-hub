-- Migração 035: colunas que existiam apenas no ensureSchema() de runtime (src/lib/schema.ts)
-- e nunca chegavam ao banco com ALLOW_RUNTIME_SCHEMA=false. Mesmo problema da 034.

-- Conflito cadastral detectado na cotação (fluxo pendente_duplicidade)
ALTER TABLE cotacoes ADD COLUMN IF NOT EXISTS cadastral_conflict JSONB;

-- Links White-Label exclusivos / com limite de uso
ALTER TABLE public_sale_links ADD COLUMN IF NOT EXISTS is_exclusive BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public_sale_links ADD COLUMN IF NOT EXISTS target_document TEXT;
ALTER TABLE public_sale_links ADD COLUMN IF NOT EXISTS target_name TEXT;
ALTER TABLE public_sale_links ADD COLUMN IF NOT EXISTS max_uses INT;
ALTER TABLE public_sale_links ADD COLUMN IF NOT EXISTS used_count INT NOT NULL DEFAULT 0;

-- Corpo HTML renderizado de cada e-mail enviado (auditoria/preview)
ALTER TABLE email_dispatch_logs ADD COLUMN IF NOT EXISTS body_html TEXT;
