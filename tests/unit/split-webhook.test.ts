import { describe, it, expect, vi, beforeEach } from 'vitest';

const logRows = vi.hoisted(() => [] as any[][]);
const queries = vi.hoisted(() => [] as string[]);
const cotacaoState = vi.hoisted(() => ({ status: 'vigente' as string | null }));
const { mockSql } = vi.hoisted(() => {
  const fn: any = vi.fn(async (strings: TemplateStringsArray, ...v: any[]) => {
    const q = strings.join('?').replace(/\s+/g, ' ').trim();
    queries.push(q);
    if (q.startsWith('INSERT INTO asaas_split_log')) logRows.push(v);
    if (q.includes('FROM cotacoes') && q.includes('status')) return cotacaoState.status ? [{ status: cotacaoState.status }] : [];
    if (q.includes('FROM webhook_events') && q.includes('processed = true')) return [];
    if (q.startsWith('INSERT INTO webhook_events')) return [{ id: 'we-1' }];
    return [];
  });
  fn.begin = vi.fn(async (cb: any) => cb(fn));
  return { mockSql: fn };
});
vi.mock('@/lib/pg', () => ({ sql: mockSql }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock('@/lib/schema', () => ({ ensureSchema: async () => {} }));
vi.mock('@/lib/system-settings', () => ({ getAsaasConfig: async () => ({ webhookSecret: 'segredo' }), getSystemSetting: async (_k: string, f?: string) => f ?? '' }));
vi.mock('@/lib/webhook-auth', () => ({ verifyWebhookToken: () => true }));
vi.mock('@/lib/webhook-replay-guard', () => ({
  buildHeldMessage: () => '', getWebhookReplayCutoff: async () => null, isBeforeReplayCutoff: () => false, parseAsaasEventDate: () => null,
}));
vi.mock('@/lib/insurance-ops', () => ({ ensureSaleForPaidQuote: vi.fn(), handleAsaasPaymentRefund: vi.fn() }));
vi.mock('@/lib/worksystem-sync', () => ({ notifyWorkSystemEvent: vi.fn() }));
vi.mock('@/lib/triggers/dispatcher', () => ({ dispatchDomainEvent: vi.fn() }));
vi.mock('@/lib/billing-v2/webhook-v2', () => ({ handleV2PaidEventGuard: vi.fn(), handleV2SideEvents: vi.fn(), issueBalanceAfterEntryPaid: vi.fn() }));

import { handleSplitEvent } from '@/lib/split/webhook';
import { POST } from '../../app/api/webhook/asaas/route';
import { NextRequest } from 'next/server';

const payment = { id: 'pay_1', externalReference: 'q1', status: 'RECEIVED' };

beforeEach(() => {
  cotacaoState.status = 'vigente';
  logRows.length = 0;
  queries.length = 0;
});

// ordem gravada: cotacaoId, asaasPaymentId, billingRole, status, reason, split(json), error
describe('handleSplitEvent', () => {
  it('PAYMENT_SPLIT_DONE grava aplicado com o splitId no motivo', async () => {
    const handled = await handleSplitEvent('PAYMENT_SPLIT_DONE', payment, { splitId: 'spl_9' });
    expect(handled).toBe(true);
    expect(logRows).toHaveLength(1);
    expect(logRows[0].slice(0, 4)).toEqual(['q1', 'pay_1', 'webhook', 'aplicado']);
    expect(String(logRows[0][4])).toContain('PAYMENT_SPLIT_DONE');
    expect(String(logRows[0][4])).toContain('spl_9');
  });

  it('PAYMENT_SPLIT_DONE de cotação cancelada vai para revisão (dinheiro repartido sem venda)', async () => {
    cotacaoState.status = 'cancelada';
    await handleSplitEvent('PAYMENT_SPLIT_DONE', payment, { splitId: 'spl_9' });
    expect(logRows[0][3]).toBe('pendente_revisao');
    expect(String(logRows[0][4])).toContain('após cancelamento');
  });

  it('PAYMENT_SPLIT_DIVERGENCE_BLOCK grava pendente_revisao', async () => {
    expect(await handleSplitEvent('PAYMENT_SPLIT_DIVERGENCE_BLOCK', payment)).toBe(true);
    expect(logRows[0][3]).toBe('pendente_revisao');
  });

  it('qualquer PAYMENT_SPLIT_* desconhecido (ex.: CANCELLED) vai para revisão', async () => {
    expect(await handleSplitEvent('PAYMENT_SPLIT_CANCELLED', payment)).toBe(true);
    expect(logRows[0][3]).toBe('pendente_revisao');
    expect(String(logRows[0][4])).toContain('PAYMENT_SPLIT_CANCELLED');
  });

  it('PAYMENT_RECEIVED não é de split: false e nada gravado', async () => {
    expect(await handleSplitEvent('PAYMENT_RECEIVED', payment)).toBe(false);
    expect(logRows).toHaveLength(0);
  });
});

describe('rota do webhook Asaas', () => {
  const req = (event: string) =>
    new NextRequest('http://localhost/api/webhook/asaas', {
      method: 'POST',
      headers: { 'asaas-access-token': 'segredo', 'content-type': 'application/json' },
      body: JSON.stringify({ id: `evt_${event}`, event, payment }),
    });

  it('evento de split: responde 200, registra no log e marca o evento como processado, sem tocar em faturas', async () => {
    const res = await POST(req('PAYMENT_SPLIT_DIVERGENCE_BLOCK'));
    expect(res.status).toBe(200);
    expect(logRows).toHaveLength(1);
    expect(queries.some((q) => q.startsWith('UPDATE webhook_events') && q.includes('processed = true'))).toBe(true);
    expect(queries.some((q) => /UPDATE payment_installments|UPDATE payment_orders|UPDATE cotacoes|UPDATE sales/i.test(q))).toBe(false);
    expect(queries.some((q) => /FROM payment_installments/i.test(q))).toBe(false);
  });

  it('lê splitId e motivo de payload.additionalInfo (formato real do webhook)', async () => {
    const r = new NextRequest('http://localhost/api/webhook/asaas', {
      method: 'POST',
      headers: { 'asaas-access-token': 'segredo', 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'evt_x', event: 'PAYMENT_SPLIT_DIVERGENCE_BLOCK', payment, additionalInfo: { splitId: 'spl_7', reason: 'valor divergente' } }),
    });
    await POST(r);
    // ordem: cotacaoId, asaasPaymentId, billingRole, status, reason, split, error
    expect(logRows[0][4]).toContain('spl_7');
    expect(logRows[0][6]).toBe('valor divergente');
  });

  it('sem externalReference grava cotacao_id nulo, não texto vazio', async () => {
    await handleSplitEvent('PAYMENT_SPLIT_CANCELLED', { id: 'pay_9' });
    expect(logRows[0][0]).toBeNull();
  });
});
