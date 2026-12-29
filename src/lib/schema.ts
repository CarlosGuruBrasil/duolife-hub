import bcrypt from 'bcryptjs';
import { sql } from './pg';
import { getBootstrapAdminConfig } from './secrets';
import { ensureDefaultContractTemplates } from './contract-templates-service';

let ready = false;
let readyPromise: Promise<void> | null = null;

export const EXPECTED_TABLES = [
  'system_settings',
  'admin_users',
  'corretoras',
  'corretora_users',
  'partners',
  'partner_users',
  'products',
  'partner_product_availability',
  'partner_commission_rates',
  'leads',
  'insurance_clients',
  'cotacoes',
  'sales',
  'commissions',
  'wix_collections',
  'wix_items',
  'sync_log',
  'public_sale_links',
  'sale_link_access_logs',
  'signature_documents',
  'cupom_usos',
  'cupom_uso_eventos',
  'payment_orders',
  'payment_installments',
  'webhook_events',
  'email_templates',
  'email_dispatch_logs',
  'automation_triggers',
  'automation_trigger_logs',
  'policy_renewal_notifications',
  'delinquency_notifications',
  'lifecycle_cron_logs',
  'mcp_api_keys',
  'ai_sales_sessions',
  'mcp_audit_logs',
  'action_audit_logs',
  'contract_templates',
  'cotacao_rascunhos',
] as const;

export const REQUIRED_TABLES = EXPECTED_TABLES;

export function resetSchemaReadyForTesting(): void {
  ready = false;
  readyPromise = null;
}

function shouldRunRuntimeSchemaSetup(): boolean {
  return process.env.ALLOW_RUNTIME_SCHEMA === 'true';
}

export async function ensureSchema(): Promise<void> {
  if (ready) return;
  if (!readyPromise) {
    readyPromise = shouldRunRuntimeSchemaSetup()
      ? runRuntimeSchemaSetup()
      : verifyRequiredSchema();
  }

  try {
    await readyPromise;
    ready = true;
  } catch (error) {
    readyPromise = null;
    throw error;
  }
}

async function verifyRequiredSchema(): Promise<void> {
  const rows = await sql<{ table_name: string }[]>`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name = ANY(${REQUIRED_TABLES as unknown as string[]})
  `;

  const existingTables = new Set(rows.map((row) => row.table_name));
  const missingTables = REQUIRED_TABLES.filter((tableName) => !existingTables.has(tableName));

  if (missingTables.length > 0) {
    throw new Error(
      `Schema da DuoLife incompleto. Tabelas ausentes: ${missingTables.join(', ')}. ` +
      'Execute "node scripts/migrate.mjs" para aplicar as migrações controladas ou defina ALLOW_RUNTIME_SCHEMA=true para auto-recuperação.'
    );
  }
}

