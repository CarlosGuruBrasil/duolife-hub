import { describe, it, expect, vi, beforeEach } from 'vitest';

// Comissão de venda com split: nasce 'via_split' e NÃO é estornada no cancelamento por inadimplência.

const log = vi.hoisted(() => ({ q: [] as { q: string; v: any[] }[] }));
const viaSplit = vi.hoisted(() => ({ value: false }));
const { mockSql } = vi.hoisted(() => {
  const answer = (strings: TemplateStringsArray, ...v: any[]) => {
    const q = strings.join('?').replace(/\s+/g, ' ').trim();
    log.q.push({ q, v });
    if (q.includes('FROM cotacoes') && q.includes('FOR UPDATE')) return [{ id: 'q1', client_data: { parcela: 4 }, corretora_id: 'c1', created_at: new Date('2026-01-10') }];
    if (q.startsWith('SELECT id FROM sales')) return [];
    if (q.includes('FROM partner_commission_rates')) return [{ rate: 10, policy_prefix: 'DL-RC-ADV' }];
    if (q.includes('FROM payment_orders')) return [{ installment_count: 4 }];
    if (q.includes('SELECT corretora_id FROM partners')) return [{ corretora_id: 'c1' }];
    if (q.startsWith('INSERT INTO sales')) return [{ id: 'sale-1' }];
    if (q.includes('c.metadata AS cotacao_metadata')) return [{ cotacao_metadata: {}, sale_metadata: {} }];
    if (q.includes('SELECT id, external_payment_id, installment_number, status')) return [{ id: 'i2', external_payment_id: 'pay_2', installment_number: 2, status: 'overdue' }];
    if (q.includes('AS paid_count')) return [{ paid_count: 1, has_active_sale: true, has_risk_analysis: false, billing_model: 'v2', order_id: 'po1' }];
    return [];
  };
  const fn: any = vi.fn(async (...a: any[]) => answer(a[0], ...a.slice(1)));
  fn.begin = vi.fn(async (cb: any) => cb(fn));
  return { mockSql: fn };
});
vi.mock('@/lib/pg', () => ({ sql: mockSql }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock('@/lib/split/guards', () => ({ isCommissionViaSplit: async () => viaSplit.value }));
vi.mock('@/lib/asaas-charges', () => ({ getAsaasPayment: vi.fn().mockResolvedValue({ ok: true, charge: { status: 'OVERDUE' } }) }));
vi.mock('@/lib/billing-v2/support', () => ({ recordFinancialOccurrence: vi.fn() }));
vi.mock('@/lib/client-draft-storage', () => ({ generateClientSessionToken: vi.fn() }));

import { ensureSaleForPaidQuote, cancelSaleAndQuoteForDelinquency } from '@/lib/insurance-ops';

beforeEach(() => {
  log.q.length = 0;
  viaSplit.value = false;
});

const run = () =>
  ensureSaleForPaidQuote({ cotacaoId: 'q1', clientId: 'cl1', partnerId: 'pa1', productId: 'prod', importanciaSegurada: 300000, premioFinal: 720 });
const commissionInsert = () => log.q.find((x) => x.q.startsWith('INSERT INTO commissions'));

describe('comissão na emissão da venda', () => {
  it('venda com split aplicado para a corretora/parceiro ⇒ split_status via_split', async () => {
    viaSplit.value = true;
    await run();
    expect(commissionInsert()?.v).toContain('via_split');
  });
  it('venda sem split ⇒ split_status nenhum (fluxo de hoje)', async () => {
    await run();
    expect(commissionInsert()?.v).toContain('nenhum');
    expect(commissionInsert()?.v).not.toContain('via_split');
  });
});

describe('cancelamento por inadimplência (BR-031) e comissões via split', () => {
  it('o estorno de comissão ignora linhas via_split; comissões sem split seguem estornadas como hoje', async () => {
    const r = await cancelSaleAndQuoteForDelinquency({ cotacaoId: 'q1', reason: 'Decurso de prazo' });
    expect(r).toMatchObject({ success: true, canceled: true });
    const estorno = log.q.find((x) => x.q.startsWith('UPDATE commissions'));
    expect(estorno).toBeDefined();
    expect(estorno!.q).toContain("SET status = 'estornada'");
    expect(estorno!.q).toContain("AND status != 'estornada'");
    expect(estorno!.q).toContain("split_status <> 'via_split'");
  });
});
