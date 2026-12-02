/**
 * Proteção do legado: a migração da v2 é estritamente aditiva e toda ordem existente é
 * identificada como 'legacy'; rotinas legadas destrutivas não alcançam ordens v2.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');
const migration = readFileSync(path.join(root, 'db/migrations/033-billing-v2-architecture.sql'), 'utf8');
const sqlOnly = migration
  .split('\n')
  .filter((l) => !l.trim().startsWith('--'))
  .join('\n');

describe('migração 033 — não destrutiva', () => {
  it('não contém DROP, DELETE, TRUNCATE, UPDATE nem ALTER ... TYPE', () => {
    expect(sqlOnly).not.toMatch(/\bDROP\b/i);
    expect(sqlOnly).not.toMatch(/\bDELETE\s+FROM\b/i);
    expect(sqlOnly).not.toMatch(/\bTRUNCATE\b/i);
    expect(sqlOnly).not.toMatch(/\bUPDATE\s+\w+\s+SET\b/i);
    expect(sqlOnly).not.toMatch(/ALTER\s+COLUMN/i);
  });

  it('identifica todas as ordens existentes como legado via DEFAULT', () => {
    expect(sqlOnly).toMatch(/ADD COLUMN IF NOT EXISTS billing_model TEXT NOT NULL DEFAULT 'legacy'/);
  });

  it('colunas novas em payment_installments são anuláveis (legado permanece NULL)', () => {
    const adds = sqlOnly.match(/ALTER TABLE payment_installments ADD COLUMN IF NOT EXISTS [^;]+;/g) || [];
    expect(adds.length).toBeGreaterThan(0);
    for (const a of adds) expect(a).not.toMatch(/NOT NULL/);
  });

  it('033 é uma migração nova, aplicada depois das já existentes (sem reescrever anteriores)', () => {
    const files = readdirSync(path.join(root, 'db/migrations')).filter((f) => f.endsWith('.sql')).sort();
    const idx = files.indexOf('033-billing-v2-architecture.sql');
    expect(idx).toBeGreaterThan(-1);
    expect(files[idx - 1]).toBe('032-asaas-sync-reviews.sql');
  });
});

describe('rotinas legadas não alcançam ordens entrada + saldo', () => {
  const sync = readFileSync(path.join(root, 'src/lib/asaas-sync.ts'), 'utf8');
  it('reconciliação desvia ordens v2 antes de qualquer remoção local', () => {
    const divert = sync.indexOf('reconcileBillingV2Order(order.id)');
    const firstDelete = sync.indexOf('DELETE FROM payment_installments');
    expect(divert).toBeGreaterThan(0);
    expect(divert).toBeLessThan(firstDelete);
  });
  it('saneador de órfãs ignora ordens v2', () => {
    expect(sync).toMatch(/COALESCE\(po\.billing_model, 'legacy'\) <> 'boleto_entry_balance_v2'/);
  });
  it('remoções de manutenção arquivam o histórico antes', () => {
    for (const file of ['src/lib/asaas-service.ts', 'src/lib/contrato-correcao.ts', 'app/api/admin/boletos/[id]/route.ts']) {
      expect(readFileSync(path.join(root, file), 'utf8')).toMatch(/archiveFinancialRecords|financial_record_archive/);
    }
  });
});

describe('feature flag decide o modelo só na criação', () => {
  // Cenário: V2 ligada na segunda, contrato criado; V2 desligada na terça; entrada paga na quarta.
  // O saldo precisa sair pelo modelo V2. Logo, nenhum fluxo posterior à criação pode consultar a flag.
  const postCreationFlows = [
    'src/lib/billing-v2/entry-balance.ts',
    'src/lib/billing-v2/webhook-v2.ts',
    'src/lib/billing-v2/reconcile.ts',
    'src/lib/billing-v2/card-modality.ts',
    'src/lib/webhook-processor.ts',
    'src/lib/asaas-sync.ts',
    'src/lib/insurance-ops.ts',
    'src/lib/lifecycle-service.ts',
    'src/lib/pendencias-cancelamentos-service.ts',
  ];
  it.each(postCreationFlows)('%s não consulta billing_v2_enabled', (file) => {
    const src = readFileSync(path.join(root, file), 'utf8');
    expect(src).not.toMatch(/isBillingV2Enabled|billing_v2_enabled|BILLING_V2_ENABLED/);
  });
  it('a flag é lida apenas na geração de cobrança (criação da contratação)', () => {
    const svc = readFileSync(path.join(root, 'src/lib/asaas-service.ts'), 'utf8');
    expect(svc.match(/isBillingV2Enabled\(\)/g)?.length).toBe(1);
  });
  it('a migração não reclassifica ordens já existentes além do DEFAULT legacy', () => {
    expect(sqlOnly).not.toMatch(/UPDATE\s+payment_orders/i);
  });
});