async function runRuntimeSchemaSetup(): Promise<void> {
  const bootstrapAdminConfig = getBootstrapAdminConfig();

  // Configurações do Sistema e Chaves de API
  await sql`
    CREATE TABLE IF NOT EXISTS system_settings (
      key         TEXT PRIMARY KEY,
      value       TEXT NOT NULL,
      description TEXT,
      updated_by  TEXT,
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // Corretoras de seguros (empresas gerenciadas ou conectadas à DuoLife)
  await sql`
    CREATE TABLE IF NOT EXISTS corretoras (
      id            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      razao_social  TEXT NOT NULL,
      nome_fantasia TEXT NOT NULL,
      cnpj          TEXT UNIQUE,
      susep         TEXT,
      email         TEXT NOT NULL,
      phone         TEXT,
      address       JSONB NOT NULL DEFAULT '{}',
      status        TEXT NOT NULL DEFAULT 'active',
      metadata      JSONB NOT NULL DEFAULT '{}',
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_corretoras_cnpj ON corretoras(cnpj)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_corretoras_status ON corretoras(status)`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS logo_base64 TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS logo_mime_type TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS banco TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS agencia TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS conta TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS pix_tipo_chave TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS pix_chave TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS contrato_social_base64 TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS contrato_social_mime_type TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS contrato_social_nome_arquivo TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS contrato_social_uploaded_at TIMESTAMPTZ`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS telefone_cadastro TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS socio_nome TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS socio_cpf TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS socio_rg TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS socio_email TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS socio_telefone TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS socios_adicionais JSONB DEFAULT '[]'`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS cartao_cnpj_base64 TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS cartao_cnpj_mime_type TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS cartao_cnpj_nome_arquivo TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS cartao_cnpj_uploaded_at TIMESTAMPTZ`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS socio_documento_base64 TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS socio_documento_mime_type TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS socio_documento_nome_arquivo TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS socio_documento_uploaded_at TIMESTAMPTZ`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS comprovante_bancario_base64 TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS comprovante_bancario_mime_type TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS comprovante_bancario_nome_arquivo TEXT`;
  await sql`ALTER TABLE corretoras ADD COLUMN IF NOT EXISTS comprovante_bancario_uploaded_at TIMESTAMPTZ`;

  // Usuários que gerenciam a corretora
  await sql`
    CREATE TABLE IF NOT EXISTS corretora_users (
      id              TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      corretora_id    TEXT NOT NULL REFERENCES corretoras(id) ON DELETE CASCADE,
      name            TEXT NOT NULL,
      email           TEXT UNIQUE NOT NULL,
      password_hash   TEXT NOT NULL,
      role            TEXT NOT NULL DEFAULT 'corretora_admin',
      permissions     JSONB NOT NULL DEFAULT '{}',
      is_active       BOOLEAN NOT NULL DEFAULT true,
      last_login_at   TIMESTAMPTZ,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_corretora_users_corretora_id ON corretora_users(corretora_id)`;

  // Seed da Corretora NET4Life (#1)
  await sql`
    INSERT INTO corretoras (
      id,
      razao_social,
      nome_fantasia,
      cnpj,
      susep,
      email,
      phone,
      address,
      status,
      metadata
    )
    VALUES (
      'corretora_net4life_001',
      'Net4life Corretora de Seguros Ltda',
      'NET4Life Corretora de Seguros',
      '07351909000133',
      '202018702',
      'contato@net4life.com.br',
      '+55 11 91177-1319',
      '{"street": "Rod. José Carlos Daux, 8600 - Bloco 03 Sala 05", "neighborhood": "Santo Antônio de Lisboa", "city": "Florianópolis", "state": "SC", "phones": ["+55 (11) 91177-1319", "(48) 3028-0033"]}'::jsonb,
      'active',
      '{
        "whiteLabel": {
          "slug": "net4life",
          "companyName": "NET4Life Corretora de Seguros",
          "companySlogan": "Benefícios Corporativos & Seguros",
          "companyPhone": "+55 (11) 91177-1319",
          "companyEmail": "contato@net4life.com.br",
          "companyWebsite": "https://net4life.com.br",
          "logoUrl": "/images/corretoras/net4life-logo.svg",
          "primaryColor": "#004172",
          "secondaryColor": "#00a0af",
          "accentColor": "#00689b",
          "susep": "202018702",
          "social": {
            "linkedin": "https://www.linkedin.com/company/net4life/home/",
            "instagram": "https://www.instagram.com/net4lifecorretora/",
            "facebook": "https://www.facebook.com/net4lifecorretora"
          }
        }
      }'::jsonb
    )
    ON CONFLICT (id) DO UPDATE SET
      razao_social  = EXCLUDED.razao_social,
      nome_fantasia = EXCLUDED.nome_fantasia,
      cnpj          = EXCLUDED.cnpj,
      susep         = EXCLUDED.susep,
      email         = EXCLUDED.email,
      phone         = EXCLUDED.phone,
      address       = EXCLUDED.address,
      metadata      = CASE
        WHEN corretoras.metadata IS NULL OR corretoras.metadata = '{}'::jsonb THEN EXCLUDED.metadata
        ELSE corretoras.metadata
      END,
      updated_at    = NOW()
  `;

  // Seed do Usuário Administrador da Corretora NET4Life
  const net4lifeSenhaPadrao = await bcrypt.hash('net4life@2026', 10);
  await sql`
    INSERT INTO corretora_users (
      id,
      corretora_id,
      name,
      email,
      password_hash,
      role,
      permissions,
      is_active
    )
    VALUES (
      'user_corretora_net4life_001',
      'corretora_net4life_001',
      'Diretoria NET4Life',
      'contato@net4life.com.br',
      ${net4lifeSenhaPadrao},
      'corretora_admin',
      '{"admin": true, "manage_team": true, "view_all_sales": true}'::jsonb,
      true
    )
    ON CONFLICT (email) DO UPDATE SET
      corretora_id = EXCLUDED.corretora_id,
      role = EXCLUDED.role,
      is_active = true,
      updated_at = NOW()
  `;

  // Parceiros (corretores/canais vinculados a uma corretora)
  await sql`
    CREATE TABLE IF NOT EXISTS partners (
      id            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      razao_social  TEXT NOT NULL,
      nome_fantasia TEXT,
      cnpj          TEXT UNIQUE,
      email         TEXT NOT NULL,
      phone         TEXT,
      address       JSONB NOT NULL DEFAULT '{}',
      status        TEXT NOT NULL DEFAULT 'pending',
      metadata      JSONB NOT NULL DEFAULT '{}',
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  try {
    await sql`ALTER TABLE partners ADD CONSTRAINT partners_email_key UNIQUE (email)`;
  } catch {}
  // Corretor independente é um parceiro pessoa física — mesma tabela, mesmo motor de escopo.
  await sql`ALTER TABLE partners ADD COLUMN IF NOT EXISTS person_type TEXT NOT NULL DEFAULT 'pj'`;
  await sql`ALTER TABLE partners ADD COLUMN IF NOT EXISTS cpf TEXT`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS partners_cpf_key ON partners (cpf) WHERE cpf IS NOT NULL`;

  // Vínculo do parceiro com sua corretora mãe (com fallback inicial para NET4Life)
  await sql`ALTER TABLE partners ADD COLUMN IF NOT EXISTS corretora_id TEXT REFERENCES corretoras(id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_partners_corretora_id ON partners(corretora_id)`;
  await sql`UPDATE partners SET corretora_id = 'corretora_net4life_001' WHERE corretora_id IS NULL`;

  // Seed do Parceiro Master NET4Life vinculado à Corretora NET4Life (#1)
  await sql`
    INSERT INTO partners (
      id,
      razao_social,
      nome_fantasia,
      email,
      phone,
      status,
      corretora_id,
      metadata
    )
    VALUES (
      'partner_net4life_master',
      'NET4Life Corretora de Seguros',
      'NET4Life',
      'vendas@net4life.com.br',
      '+55 11 91177-1319',
      'active',
      'corretora_net4life_001',
      '{
        "slug": "net4life",
        "isMasterPartner": true,
        "polo": "net4life_wix",
        "whiteLabel": {
          "slug": "net4life",
          "companyName": "NET4Life Corretora de Seguros"
        },
        "wix": {
          "partnerCode": "net4life",
          "cargo": "Polo NET4Life"
        }
      }'::jsonb
    )
    ON CONFLICT (id) DO UPDATE SET
      corretora_id = EXCLUDED.corretora_id,
      status = 'active',
      updated_at = NOW()
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS partner_users (
      id            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      partner_id    TEXT NOT NULL REFERENCES partners(id),
      name          TEXT NOT NULL,
      email         TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role          TEXT NOT NULL DEFAULT 'broker',
      manager_user_id TEXT REFERENCES partner_users(id),
      permissions   JSONB NOT NULL DEFAULT '{}',
      is_active     BOOLEAN NOT NULL DEFAULT true,
      last_login_at TIMESTAMPTZ,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`ALTER TABLE partner_users ADD COLUMN IF NOT EXISTS manager_user_id TEXT REFERENCES partner_users(id)`;
  await sql`ALTER TABLE partner_users ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`;
  // Preferências de avisos de fatura por vendedor (migração 037)
  await sql`ALTER TABLE partner_users ADD COLUMN IF NOT EXISTS notify_invoice_due_soon BOOLEAN NOT NULL DEFAULT true`;
  await sql`ALTER TABLE partner_users ADD COLUMN IF NOT EXISTS notify_invoice_overdue BOOLEAN NOT NULL DEFAULT true`;
  await sql`CREATE INDEX IF NOT EXISTS partner_users_partner_id ON partner_users (partner_id)`;
  await sql`CREATE INDEX IF NOT EXISTS partner_users_manager_user_id ON partner_users (manager_user_id)`;
  await sql`UPDATE partner_users SET role = 'director' WHERE role = 'admin'`;
  await sql`UPDATE partner_users SET role = 'broker' WHERE role = 'seller'`;
  await sql`UPDATE partner_users SET role = 'partner' WHERE role = 'viewer'`;

  // API tokens para integração máquina-a-máquina (ex: Wix → DuoLife)
  await sql`
    CREATE TABLE IF NOT EXISTS api_tokens (
      id           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      partner_id   TEXT NOT NULL REFERENCES partners(id),
      name         TEXT NOT NULL,
      token_hash   TEXT UNIQUE NOT NULL,
      token_prefix TEXT NOT NULL,
      scopes       TEXT[] NOT NULL DEFAULT '{}',
      expires_at   TIMESTAMPTZ,
      last_used_at TIMESTAMPTZ,
      is_active    BOOLEAN NOT NULL DEFAULT true,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // Refresh tokens de sessão (compatível com parceiros e gestores de corretoras)
  await sql`
    CREATE TABLE IF NOT EXISTS refresh_tokens (
      id              TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      partner_user_id TEXT NOT NULL,
      token_hash      TEXT UNIQUE NOT NULL,
      expires_at      TIMESTAMPTZ NOT NULL,
      revoked         BOOLEAN NOT NULL DEFAULT false,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`ALTER TABLE refresh_tokens DROP CONSTRAINT IF EXISTS refresh_tokens_partner_user_id_fkey`;
  await sql`CREATE INDEX IF NOT EXISTS idx_refresh_tokens_partner_user_id ON refresh_tokens(partner_user_id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_refresh_tokens_token_hash ON refresh_tokens(token_hash)`;

  // Tokens para recuperação de senha ("Esqueci minha senha")
  await sql`
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id              TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      user_id         TEXT NOT NULL,
      user_type       TEXT NOT NULL, -- 'partner' or 'admin'
      token_hash      TEXT UNIQUE NOT NULL,
      expires_at      TIMESTAMPTZ NOT NULL,
      used            BOOLEAN NOT NULL DEFAULT false,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // Produtos (seguros distribuídos pela DuoLife)
  await sql`
    CREATE TABLE IF NOT EXISTS products (
      id                   TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      name                 TEXT NOT NULL,
      code                 TEXT UNIQUE NOT NULL,
      category             TEXT NOT NULL,
      insurer_name         TEXT NOT NULL,
      insurer_cnpj         TEXT,
      description          TEXT,
      base_commission_rate NUMERIC(5,2),
      min_premium          NUMERIC(12,2),
      is_active            BOOLEAN NOT NULL DEFAULT true,
      product_type         TEXT NOT NULL DEFAULT 'insurance',
      flow_key             TEXT NOT NULL DEFAULT 'rc_professional_v1',
      pricing_strategy     TEXT NOT NULL DEFAULT 'rc_wix_planos_v1',
      policy_prefix        TEXT,
      is_quoteable         BOOLEAN NOT NULL DEFAULT true,
      is_contractable      BOOLEAN NOT NULL DEFAULT true,
      is_payable           BOOLEAN NOT NULL DEFAULT true,
      public_title         TEXT,
      target_audience      TEXT,
      validity_days        INTEGER,
      sale_recognition     TEXT NOT NULL DEFAULT 'on_payment',
      renewal_enabled      BOOLEAN NOT NULL DEFAULT true,
      requires_underwriting BOOLEAN NOT NULL DEFAULT false,
      required_documents   JSONB NOT NULL DEFAULT '[]',
      metadata             JSONB NOT NULL DEFAULT '{}',
      created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`ALTER TABLE products ALTER COLUMN insurer_name DROP NOT NULL`;
  await sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS product_type TEXT NOT NULL DEFAULT 'insurance'`;
  await sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS flow_key TEXT NOT NULL DEFAULT 'rc_professional_v1'`;
  await sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS pricing_strategy TEXT NOT NULL DEFAULT 'rc_wix_planos_v1'`;
  await sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS policy_prefix TEXT`;
  await sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS is_quoteable BOOLEAN NOT NULL DEFAULT true`;
  await sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS is_contractable BOOLEAN NOT NULL DEFAULT true`;
  await sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS is_payable BOOLEAN NOT NULL DEFAULT true`;
  await sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS public_title TEXT`;
  await sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS target_audience TEXT`;
  await sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS validity_days INTEGER`;
  await sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS sale_recognition TEXT NOT NULL DEFAULT 'on_payment'`;
  await sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS renewal_enabled BOOLEAN NOT NULL DEFAULT true`;
  await sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS requires_underwriting BOOLEAN NOT NULL DEFAULT false`;
  await sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS required_documents JSONB NOT NULL DEFAULT '[]'`;
  await sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS integration_type TEXT NOT NULL DEFAULT 'full_journey'`;
  await sql`UPDATE products SET product_type = 'insurance', flow_key = 'rc-advogados', pricing_strategy = 'rc_wix_planos_v1', policy_prefix = 'DL-RC-ADV', integration_type = 'full_journey' WHERE code IN ('RC-001', 'RC-ADV-001')`;

  // Habilitação comercial é diferente de comissão: um parceiro só deve operar uma oferta
  // que a DuoLife disponibilizou explicitamente para ele.
  await sql`
    CREATE TABLE IF NOT EXISTS partner_product_availability (
      partner_id TEXT NOT NULL REFERENCES partners(id),
      product_id TEXT NOT NULL REFERENCES products(id),
      is_active  BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (partner_id, product_id)
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS partner_product_availability_product_id ON partner_product_availability (product_id)`;
  // Migração compatível: produtos ativos existentes seguem disponíveis aos parceiros ativos.
  await sql`
    INSERT INTO partner_product_availability (partner_id, product_id, is_active)
    SELECT pa.id, pr.id, true
    FROM partners pa
    CROSS JOIN products pr
    WHERE pa.status = 'active' AND pr.is_active = true
    ON CONFLICT (partner_id, product_id) DO NOTHING
  `;

  // Réplica local dos dados do Wix para administração no DuoLife
  await sql`
    CREATE TABLE IF NOT EXISTS wix_collections (
      id             TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      collection_id  TEXT UNIQUE NOT NULL,
      collection_name TEXT NOT NULL,
      source_system  TEXT NOT NULL DEFAULT 'wix',
      last_synced_at TIMESTAMPTZ,
      sync_cursor    TEXT,
      is_active      BOOLEAN NOT NULL DEFAULT true,
      metadata       JSONB NOT NULL DEFAULT '{}',
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS wix_items (
      id              TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      wix_collection_id TEXT NOT NULL REFERENCES wix_collections(id),
      wix_item_id     TEXT NOT NULL,
      external_id     TEXT,
      document_number TEXT,
      name            TEXT,
      email           TEXT,
      phone           TEXT,
      status          TEXT,
      partner_code    TEXT,
      payload         JSONB NOT NULL DEFAULT '{}',
      payload_hash    TEXT,
      wix_created_at  TIMESTAMPTZ,
      wix_updated_at  TIMESTAMPTZ,
      synced_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      is_active       BOOLEAN NOT NULL DEFAULT true,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (wix_collection_id, wix_item_id)
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS wix_items_collection_id ON wix_items (wix_collection_id)`;
  await sql`CREATE INDEX IF NOT EXISTS wix_items_document_number ON wix_items (document_number)`;
  await sql`CREATE INDEX IF NOT EXISTS wix_items_external_id ON wix_items (external_id)`;
  await sql`CREATE INDEX IF NOT EXISTS wix_items_partner_code ON wix_items (partner_code)`;

  // Taxas de comissão por parceiro
  await sql`
    CREATE TABLE IF NOT EXISTS partner_commission_rates (
      partner_id  TEXT NOT NULL REFERENCES partners(id),
      product_id  TEXT NOT NULL REFERENCES products(id),
      rate        NUMERIC(5,2) NOT NULL,
      valid_from  DATE NOT NULL DEFAULT CURRENT_DATE,
      valid_until DATE,
      PRIMARY KEY (partner_id, product_id, valid_from)
    )
  `;

  // Leads — mesma estrutura do Wix para interoperabilidade com NET4LIFE
  await sql`
    CREATE TABLE IF NOT EXISTS leads (
      id               TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      partner_id       TEXT REFERENCES partners(id),
      external_id      TEXT,
      document_number  TEXT,
      nome             TEXT,
      email            TEXT,
      telefone         TEXT,
      origem           TEXT,
      status           TEXT NOT NULL DEFAULT 'novo',
      product_id       TEXT REFERENCES products(id),
      score            INTEGER,
      temperatura      TEXT,
      data_cadastro    TIMESTAMPTZ,
      data_atualizacao TIMESTAMPTZ,
      raw              JSONB NOT NULL DEFAULT '{}',
      synced_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      source_system    TEXT NOT NULL DEFAULT 'duolife'
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS leads_partner_id    ON leads (partner_id)`;
  await sql`CREATE INDEX IF NOT EXISTS leads_data_cadastro ON leads (data_cadastro DESC)`;
  await sql`CREATE INDEX IF NOT EXISTS leads_external_id   ON leads (external_id)`;
  
  // Garante a adição do document_number se a tabela já existir na base
  await sql`ALTER TABLE leads ADD COLUMN IF NOT EXISTS document_number TEXT`;
  await sql`CREATE INDEX IF NOT EXISTS leads_document_number ON leads (document_number)`;

  // status_cliente: campo mais granular/atual da NET4LIFE (Vigente/Em atraso/Cancelado/Em negociação),
  // mantido separado de "status" (que reflete statusGeral, mais genérico: Negócio Fechado/Pendente/Inativo)
  await sql`ALTER TABLE leads ADD COLUMN IF NOT EXISTS status_cliente TEXT`;
  await sql`CREATE INDEX IF NOT EXISTS leads_status_cliente ON leads (status_cliente)`;

  // Vinculação de leads à corretora
  await sql`ALTER TABLE leads ADD COLUMN IF NOT EXISTS corretora_id TEXT REFERENCES corretoras(id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_leads_corretora_id ON leads (corretora_id)`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS leads_whatsapp_external ON leads (source_system, external_id) WHERE source_system = 'whatsapp'`;
  await sql`UPDATE leads SET corretora_id = 'corretora_net4life_001' WHERE corretora_id IS NULL`;

  // Clientes finais segurados
  await sql`
    CREATE TABLE IF NOT EXISTS insurance_clients (
      id                TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      document_number   TEXT NOT NULL,
      document_type     TEXT NOT NULL DEFAULT 'cpf',
      full_name         TEXT NOT NULL,
      email             TEXT,
      phone             TEXT,
      birth_date        DATE,
      metadata          JSONB NOT NULL DEFAULT '{}',
      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (document_number)
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS insurance_clients_email ON insurance_clients (email)`;

  // Cotações geradas pelos corretores no portal
  await sql`
    CREATE TABLE IF NOT EXISTS cotacoes (
      id                   TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      client_id            TEXT REFERENCES insurance_clients(id),
      partner_id           TEXT NOT NULL REFERENCES partners(id),
      partner_user_id      TEXT REFERENCES partner_users(id),
      product_id           TEXT NOT NULL REFERENCES products(id),
      lead_id              TEXT REFERENCES leads(id),
      client_name          TEXT NOT NULL,
      client_cpf_cnpj      TEXT NOT NULL,
      client_email         TEXT,
      client_phone         TEXT,
      client_data          JSONB NOT NULL DEFAULT '{}',
      importancia_segurada NUMERIC(12,2),
      premio_calculado     NUMERIC(12,2),
      premio_final         NUMERIC(12,2),
      status               TEXT NOT NULL DEFAULT 'rascunho',
      flow_type            TEXT NOT NULL DEFAULT 'internal',
      source_token         TEXT,
      external_ref         TEXT,
      valid_until          DATE,
      notes                TEXT,
      metadata             JSONB NOT NULL DEFAULT '{}',
      created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`ALTER TABLE cotacoes ADD COLUMN IF NOT EXISTS client_id TEXT REFERENCES insurance_clients(id)`;
  await sql`ALTER TABLE cotacoes ALTER COLUMN partner_user_id DROP NOT NULL`;
  await sql`ALTER TABLE cotacoes ADD COLUMN IF NOT EXISTS flow_type TEXT NOT NULL DEFAULT 'internal'`;
  await sql`ALTER TABLE cotacoes ADD COLUMN IF NOT EXISTS source_token TEXT`;
  // Renovação como conceito de primeira classe — antes só existia como flag solta em client_data.renovacao
  await sql`ALTER TABLE cotacoes ADD COLUMN IF NOT EXISTS is_renewal BOOLEAN NOT NULL DEFAULT false`;
  await sql`ALTER TABLE cotacoes ADD COLUMN IF NOT EXISTS renewed_from_cotacao_id TEXT REFERENCES cotacoes(id)`;
  await sql`ALTER TABLE cotacoes ADD COLUMN IF NOT EXISTS corretora_id TEXT REFERENCES corretoras(id)`;
  await sql`ALTER TABLE cotacoes ADD COLUMN IF NOT EXISTS flow_key TEXT`;
  await sql`ALTER TABLE cotacoes ADD COLUMN IF NOT EXISTS cadastral_conflict JSONB`;
  await sql`CREATE INDEX IF NOT EXISTS cotacoes_partner_id ON cotacoes (partner_id)`;
  await sql`CREATE INDEX IF NOT EXISTS cotacoes_status     ON cotacoes (status)`;
  await sql`CREATE INDEX IF NOT EXISTS cotacoes_source_token ON cotacoes (source_token)`;
  await sql`CREATE INDEX IF NOT EXISTS cotacoes_client_id ON cotacoes (client_id)`;
  await sql`CREATE INDEX IF NOT EXISTS cotacoes_is_renewal ON cotacoes (is_renewal)`;
  await sql`CREATE INDEX IF NOT EXISTS cotacoes_renewed_from ON cotacoes (renewed_from_cotacao_id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_cotacoes_flow_key ON cotacoes (flow_key)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_cotacoes_corretora_id ON cotacoes (corretora_id)`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS cotacoes_whatsapp_external_ref ON cotacoes (external_ref) WHERE external_ref LIKE 'whatsapp:%'`;
  await sql`UPDATE cotacoes SET corretora_id = 'corretora_net4life_001' WHERE corretora_id IS NULL`;
  // Vincula cotações sem partner_user_id ao usuário correspondente do parceiro
  await sql`
    UPDATE cotacoes c
    SET partner_user_id = pu.id
    FROM partner_users pu
    WHERE c.partner_id = pu.partner_id
      AND c.partner_user_id IS NULL
  `;

  // Vendas (apólices emitidas)
  await sql`
    CREATE TABLE IF NOT EXISTS sales (
      id                   TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      cotacao_id           TEXT NOT NULL REFERENCES cotacoes(id),
      client_id            TEXT REFERENCES insurance_clients(id),
      partner_id           TEXT NOT NULL REFERENCES partners(id),
      product_id           TEXT NOT NULL REFERENCES products(id),
      policy_number        TEXT UNIQUE,
      importancia_segurada NUMERIC(12,2),
      premio_total         NUMERIC(12,2),
      commission_rate      NUMERIC(5,2),
      commission_amount    NUMERIC(12,2),
      status               TEXT NOT NULL DEFAULT 'ativa',
      issue_date           DATE NOT NULL,
      expiry_date          DATE NOT NULL,
      metadata             JSONB NOT NULL DEFAULT '{}',
      created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS client_id TEXT REFERENCES insurance_clients(id)`;
  await sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS corretora_id TEXT REFERENCES corretoras(id)`;
  await sql`CREATE INDEX IF NOT EXISTS sales_partner_id ON sales (partner_id)`;
  await sql`CREATE INDEX IF NOT EXISTS sales_client_id ON sales (client_id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_sales_corretora_id ON sales (corretora_id)`;
  await sql`UPDATE sales SET corretora_id = 'corretora_net4life_001' WHERE corretora_id IS NULL`;
  await sql`
    UPDATE sales
    SET expiry_date = (issue_date + interval '1 year' - interval '1 day')::date
    WHERE expiry_date = (issue_date + interval '1 year')::date
  `;

  // Alinha vigência de sales com a data estipulada na proposta ou data de inclusão no sistema (created_at da cotação)
  // Nunca mantendo datas erradas de vencimento ou pagamento de boleto/Pix
  await sql`
    UPDATE sales s
    SET
      issue_date = COALESCE(
        CASE
          WHEN c.client_data->>'dataInicioVigencia' ~ '^\\d{4}-\\d{2}-\\d{2}' THEN (c.client_data->>'dataInicioVigencia')::date
          WHEN c.client_data->>'dataInicioVigencia' ~ '^\\d{2}/\\d{2}/\\d{4}' THEN to_date(c.client_data->>'dataInicioVigencia', 'DD/MM/YYYY')
          WHEN c.client_data->>'dataVigencia' ~ '^\\d{4}-\\d{2}-\\d{2}' THEN (c.client_data->>'dataVigencia')::date
          WHEN c.client_data->>'dataVigencia' ~ '^\\d{2}/\\d{2}/\\d{4}' THEN to_date(c.client_data->>'dataVigencia', 'DD/MM/YYYY')
          WHEN c.client_data->>'inicioVigencia' ~ '^\\d{4}-\\d{2}-\\d{2}' THEN (c.client_data->>'inicioVigencia')::date
          WHEN c.client_data->>'inicioVigencia' ~ '^\\d{2}/\\d{2}/\\d{4}' THEN to_date(c.client_data->>'inicioVigencia', 'DD/MM/YYYY')
          WHEN c.client_data->>'vigencia' ~ '^\\d{4}-\\d{2}-\\d{2}' THEN (c.client_data->>'vigencia')::date
          WHEN c.client_data->>'vigencia' ~ '^\\d{2}/\\d{2}/\\d{4}' THEN to_date(c.client_data->>'vigencia', 'DD/MM/YYYY')
          ELSE NULL
        END,
        c.created_at::date
      ),
      expiry_date = (
        COALESCE(
          CASE
            WHEN c.client_data->>'dataInicioVigencia' ~ '^\\d{4}-\\d{2}-\\d{2}' THEN (c.client_data->>'dataInicioVigencia')::date
            WHEN c.client_data->>'dataInicioVigencia' ~ '^\\d{2}/\\d{2}/\\d{4}' THEN to_date(c.client_data->>'dataInicioVigencia', 'DD/MM/YYYY')
            WHEN c.client_data->>'dataVigencia' ~ '^\\d{4}-\\d{2}-\\d{2}' THEN (c.client_data->>'dataVigencia')::date
            WHEN c.client_data->>'dataVigencia' ~ '^\\d{2}/\\d{2}/\\d{4}' THEN to_date(c.client_data->>'dataVigencia', 'DD/MM/YYYY')
            WHEN c.client_data->>'inicioVigencia' ~ '^\\d{4}-\\d{2}-\\d{2}' THEN (c.client_data->>'inicioVigencia')::date
            WHEN c.client_data->>'inicioVigencia' ~ '^\\d{2}/\\d{2}/\\d{4}' THEN to_date(c.client_data->>'inicioVigencia', 'DD/MM/YYYY')
            WHEN c.client_data->>'vigencia' ~ '^\\d{4}-\\d{2}-\\d{2}' THEN (c.client_data->>'vigencia')::date
            WHEN c.client_data->>'vigencia' ~ '^\\d{2}/\\d{2}/\\d{4}' THEN to_date(c.client_data->>'vigencia', 'DD/MM/YYYY')
            ELSE NULL
          END,
          c.created_at::date
        ) + interval '1 year' - interval '1 day'
      )::date,
      updated_at = NOW()
    FROM cotacoes c
    WHERE c.id = s.cotacao_id
      AND (
        s.issue_date <> COALESCE(
          CASE
            WHEN c.client_data->>'dataInicioVigencia' ~ '^\\d{4}-\\d{2}-\\d{2}' THEN (c.client_data->>'dataInicioVigencia')::date
            WHEN c.client_data->>'dataInicioVigencia' ~ '^\\d{2}/\\d{2}/\\d{4}' THEN to_date(c.client_data->>'dataInicioVigencia', 'DD/MM/YYYY')
            WHEN c.client_data->>'dataVigencia' ~ '^\\d{4}-\\d{2}-\\d{2}' THEN (c.client_data->>'dataVigencia')::date
            WHEN c.client_data->>'dataVigencia' ~ '^\\d{2}/\\d{2}/\\d{4}' THEN to_date(c.client_data->>'dataVigencia', 'DD/MM/YYYY')
            WHEN c.client_data->>'inicioVigencia' ~ '^\\d{4}-\\d{2}-\\d{2}' THEN (c.client_data->>'inicioVigencia')::date
            WHEN c.client_data->>'inicioVigencia' ~ '^\\d{2}/\\d{2}/\\d{4}' THEN to_date(c.client_data->>'inicioVigencia', 'DD/MM/YYYY')
            WHEN c.client_data->>'vigencia' ~ '^\\d{4}-\\d{2}-\\d{2}' THEN (c.client_data->>'vigencia')::date
            WHEN c.client_data->>'vigencia' ~ '^\\d{2}/\\d{2}/\\d{4}' THEN to_date(c.client_data->>'vigencia', 'DD/MM/YYYY')
            ELSE NULL
          END,
          c.created_at::date
        )
        OR s.expiry_date <> (
          COALESCE(
            CASE
              WHEN c.client_data->>'dataInicioVigencia' ~ '^\\d{4}-\\d{2}-\\d{2}' THEN (c.client_data->>'dataInicioVigencia')::date
              WHEN c.client_data->>'dataInicioVigencia' ~ '^\\d{2}/\\d{2}/\\d{4}' THEN to_date(c.client_data->>'dataInicioVigencia', 'DD/MM/YYYY')
              WHEN c.client_data->>'dataVigencia' ~ '^\\d{4}-\\d{2}-\\d{2}' THEN (c.client_data->>'dataVigencia')::date
              WHEN c.client_data->>'dataVigencia' ~ '^\\d{2}/\\d{2}/\\d{4}' THEN to_date(c.client_data->>'dataVigencia', 'DD/MM/YYYY')
              WHEN c.client_data->>'inicioVigencia' ~ '^\\d{4}-\\d{2}-\\d{2}' THEN (c.client_data->>'inicioVigencia')::date
              WHEN c.client_data->>'inicioVigencia' ~ '^\\d{2}/\\d{2}/\\d{4}' THEN to_date(c.client_data->>'inicioVigencia', 'DD/MM/YYYY')
              WHEN c.client_data->>'vigencia' ~ '^\\d{4}-\\d{2}-\\d{2}' THEN (c.client_data->>'vigencia')::date
              WHEN c.client_data->>'vigencia' ~ '^\\d{2}/\\d{2}/\\d{4}' THEN to_date(c.client_data->>'vigencia', 'DD/MM/YYYY')
              ELSE NULL
            END,
            c.created_at::date
          ) + interval '1 year' - interval '1 day'
        )::date
      )
  `;

  // Comissões a pagar
  await sql`
    CREATE TABLE IF NOT EXISTS commissions (
      id              TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      sale_id         TEXT NOT NULL REFERENCES sales(id),
      partner_id      TEXT NOT NULL REFERENCES partners(id),
      amount          NUMERIC(12,2) NOT NULL,
      rate            NUMERIC(5,2) NOT NULL,
      status          TEXT NOT NULL DEFAULT 'pendente',
      reference_month TEXT,
      payment_date    DATE,
      notes           TEXT,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`ALTER TABLE commissions ADD COLUMN IF NOT EXISTS corretora_id TEXT REFERENCES corretoras(id)`;
  await sql`ALTER TABLE commissions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`;
  await sql`CREATE INDEX IF NOT EXISTS idx_commissions_corretora_id ON commissions (corretora_id)`;
  await sql`UPDATE commissions SET corretora_id = 'corretora_net4life_001' WHERE corretora_id IS NULL`;

  // Log de sincronização com sistemas externos (Wix, CV CRM, Meta)
  await sql`
    CREATE TABLE IF NOT EXISTS sync_log (
      id            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      entity_type   TEXT NOT NULL,
      entity_id     TEXT NOT NULL,
      source_system TEXT NOT NULL,
      direction     TEXT NOT NULL,
      event_type    TEXT NOT NULL,
      status        TEXT NOT NULL,
      payload       JSONB NOT NULL DEFAULT '{}',
      error_message TEXT,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS sync_log_entity  ON sync_log (entity_type, entity_id)`;
  await sql`CREATE INDEX IF NOT EXISTS sync_log_created ON sync_log (created_at DESC)`;

  // Links públicos white-label para contratação externa
  await sql`
    CREATE TABLE IF NOT EXISTS public_sale_links (
      id                TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      token             TEXT UNIQUE NOT NULL,
      partner_id        TEXT NOT NULL REFERENCES partners(id),
      product_id        TEXT REFERENCES products(id),
      flow_type         TEXT NOT NULL DEFAULT 'external',
      label             TEXT,
      status            TEXT NOT NULL DEFAULT 'active',
      expires_at        TIMESTAMPTZ,
      used_at           TIMESTAMPTZ,
      metadata          JSONB NOT NULL DEFAULT '{}',
      created_by_user_id TEXT,
      link_type         TEXT NOT NULL DEFAULT 'seller',
      seller_user_id    TEXT,
      discount_percent  INT NOT NULL DEFAULT 0,
      is_exclusive      BOOLEAN NOT NULL DEFAULT false,
      target_document   TEXT,
      target_name       TEXT,
      max_uses          INT,
      used_count        INT NOT NULL DEFAULT 0,
      views_count       INT NOT NULL DEFAULT 0,
      unique_views_count INT NOT NULL DEFAULT 0,
      last_accessed_at  TIMESTAMPTZ,
      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`ALTER TABLE public_sale_links ADD COLUMN IF NOT EXISTS discount_percent INT NOT NULL DEFAULT 0`;
  await sql`ALTER TABLE public_sale_links ADD COLUMN IF NOT EXISTS is_exclusive BOOLEAN NOT NULL DEFAULT false`;
  await sql`ALTER TABLE public_sale_links ADD COLUMN IF NOT EXISTS target_document TEXT`;
  await sql`ALTER TABLE public_sale_links ADD COLUMN IF NOT EXISTS target_name TEXT`;
  await sql`ALTER TABLE public_sale_links ADD COLUMN IF NOT EXISTS max_uses INT`;
  await sql`ALTER TABLE public_sale_links ADD COLUMN IF NOT EXISTS used_count INT NOT NULL DEFAULT 0`;
  await sql`ALTER TABLE public_sale_links ADD COLUMN IF NOT EXISTS views_count INT NOT NULL DEFAULT 0`;
  await sql`ALTER TABLE public_sale_links ADD COLUMN IF NOT EXISTS unique_views_count INT NOT NULL DEFAULT 0`;
  await sql`ALTER TABLE public_sale_links ADD COLUMN IF NOT EXISTS last_accessed_at TIMESTAMPTZ`;
  await sql`ALTER TABLE public_sale_links ADD COLUMN IF NOT EXISTS link_type TEXT NOT NULL DEFAULT 'seller'`;
  await sql`ALTER TABLE public_sale_links ADD COLUMN IF NOT EXISTS seller_user_id TEXT`;
  await sql`CREATE INDEX IF NOT EXISTS public_sale_links_partner_id ON public_sale_links (partner_id)`;
  await sql`CREATE INDEX IF NOT EXISTS public_sale_links_token      ON public_sale_links (token)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_public_sale_links_target_doc ON public_sale_links (target_document)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_public_sale_links_is_exclusive ON public_sale_links (is_exclusive)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_public_sale_links_seller_user_id ON public_sale_links (seller_user_id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_public_sale_links_link_type ON public_sale_links (link_type)`;

  // Logs de auditoria e métricas de acesso aos links de venda
  await sql`
    CREATE TABLE IF NOT EXISTS sale_link_access_logs (
      id         TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      link_id    TEXT NOT NULL REFERENCES public_sale_links(id) ON DELETE CASCADE,
      token      TEXT NOT NULL,
      partner_id TEXT NOT NULL REFERENCES partners(id) ON DELETE CASCADE,
      ip_hash    TEXT NOT NULL,
      user_agent TEXT,
      referer    TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_sale_link_access_logs_link_id    ON sale_link_access_logs (link_id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_sale_link_access_logs_token      ON sale_link_access_logs (token)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_sale_link_access_logs_partner_id ON sale_link_access_logs (partner_id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_sale_link_access_logs_link_ip    ON sale_link_access_logs (link_id, ip_hash)`;

  // Rascunhos de cotação do fluxo interno (migração 031)
  await sql`
    CREATE TABLE IF NOT EXISTS cotacao_rascunhos (
      id              TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      user_id         TEXT NOT NULL,
      partner_id      TEXT REFERENCES partners(id) ON DELETE CASCADE,
      product_id      TEXT,
      step            INT NOT NULL DEFAULT 1,
      client_name     TEXT,
      client_cpf_cnpj TEXT,
      payload         JSONB NOT NULL DEFAULT '{}',
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at      TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '30 days')
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_cotacao_rascunhos_user_updated ON cotacao_rascunhos (user_id, updated_at DESC)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_cotacao_rascunhos_expires_at   ON cotacao_rascunhos (expires_at)`;

  // Documentos de assinatura eletrônica
  await sql`
    CREATE TABLE IF NOT EXISTS signature_documents (
      id                    TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      cotacao_id            TEXT NOT NULL REFERENCES cotacoes(id),
      client_id             TEXT REFERENCES insurance_clients(id),
      provider              TEXT NOT NULL DEFAULT 'zapsign',
      external_document_id  TEXT,
      template_id           TEXT,
      sign_url              TEXT,
      signed_file_url       TEXT,
      status                TEXT NOT NULL DEFAULT 'pending',
      signed_at             TIMESTAMPTZ,
      last_event_type       TEXT,
      raw_payload           JSONB NOT NULL DEFAULT '{}',
      created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (provider, external_document_id)
    )
  `;
  await sql`ALTER TABLE signature_documents ADD COLUMN IF NOT EXISTS deadline_at TIMESTAMPTZ`;
  await sql`CREATE INDEX IF NOT EXISTS signature_documents_cotacao_id ON signature_documents (cotacao_id)`;
  await sql`CREATE INDEX IF NOT EXISTS signature_documents_client_id ON signature_documents (client_id)`;
  // Garante no máximo 1 contrato ativo por cotação a nível de banco, não só via checagem em aplicação
  // (clientData.contratoToken pode ser perdido/resetado sem essa garantia).
  await sql`
    DROP INDEX IF EXISTS signature_documents_unique_active_cotacao;
  `;
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS signature_documents_unique_active_cotacao
    ON signature_documents (cotacao_id)
    WHERE status NOT IN ('cancelled', 'refused', 'expired');
  `;

  // Controle de uso de cupom promocional — o Wix só guarda um contador estático (quantidadeUsada)
  // que nunca é incrementado pelo DuoLife; aqui mantemos o controle real e atômico do lado do DuoLife.
  await sql`
    CREATE TABLE IF NOT EXISTS cupom_usos (
      cupom_codigo TEXT PRIMARY KEY,
      usos         INTEGER NOT NULL DEFAULT 0,
      limite       INTEGER,
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS cupom_uso_eventos (
      id           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      cupom_codigo TEXT NOT NULL,
      cotacao_id   TEXT NOT NULL UNIQUE REFERENCES cotacoes(id),
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // Operações financeiras por cotação/produto
  await sql`
    CREATE TABLE IF NOT EXISTS payment_orders (
      id                        TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      cotacao_id                TEXT NOT NULL REFERENCES cotacoes(id),
      client_id                 TEXT REFERENCES insurance_clients(id),
      partner_id                TEXT NOT NULL REFERENCES partners(id),
      product_id                TEXT NOT NULL REFERENCES products(id),
      provider                  TEXT NOT NULL DEFAULT 'asaas',
      provider_customer_id      TEXT,
      external_payment_id       TEXT,
      external_installment_id   TEXT,
      billing_type              TEXT,
      status                    TEXT NOT NULL DEFAULT 'pending',
      amount_total              NUMERIC(12,2),
      installment_count         INTEGER NOT NULL DEFAULT 1,
      paid_installments         INTEGER NOT NULL DEFAULT 0,
      paid_amount               NUMERIC(12,2) NOT NULL DEFAULT 0,
      due_date                  DATE,
      invoice_url               TEXT,
      bank_slip_url             TEXT,
      pix_qr_code_url           TEXT,
      description               TEXT,
      raw_payload               JSONB NOT NULL DEFAULT '{}',
      created_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS payment_orders_cotacao_id ON payment_orders (cotacao_id)`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS payment_orders_unique_cotacao ON payment_orders (cotacao_id)`;
  await sql`CREATE INDEX IF NOT EXISTS payment_orders_client_id ON payment_orders (client_id)`;
  await sql`CREATE INDEX IF NOT EXISTS payment_orders_external_payment_id ON payment_orders (external_payment_id)`;
  await sql`CREATE INDEX IF NOT EXISTS payment_orders_external_installment_id ON payment_orders (external_installment_id)`;

  // Parcelas individuais da cobrança
  await sql`
    CREATE TABLE IF NOT EXISTS payment_installments (
      id                      TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      payment_order_id        TEXT NOT NULL REFERENCES payment_orders(id) ON DELETE CASCADE,
      cotacao_id              TEXT NOT NULL REFERENCES cotacoes(id),
      client_id               TEXT REFERENCES insurance_clients(id),
      provider                TEXT NOT NULL DEFAULT 'asaas',
      external_payment_id     TEXT NOT NULL,
      external_installment_id TEXT,
      installment_number      INTEGER NOT NULL DEFAULT 1,
      status                  TEXT NOT NULL DEFAULT 'pending',
      billing_type            TEXT,
      amount                  NUMERIC(12,2),
      net_amount              NUMERIC(12,2),
      due_date                DATE,
      paid_at                 TIMESTAMPTZ,
      invoice_url             TEXT,
      bank_slip_url           TEXT,
      pix_qr_code_url         TEXT,
      raw_payload             JSONB NOT NULL DEFAULT '{}',
      created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (provider, external_payment_id)
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS payment_installments_order_id ON payment_installments (payment_order_id)`;
  await sql`CREATE INDEX IF NOT EXISTS payment_installments_cotacao_id ON payment_installments (cotacao_id)`;
  await sql`CREATE INDEX IF NOT EXISTS payment_installments_client_id ON payment_installments (client_id)`;
  await sql`CREATE INDEX IF NOT EXISTS payment_installments_external_installment_id ON payment_installments (external_installment_id)`;

  // Trilhas de webhook para auditoria e reprocessamento
  await sql`
    CREATE TABLE IF NOT EXISTS webhook_events (
      id              TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      provider        TEXT NOT NULL,
      event_type      TEXT,
      external_id     TEXT,
      signature_valid BOOLEAN,
      payload         JSONB NOT NULL DEFAULT '{}',
      processed       BOOLEAN NOT NULL DEFAULT false,
      error_message   TEXT,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS webhook_events_provider_created_at ON webhook_events (provider, created_at DESC)`;
  await sql`ALTER TABLE webhook_events ADD COLUMN IF NOT EXISTS retry_count INT NOT NULL DEFAULT 0`;
  await sql`ALTER TABLE webhook_events ADD COLUMN IF NOT EXISTS last_retried_at TIMESTAMPTZ`;
  await sql`ALTER TABLE webhook_events ADD COLUMN IF NOT EXISTS request_headers JSONB`;
  await sql`CREATE INDEX IF NOT EXISTS idx_webhook_events_processed ON webhook_events (processed)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_webhook_events_created_at ON webhook_events (created_at DESC)`;
  await sql`
    DELETE FROM webhook_events
    WHERE id IN (
      SELECT id
      FROM (
        SELECT id,
               ROW_NUMBER() OVER (
                 PARTITION BY provider, external_id
                 ORDER BY created_at DESC, id DESC
               ) as rnum
        FROM webhook_events
        WHERE external_id IS NOT NULL
      ) t
      WHERE t.rnum > 1
    )
  `;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_webhook_events_provider_external_id ON webhook_events (provider, external_id) WHERE external_id IS NOT NULL`;

  // Usuários admin internos da DuoLife
  await sql`
    CREATE TABLE IF NOT EXISTS admin_users (
      id            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      name          TEXT NOT NULL,
      email         TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role          TEXT NOT NULL DEFAULT 'staff',
      is_active     BOOLEAN NOT NULL DEFAULT true,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  const [bootstrapAdminRow] = await sql`
    SELECT id
    FROM admin_users
    WHERE email = ${bootstrapAdminConfig.email}
    LIMIT 1
  `;

  if (!bootstrapAdminRow) {
    const passwordHash = await bcrypt.hash(bootstrapAdminConfig.password, 10);
    await sql`
      INSERT INTO admin_users (name, email, password_hash, role, is_active)
      VALUES (${bootstrapAdminConfig.name}, ${bootstrapAdminConfig.email}, ${passwordHash}, ${bootstrapAdminConfig.role}, true)
    `;
  }

  // Templates de E-mail
  await sql`
    CREATE TABLE IF NOT EXISTS email_templates (
      id          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      code        TEXT UNIQUE NOT NULL,
      name        TEXT NOT NULL,
      subject     TEXT NOT NULL,
      body_html   TEXT NOT NULL,
      body_text   TEXT,
      variables   JSONB NOT NULL DEFAULT '[]'::jsonb,
      design_json JSONB DEFAULT NULL,
      is_active   BOOLEAN NOT NULL DEFAULT true,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`ALTER TABLE email_templates ADD COLUMN IF NOT EXISTS design_json JSONB DEFAULT NULL`;
  await sql`ALTER TABLE email_templates ADD COLUMN IF NOT EXISTS external_id TEXT DEFAULT NULL`;
  await sql`ALTER TABLE email_templates ADD COLUMN IF NOT EXISTS last_synced_at TIMESTAMPTZ DEFAULT NULL`;
  await sql`CREATE INDEX IF NOT EXISTS idx_email_templates_code ON email_templates (code)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_email_templates_external_id ON email_templates (external_id)`;

  // Logs de Disparo de E-mail
  await sql`
    CREATE TABLE IF NOT EXISTS email_dispatch_logs (
      id              TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      template_code   TEXT,
      recipient_email TEXT NOT NULL,
      recipient_name  TEXT,
      subject         TEXT NOT NULL,
      body_html       TEXT,
      status          TEXT NOT NULL DEFAULT 'sent',
      provider        TEXT NOT NULL DEFAULT 'nodemailer_smtp',
      error_message   TEXT,
      metadata        JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`ALTER TABLE email_dispatch_logs ADD COLUMN IF NOT EXISTS body_html TEXT;`;
  await sql`CREATE INDEX IF NOT EXISTS idx_email_dispatch_logs_template ON email_dispatch_logs (template_code)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_email_dispatch_logs_created ON email_dispatch_logs (created_at DESC)`;

  // Templates de Contrato e Termos de Adesão
  await sql`
    CREATE TABLE IF NOT EXISTS contract_templates (
      id                TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      slug              TEXT UNIQUE NOT NULL,
      ramo_id           TEXT NOT NULL,
      nome              TEXT NOT NULL,
      descricao         TEXT,
      versao            INT NOT NULL DEFAULT 1,
      ativo             BOOLEAN NOT NULL DEFAULT true,
      titulo            TEXT NOT NULL,
      subtitulo         TEXT,
      declaracao_texto  TEXT NOT NULL,
      tabela_proponente JSONB NOT NULL DEFAULT '[]'::jsonb,
      tabela_condicoes  JSONB NOT NULL DEFAULT '[]'::jsonb,
      configuracoes     JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_contract_templates_slug ON contract_templates (slug)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_contract_templates_ramo_id ON contract_templates (ramo_id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_contract_templates_ativo ON contract_templates (ativo)`;

  // Gatilhos e Árvores de Decisão
  await sql`
    CREATE TABLE IF NOT EXISTS automation_triggers (
      id              TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      code            TEXT UNIQUE NOT NULL,
      name            TEXT NOT NULL,
      description     TEXT,
      event_type      TEXT NOT NULL,
      is_active       BOOLEAN NOT NULL DEFAULT true,
      tree_definition JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_automation_triggers_event ON automation_triggers (event_type)`;

  // Logs de Execução de Automações
  await sql`
    CREATE TABLE IF NOT EXISTS automation_trigger_logs (
      id               TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      trigger_id       TEXT REFERENCES automation_triggers(id) ON DELETE SET NULL,
      event_type       TEXT NOT NULL,
      context_id       TEXT,
      context_data     JSONB NOT NULL DEFAULT '{}'::jsonb,
      evaluated_nodes  JSONB NOT NULL DEFAULT '[]'::jsonb,
      actions_executed JSONB NOT NULL DEFAULT '[]'::jsonb,
      status           TEXT NOT NULL DEFAULT 'success',
      error_message    TEXT,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_automation_trigger_logs_event ON automation_trigger_logs (event_type, created_at DESC)`;

  // Notificações de Renovação de Apólices (D-60, D-30, D-15, D-0)
  await sql`
    CREATE TABLE IF NOT EXISTS policy_renewal_notifications (
      id              TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      sale_id         TEXT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
      cotacao_id      TEXT NOT NULL REFERENCES cotacoes(id),
      client_id       TEXT REFERENCES insurance_clients(id),
      partner_id      TEXT NOT NULL REFERENCES partners(id),
      partner_user_id TEXT REFERENCES partner_users(id),
      window_days     INTEGER NOT NULL,
      target_date     DATE NOT NULL,
      recipient_email TEXT NOT NULL,
      status          TEXT NOT NULL DEFAULT 'sent',
      email_log_id    TEXT REFERENCES email_dispatch_logs(id),
      metadata        JSONB NOT NULL DEFAULT '{}',
      sent_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (sale_id, window_days, target_date)
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_renewal_notif_sale_id ON policy_renewal_notifications (sale_id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_renewal_notif_partner_id ON policy_renewal_notifications (partner_id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_renewal_notif_target_date ON policy_renewal_notifications (target_date)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_renewal_notif_sent_at ON policy_renewal_notifications (sent_at DESC)`;

  // Notificações de Inadimplência Asaas (A Vencer e Vencidas)
  await sql`
    CREATE TABLE IF NOT EXISTS delinquency_notifications (
      id                TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      installment_id    TEXT NOT NULL REFERENCES payment_installments(id) ON DELETE CASCADE,
      payment_order_id  TEXT NOT NULL REFERENCES payment_orders(id) ON DELETE CASCADE,
      cotacao_id        TEXT NOT NULL REFERENCES cotacoes(id),
      client_id         TEXT REFERENCES insurance_clients(id),
      partner_id        TEXT NOT NULL REFERENCES partners(id),
      notification_type TEXT NOT NULL,
      trigger_day       INTEGER NOT NULL,
      due_date          DATE NOT NULL,
      recipient_email   TEXT NOT NULL,
      recipient_type    TEXT NOT NULL DEFAULT 'broker',
      status            TEXT NOT NULL DEFAULT 'sent',
      email_log_id      TEXT REFERENCES email_dispatch_logs(id),
      metadata          JSONB NOT NULL DEFAULT '{}',
      sent_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (installment_id, notification_type, trigger_day)
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_delinquency_notif_installment_id ON delinquency_notifications (installment_id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_delinquency_notif_partner_id ON delinquency_notifications (partner_id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_delinquency_notif_due_date ON delinquency_notifications (due_date)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_delinquency_notif_sent_at ON delinquency_notifications (sent_at DESC)`;

  // Histórico e Logs de Execução do Cronjob de Lifecycle
  await sql`
    CREATE TABLE IF NOT EXISTS lifecycle_cron_logs (
      id                   TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      job_type             TEXT NOT NULL DEFAULT 'full',
      status               TEXT NOT NULL DEFAULT 'success',
      renewals_scanned     INTEGER NOT NULL DEFAULT 0,
      renewals_notified    INTEGER NOT NULL DEFAULT 0,
      renewals_skipped     INTEGER NOT NULL DEFAULT 0,
      delinquency_scanned  INTEGER NOT NULL DEFAULT 0,
      delinquency_notified INTEGER NOT NULL DEFAULT 0,
      delinquency_skipped  INTEGER NOT NULL DEFAULT 0,
      errors               JSONB NOT NULL DEFAULT '[]',
      duration_ms          INTEGER NOT NULL DEFAULT 0,
      triggered_by         TEXT NOT NULL DEFAULT 'cron',
      created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_lifecycle_cron_logs_created_at ON lifecycle_cron_logs (created_at DESC)`;

  // Reparo idempotente de registros com valores financeiros inflados (* 100) legados
  try {
    await sql`
      UPDATE cotacoes
      SET importancia_segurada = 100000.00
      WHERE importancia_segurada = 10000000.00
        AND (
          client_data->>'tipo' ILIKE '%100k%'
          OR client_data->>'tipoDePlano' ILIKE '%100k%'
          OR client_data->>'nomePlano' ILIKE '%100k%'
          OR client_data->>'nomePlano' ILIKE '%100 mil%'
          OR client_data->>'planoNome' ILIKE '%100k%'
        )
    `;
    await sql`
      UPDATE cotacoes
      SET importancia_segurada = 200000.00
      WHERE importancia_segurada = 20000000.00
        AND (
          client_data->>'tipo' ILIKE '%200k%'
          OR client_data->>'tipoDePlano' ILIKE '%200k%'
          OR client_data->>'nomePlano' ILIKE '%200k%'
          OR client_data->>'nomePlano' ILIKE '%200 mil%'
        )
    `;
    await sql`
      UPDATE cotacoes
      SET importancia_segurada = 300000.00
      WHERE importancia_segurada = 30000000.00
        AND (
          client_data->>'tipo' ILIKE '%300k%'
          OR client_data->>'tipoDePlano' ILIKE '%300k%'
          OR client_data->>'nomePlano' ILIKE '%300k%'
          OR client_data->>'nomePlano' ILIKE '%300 mil%'
        )
    `;
    await sql`
      UPDATE cotacoes
      SET importancia_segurada = 500000.00
      WHERE importancia_segurada = 50000000.00
        AND (
          client_data->>'tipo' ILIKE '%500k%'
          OR client_data->>'tipoDePlano' ILIKE '%500k%'
          OR client_data->>'nomePlano' ILIKE '%500k%'
          OR client_data->>'nomePlano' ILIKE '%500 mil%'
        )
    `;
    await sql`
      UPDATE cotacoes
      SET premio_final = ROUND(premio_final / 100.0, 2)
      WHERE premio_final >= 10000.00
        AND premio_final <= 100000.00
        AND (
          client_data->>'tipo' ILIKE ANY (ARRAY['%100k%', '%200k%', '%300k%', '%500k%'])
          OR client_data->>'nomePlano' ILIKE ANY (ARRAY['%100k%', '%200k%', '%300k%', '%500k%', '%100 mil%', '%200 mil%', '%300 mil%', '%500 mil%'])
        )
    `;

    // -------------------------------------------------------------
    // Infraestrutura de Tabelas da Camada MCP (Model Context Protocol)
    // -------------------------------------------------------------
    // 1. Chaves de API MCP
    await sql`
      CREATE TABLE IF NOT EXISTS mcp_api_keys (
        id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
        name TEXT NOT NULL,
        key_prefix TEXT NOT NULL,
        key_hash TEXT UNIQUE NOT NULL,
        scopes TEXT[] NOT NULL DEFAULT '{}',
        rate_limit_per_minute INT NOT NULL DEFAULT 120,
        is_active BOOLEAN NOT NULL DEFAULT true,
        expires_at TIMESTAMPTZ,
        last_used_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS idx_mcp_api_keys_hash ON mcp_api_keys (key_hash) WHERE is_active = true`;

    // Seed da Chave Oficial para Agente WhatsApp
    await sql`
      INSERT INTO mcp_api_keys (
        id,
        name,
        key_prefix,
        key_hash,
        scopes,
        rate_limit_per_minute,
        is_active,
        created_at
      )
      VALUES (
        'mcp_key_whatsapp_live_001',
        'Agente WhatsApp DuoLife Oficial',
        'dlmcp_live_8af4e',
        'a3da0bb8e9861c62bf82ece638c77169d8729f0347b5a7514d1c3a5ac5a09b51',
        ARRAY['insurance:catalog:read', 'insurance:quote', 'insurance:sale:create', 'insurance:sale:read', 'insurance:contract:create', 'insurance:payment:read'],
        300,
        true,
        NOW()
      )
      ON CONFLICT (key_hash) DO NOTHING
    `;

    // 2. Sessões Comerciais Assistidas por IA (AI Sales Sessions)
    await sql`
      CREATE TABLE IF NOT EXISTS ai_sales_sessions (
        id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
        channel TEXT NOT NULL DEFAULT 'whatsapp',
        external_conversation_id TEXT NOT NULL,
        external_customer_id TEXT,
        phone TEXT NOT NULL,
        product_id TEXT REFERENCES products(id),
        flow_key TEXT NOT NULL DEFAULT 'rc_professional_v1',
        status TEXT NOT NULL DEFAULT 'started',
        collected_data JSONB NOT NULL DEFAULT '{}'::jsonb,
        cotacao_id TEXT REFERENCES cotacoes(id),
        signature_document_id TEXT REFERENCES signature_documents(id),
        payment_order_id TEXT REFERENCES payment_orders(id),
        sale_id TEXT REFERENCES sales(id),
        human_handoff_required BOOLEAN NOT NULL DEFAULT false,
        human_handoff_reason TEXT,
        human_handoff_notes TEXT,
        last_interaction_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;
    await sql`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_sales_sessions_active_convo
        ON ai_sales_sessions (channel, external_conversation_id)
        WHERE status NOT IN ('cancelled', 'expired', 'policy_issued')
    `;
    await sql`CREATE INDEX IF NOT EXISTS idx_ai_sales_sessions_phone ON ai_sales_sessions (phone)`;
    await sql`CREATE INDEX IF NOT EXISTS idx_ai_sales_sessions_status ON ai_sales_sessions (status)`;
    await sql`CREATE INDEX IF NOT EXISTS idx_ai_sales_sessions_cotacao_id ON ai_sales_sessions (cotacao_id)`;

    // 3. Auditoria MCP (mcp_audit_logs)
    await sql`
      CREATE TABLE IF NOT EXISTS mcp_audit_logs (
        id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
        request_id TEXT NOT NULL,
        client_id TEXT REFERENCES mcp_api_keys(id),
        tool TEXT NOT NULL,
        sale_session_id TEXT REFERENCES ai_sales_sessions(id) ON DELETE SET NULL,
        result_status TEXT NOT NULL,
        error_code TEXT,
        duration_ms INT NOT NULL DEFAULT 0,
        input_redacted JSONB NOT NULL DEFAULT '{}'::jsonb,
        output_redacted JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS idx_mcp_audit_logs_session ON mcp_audit_logs (sale_session_id)`;
    await sql`CREATE INDEX IF NOT EXISTS idx_mcp_audit_logs_tool ON mcp_audit_logs (tool)`;
    await sql`CREATE INDEX IF NOT EXISTS idx_mcp_audit_logs_created_at ON mcp_audit_logs (created_at DESC)`;

    // 4. Auditoria de Ações Administrativas e de Negócio (action_audit_logs)
    await sql`
      CREATE TABLE IF NOT EXISTS action_audit_logs (
        id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
        user_id TEXT,
        user_name TEXT NOT NULL,
        user_email TEXT NOT NULL,
        user_role TEXT NOT NULL,
        ip_address TEXT,
        user_agent TEXT,
        action TEXT NOT NULL,
        module TEXT NOT NULL,
        target_type TEXT,
        target_id TEXT,
        target_name TEXT,
        description TEXT NOT NULL,
        old_state JSONB DEFAULT NULL,
        new_state JSONB DEFAULT NULL,
        diff JSONB DEFAULT NULL,
        status TEXT NOT NULL DEFAULT 'success',
        error_message TEXT DEFAULT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS idx_action_audit_logs_created_at ON action_audit_logs (created_at DESC)`;
    await sql`CREATE INDEX IF NOT EXISTS idx_action_audit_logs_module ON action_audit_logs (module)`;
    await sql`CREATE INDEX IF NOT EXISTS idx_action_audit_logs_action ON action_audit_logs (action)`;
    await sql`CREATE INDEX IF NOT EXISTS idx_action_audit_logs_user_id ON action_audit_logs (user_id)`;
    await sql`CREATE INDEX IF NOT EXISTS idx_action_audit_logs_target ON action_audit_logs (target_type, target_id)`;
    await sql`CREATE INDEX IF NOT EXISTS idx_action_audit_logs_status ON action_audit_logs (status)`;
  } catch {
    // Silencia se tabelas estiverem em criação
  }
}

let seeded = false;
let seedPromise: Promise<void> | null = null;

export async function seedInitialData(): Promise<void> {
  if (seeded) return;
  if (!seedPromise) {
    seedPromise = runSeedInitialData();
  }
  try {
    await seedPromise;
    seeded = true;
  } catch (error) {
    seedPromise = null;
    throw error;
  }
}

async function runSeedInitialData(): Promise<void> {
  // 1. Caso exista algum produto de RC Médicos com ID diferente de 'prod-rc-med-001',
  // libera o código 'RC-MED-001' temporariamente para unificar sob 'prod-rc-med-001'
  await sql`
    UPDATE products
    SET code = 'RC-MED-LEGACY-' || SUBSTRING(id FROM 1 FOR 8)
    WHERE (code = 'RC-MED-001' OR flow_key IN ('rc-medicos', 'rc_medicos_v1'))
      AND id != 'prod-rc-med-001'
  `;

  // 2. Produto 2: RC Profissional — Médicos & Profissionais da Saúde (Em Desenvolvimento)
  await sql`
    INSERT INTO products (
      id, name, code, category, product_type, integration_type,
      insurer_name, insurer_cnpj, description, public_title, target_audience,
      base_commission_rate, min_premium, flow_key, pricing_strategy, policy_prefix,
      is_active, is_quoteable, is_contractable, is_payable,
      validity_days, sale_recognition, renewal_enabled, requires_underwriting
    )
    VALUES (
      'prod-rc-med-001',
      'RC Profissional — Médicos & Profissionais da Saúde',
      'RC-MED-001',
      COALESCE((SELECT category FROM products WHERE code LIKE 'RC-MED-LEGACY-%' LIMIT 1), 'Responsabilidade Civil Profissional'),
      'insurance',
      'full_journey',
      COALESCE((SELECT insurer_name FROM products WHERE code LIKE 'RC-MED-LEGACY-%' LIMIT 1), 'Kovr Seguradora'),
      (SELECT insurer_cnpj FROM products WHERE code LIKE 'RC-MED-LEGACY-%' LIMIT 1),
      'Proteção completa contra reclamações de erro médico, procedimentos cirúrgicos, custos de defesa em conselhos de classe (CRM) e indenizações de terceiros.',
      'Seguro RC Profissional Médicos',
      'Médicos de todas as especialidades, cirurgiões, residentes e clínicas médicas',
      COALESCE((SELECT base_commission_rate FROM products WHERE code LIKE 'RC-MED-LEGACY-%' LIMIT 1), 30.73),
      (SELECT min_premium FROM products WHERE code LIKE 'RC-MED-LEGACY-%' LIMIT 1),
      'rc-medicos',
      'rc_medicos_planos_v1',
      'DL-RC-MED',
      true, true, true, true,
      365, 'on_payment', true, true
    )
    ON CONFLICT (id) DO UPDATE SET
      code = 'RC-MED-001',
      name = 'RC Profissional — Médicos & Profissionais da Saúde',
      flow_key = 'rc-medicos',
      pricing_strategy = 'rc_medicos_planos_v1',
      policy_prefix = 'DL-RC-MED',
      integration_type = 'full_journey',
      insurer_name = CASE
        WHEN products.insurer_name IS NULL OR products.insurer_name = 'KEV Seguros' THEN 'Kovr Seguradora'
        ELSE products.insurer_name
      END,
      base_commission_rate = CASE
        WHEN products.base_commission_rate IS NULL OR products.base_commission_rate IN (10, 15) THEN 30.73
        ELSE products.base_commission_rate
      END
  `;

  // Migra referências de eventuais registros legados de RC Médicos para 'prod-rc-med-001'
  await sql`UPDATE cotacoes SET product_id = 'prod-rc-med-001' WHERE product_id IN (SELECT id FROM products WHERE code LIKE 'RC-MED-LEGACY-%')`;
  await sql`UPDATE sales SET product_id = 'prod-rc-med-001' WHERE product_id IN (SELECT id FROM products WHERE code LIKE 'RC-MED-LEGACY-%')`;
  await sql`UPDATE leads SET product_id = 'prod-rc-med-001' WHERE product_id IN (SELECT id FROM products WHERE code LIKE 'RC-MED-LEGACY-%')`;
  await sql`UPDATE public_sale_links SET product_id = 'prod-rc-med-001' WHERE product_id IN (SELECT id FROM products WHERE code LIKE 'RC-MED-LEGACY-%')`;
  await sql`UPDATE payment_orders SET product_id = 'prod-rc-med-001' WHERE product_id IN (SELECT id FROM products WHERE code LIKE 'RC-MED-LEGACY-%')`;
  try {
    await sql`UPDATE ai_sales_sessions SET product_id = 'prod-rc-med-001' WHERE product_id IN (SELECT id FROM products WHERE code LIKE 'RC-MED-LEGACY-%')`;
  } catch {}
  await sql`
    INSERT INTO partner_commission_rates (partner_id, product_id, rate, valid_from, valid_until)
    SELECT partner_id, 'prod-rc-med-001', rate, valid_from, valid_until
    FROM partner_commission_rates
    WHERE product_id IN (SELECT id FROM products WHERE code LIKE 'RC-MED-LEGACY-%')
    ON CONFLICT (partner_id, product_id, valid_from) DO NOTHING
  `;
  await sql`DELETE FROM partner_commission_rates WHERE product_id IN (SELECT id FROM products WHERE code LIKE 'RC-MED-LEGACY-%')`;
  await sql`
    INSERT INTO partner_product_availability (partner_id, product_id, is_active)
    SELECT partner_id, 'prod-rc-med-001', BOOL_OR(is_active)
    FROM partner_product_availability
    WHERE product_id IN (SELECT id FROM products WHERE code LIKE 'RC-MED-LEGACY-%')
    GROUP BY partner_id
    ON CONFLICT (partner_id, product_id) DO UPDATE SET is_active = partner_product_availability.is_active OR EXCLUDED.is_active
  `;
  await sql`DELETE FROM partner_product_availability WHERE product_id IN (SELECT id FROM products WHERE code LIKE 'RC-MED-LEGACY-%')`;
  await sql`DELETE FROM products WHERE code LIKE 'RC-MED-LEGACY-%'`;

  // 3. Libera os códigos 'RC-ADV-001' e 'RC-001' caso estejam em linhas com id != 'prod-rc-001'
  await sql`
    UPDATE products
    SET code = 'RC-ADV-LEGACY-' || SUBSTRING(id FROM 1 FOR 8)
    WHERE code IN ('RC-ADV-001', 'RC-001')
      AND id != 'prod-rc-001'
  `;

  // 4. Produto 1 (Em Comercialização): RC Profissional — Advogados & Escritórios
  await sql`
    INSERT INTO products (
      id, name, code, category, product_type, integration_type,
      insurer_name, insurer_cnpj, description, public_title, target_audience,
      base_commission_rate, min_premium, flow_key, pricing_strategy, policy_prefix,
      is_active, is_quoteable, is_contractable, is_payable,
      validity_days, sale_recognition, renewal_enabled, requires_underwriting, required_documents
    )
    VALUES (
      'prod-rc-001',
      'RC Profissional — Advogados & Escritórios',
      'RC-ADV-001',
      'Responsabilidade Civil',
      'insurance',
      'full_journey',
      'KEV Seguros',
      '14.862.008/0001-23',
      'Seguro de Responsabilidade Civil Profissional para Advogados. Proteção contra falhas de prazos judiciais, erros em peças processuais e custos de defesa na OAB. Coberturas de R$ 100k até R$ 3 Milhões.',
      'Seguro RC Profissional Advogados',
      'Advogados autônomos e escritórios de advocacia',
      28.53,
      516.67,
      'rc-advogados',
      'rc_wix_planos_v1',
      'DL-RC-ADV',
      true, true, true, true,
      365, 'on_payment', true, false,
      '["Comprovante de Inscrição na OAB", "Documento de Identidade com CPF"]'::jsonb
    )
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      code = EXCLUDED.code,
      category = EXCLUDED.category,
      product_type = 'insurance',
      integration_type = 'full_journey',
      insurer_name = COALESCE(products.insurer_name, EXCLUDED.insurer_name),
      insurer_cnpj = COALESCE(products.insurer_cnpj, EXCLUDED.insurer_cnpj),
      description = EXCLUDED.description,
      public_title = EXCLUDED.public_title,
      target_audience = EXCLUDED.target_audience,
      base_commission_rate = CASE
        WHEN products.base_commission_rate IS NULL OR products.base_commission_rate = 15 THEN 28.53
        ELSE products.base_commission_rate
      END,
      min_premium = COALESCE(products.min_premium, EXCLUDED.min_premium),
      flow_key = 'rc-advogados',
      pricing_strategy = 'rc_wix_planos_v1',
      policy_prefix = 'DL-RC-ADV'
  `;

  // 5. Migra todas as referências apenas dos produtos legados/descontinuados para 'prod-rc-001'
  await sql`
    UPDATE cotacoes SET product_id = 'prod-rc-001'
    WHERE product_id IN (
      SELECT id FROM products
      WHERE id NOT IN ('prod-rc-001', 'prod-rc-med-001')
        AND (code IN ('RC-001', 'RC-ODONTO-001', 'RC-ENG-001', 'RC-CONT-001') OR code LIKE 'RC-MED-LEGACY-%' OR code LIKE 'RC-ADV-LEGACY-%' OR id IN ('prod-rc-odonto-001', 'prod-rc-eng-001', 'prod-rc-cont-001'))
    )
  `;
  await sql`
    UPDATE sales SET product_id = 'prod-rc-001'
    WHERE product_id IN (
      SELECT id FROM products
      WHERE id NOT IN ('prod-rc-001', 'prod-rc-med-001')
        AND (code IN ('RC-001', 'RC-ODONTO-001', 'RC-ENG-001', 'RC-CONT-001') OR code LIKE 'RC-MED-LEGACY-%' OR code LIKE 'RC-ADV-LEGACY-%' OR id IN ('prod-rc-odonto-001', 'prod-rc-eng-001', 'prod-rc-cont-001'))
    )
  `;
  await sql`
    UPDATE leads SET product_id = 'prod-rc-001'
    WHERE product_id IS NOT NULL AND product_id IN (
      SELECT id FROM products
      WHERE id NOT IN ('prod-rc-001', 'prod-rc-med-001')
        AND (code IN ('RC-001', 'RC-ODONTO-001', 'RC-ENG-001', 'RC-CONT-001') OR code LIKE 'RC-MED-LEGACY-%' OR code LIKE 'RC-ADV-LEGACY-%' OR id IN ('prod-rc-odonto-001', 'prod-rc-eng-001', 'prod-rc-cont-001'))
    )
  `;
  await sql`
    UPDATE public_sale_links SET product_id = 'prod-rc-001'
    WHERE product_id IS NOT NULL AND product_id IN (
      SELECT id FROM products
      WHERE id NOT IN ('prod-rc-001', 'prod-rc-med-001')
        AND (code IN ('RC-001', 'RC-ODONTO-001', 'RC-ENG-001', 'RC-CONT-001') OR code LIKE 'RC-MED-LEGACY-%' OR code LIKE 'RC-ADV-LEGACY-%' OR id IN ('prod-rc-odonto-001', 'prod-rc-eng-001', 'prod-rc-cont-001'))
    )
  `;
  await sql`
    UPDATE payment_orders SET product_id = 'prod-rc-001'
    WHERE product_id IN (
      SELECT id FROM products
      WHERE id NOT IN ('prod-rc-001', 'prod-rc-med-001')
        AND (code IN ('RC-001', 'RC-ODONTO-001', 'RC-ENG-001', 'RC-CONT-001') OR code LIKE 'RC-MED-LEGACY-%' OR code LIKE 'RC-ADV-LEGACY-%' OR id IN ('prod-rc-odonto-001', 'prod-rc-eng-001', 'prod-rc-cont-001'))
    )
  `;
  try {
    await sql`
      UPDATE ai_sales_sessions SET product_id = 'prod-rc-001'
      WHERE product_id IS NOT NULL AND product_id IN (
        SELECT id FROM products
        WHERE id NOT IN ('prod-rc-001', 'prod-rc-med-001')
          AND (code IN ('RC-001', 'RC-ODONTO-001', 'RC-ENG-001', 'RC-CONT-001') OR code LIKE 'RC-MED-LEGACY-%' OR code LIKE 'RC-ADV-LEGACY-%' OR id IN ('prod-rc-odonto-001', 'prod-rc-eng-001', 'prod-rc-cont-001'))
      )
    `;
  } catch {}

  await sql`
    INSERT INTO partner_commission_rates (partner_id, product_id, rate, valid_from, valid_until)
    SELECT partner_id, 'prod-rc-001', rate, valid_from, valid_until
    FROM partner_commission_rates
    WHERE product_id IN (
      SELECT id FROM products
      WHERE id NOT IN ('prod-rc-001', 'prod-rc-med-001')
        AND (code IN ('RC-001', 'RC-ODONTO-001', 'RC-ENG-001', 'RC-CONT-001') OR code LIKE 'RC-MED-LEGACY-%' OR code LIKE 'RC-ADV-LEGACY-%' OR id IN ('prod-rc-odonto-001', 'prod-rc-eng-001', 'prod-rc-cont-001'))
    )
    ON CONFLICT (partner_id, product_id, valid_from) DO NOTHING
  `;
  await sql`
    DELETE FROM partner_commission_rates
    WHERE product_id IN (
      SELECT id FROM products
      WHERE id NOT IN ('prod-rc-001', 'prod-rc-med-001')
        AND (code IN ('RC-001', 'RC-ODONTO-001', 'RC-ENG-001', 'RC-CONT-001') OR code LIKE 'RC-MED-LEGACY-%' OR code LIKE 'RC-ADV-LEGACY-%' OR id IN ('prod-rc-odonto-001', 'prod-rc-eng-001', 'prod-rc-cont-001'))
    )
  `;

  await sql`
    INSERT INTO partner_product_availability (partner_id, product_id, is_active)
    SELECT partner_id, 'prod-rc-001', BOOL_OR(is_active)
    FROM partner_product_availability
    WHERE product_id IN (
      SELECT id FROM products
      WHERE id NOT IN ('prod-rc-001', 'prod-rc-med-001')
        AND (code IN ('RC-001', 'RC-ODONTO-001', 'RC-ENG-001', 'RC-CONT-001') OR code LIKE 'RC-MED-LEGACY-%' OR code LIKE 'RC-ADV-LEGACY-%' OR id IN ('prod-rc-odonto-001', 'prod-rc-eng-001', 'prod-rc-cont-001'))
    )
    GROUP BY partner_id
    ON CONFLICT (partner_id, product_id) DO UPDATE SET is_active = partner_product_availability.is_active OR EXCLUDED.is_active
  `;
  await sql`
    DELETE FROM partner_product_availability
    WHERE product_id IN (
      SELECT id FROM products
      WHERE id NOT IN ('prod-rc-001', 'prod-rc-med-001')
        AND (code IN ('RC-001', 'RC-ODONTO-001', 'RC-ENG-001', 'RC-CONT-001') OR code LIKE 'RC-MED-LEGACY-%' OR code LIKE 'RC-ADV-LEGACY-%' OR id IN ('prod-rc-odonto-001', 'prod-rc-eng-001', 'prod-rc-cont-001'))
    )
  `;

  // 6. Remove definitivamente apenas os produtos legados descartados (preservando novos produtos criados pelo admin)
  await sql`
    DELETE FROM products
    WHERE id NOT IN ('prod-rc-001', 'prod-rc-med-001')
      AND (code IN ('RC-001', 'RC-ODONTO-001', 'RC-ENG-001', 'RC-CONT-001') OR code LIKE 'RC-MED-LEGACY-%' OR code LIKE 'RC-ADV-LEGACY-%' OR id IN ('prod-rc-odonto-001', 'prod-rc-eng-001', 'prod-rc-cont-001'))
  `;

  // 7. Garante disponibilidade inicial para parceiros ativos nos 2 produtos oficiais sem sobrescrever bloqueios do admin
  await sql`
    INSERT INTO partner_product_availability (partner_id, product_id, is_active)
    SELECT pa.id, pr.id, true
    FROM partners pa
    CROSS JOIN products pr
    WHERE pa.status = 'active' AND pr.id IN ('prod-rc-001', 'prod-rc-med-001')
    ON CONFLICT (partner_id, product_id) DO NOTHING
  `;

  // 8. Limpeza e auto-cura de resíduos de saúde em cotações de RC Advogados
  await sql`
    UPDATE cotacoes
    SET client_data = client_data - 'grupoTarifario' - 'grupoTarifarioLabel' - 'grupo' - 'crm' - 'crmUf' - 'cro' - 'croUf'
    WHERE (product_id = 'prod-rc-001' OR product_id IN (SELECT id FROM products WHERE flow_key IN ('rc-advogados', 'rc_advogados_v1', 'rc_professional_v1') OR code IN ('RC-ADV-001', 'RC-001')))
      AND (client_data ? 'grupoTarifario' OR client_data ? 'grupoTarifarioLabel' OR client_data ? 'grupo')
  `;

  // 9. Garante que os templates de contrato padrão existam
  try {
    await ensureDefaultContractTemplates();
  } catch {}
}
