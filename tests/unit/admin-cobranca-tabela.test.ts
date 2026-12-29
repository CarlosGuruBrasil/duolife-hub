import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import type { LoadedPriceTable } from '@/lib/price-table-runtime';

// F3 (revisão final): na substituição forçada da cobrança pelo admin, cotação com snapshot sem valorTotal explícito
// é reprecificada pela tabela congelada (não reaproveita o total da cobrança anterior dividido pelas novas parcelas).

const { mockSql, quote } = vi.hoisted(() => {
  const fn: any = vi.fn();
  fn.unsafe = vi.fn().mockResolvedValue([]);
  const quote: { client_data: Record<string, unknown> } = { client_data: {} };
  return { mockSql: fn, quote };
});

vi.mock('@/lib/pg', () => ({ sql: mockSql }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock('@/lib/system-settings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/system-settings')>();
  return { ...actual, getSystemSetting: vi.fn(async (_k: string, fallback?: string) => fallback ?? '') };
});
vi.mock('@/lib/price-table-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/price-table-runtime')>();
  return { ...actual, loadPublishedPriceTable: vi.fn(), loadPriceTableById: vi.fn(), getActivePromotion: vi.fn() };
});
vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>();
  return { ...actual, verifyAdminAuth: vi.fn() };
});
vi.mock('@/lib/asaas-charges', () => ({ updateAsaasPayment: vi.fn() }));
vi.mock('@/lib/asaas-service', () => ({
  generateAsaasPaymentForQuote: vi.fn().mockResolvedValue({ ok: true, checkoutId: 'pay_2', linkBoleto: 'https://x', dueDate: '2026-12-30' }),
}));

import { verifyAdminAuth } from '@/lib/auth';
import { generateAsaasPaymentForQuote } from '@/lib/asaas-service';
import * as runtime from '@/lib/price-table-runtime';
import { calcularPrecoServidor, precoEmissaoParams } from '@/lib/pricing';
import { PATCH } from '../../app/api/admin/cotacoes/[id]/cobranca/route';

function tabela(): LoadedPriceTable {
  return {
    id: 'pt-v1', version: 1, productId: 'prod-rc-001', iofRate: 0.0738, interestMonth: 0.02, interestFromInstallments: 5,
    maxInstallments: 6, allowedInstallments: [1, 2, 3, 4, 6],
    plans: [{ planCode: '300k', displayName: 'Plano 300 Mil', coverage: 300000, listPrice: 1200, maxInstallments: null, franchise: 3000 }],
    tiers: [0, 10, 20, 30, 40].map((discountPct) => ({ discountPct, rates: [] })),
    parties: [{ code: 'seguradora', method: 'residual' }],
  };
}

const SNAP = {
  tipo: '300k', parcela: 6, priceTableId: 'pt-v1', priceTableVersion: 1, precoDescontoPercentual: 40,
  descontoOrigem: 'vendedor', cupomCodigo: null, semJuros: false, semJurosParcelas: [], origemVenda: 'duolife',
};

function order(amount: string, count: number) {
  return { id: 'po-1', cotacao_id: 'q1', external_payment_id: 'pay_1', external_installment_id: 'ins_1', billing_type: 'BOLETO',
    status: 'PENDING', amount_total: amount, installment_count: count, due_date: '2026-12-28', description: 'RC' };
}

const req = (body: Record<string, unknown>) =>
  new NextRequest('http://localhost:3000/api/admin/cotacoes/q1/cobranca', { method: 'PATCH', body: JSON.stringify(body) });
const params = { params: Promise.resolve({ id: 'q1' }) };
const custom = () => vi.mocked(generateAsaasPaymentForQuote).mock.calls[0][1]!.customValues!;

let ordem = order('771.24', 6);
beforeEach(() => {
  vi.clearAllMocks();
  mockSql.mockReset();
  mockSql.mockImplementation((strings: unknown) => {
    if (!Array.isArray(strings)) return [];
    const q = (strings as string[]).join('?');
    if (q.includes('FROM payment_orders')) return Promise.resolve([ordem]);
    if (q.includes('FROM cotacoes')) return Promise.resolve([{ id: 'q1', client_data: quote.client_data }]);
    return Promise.resolve([]);
  });
  vi.mocked(verifyAdminAuth).mockResolvedValue({ userId: 'admin', role: 'duolife_admin' } as any);
  vi.mocked(runtime.loadPriceTableById).mockResolvedValue(tabela());
  vi.mocked(runtime.getActivePromotion).mockResolvedValue(null);
});

describe('PATCH /api/admin/cotacoes/[id]/cobranca — substituição forçada', () => {
  it('snapshot, 6x (771,24) → 4x sem valorTotal: omite o total; a tabela cobra 4x de 180,00 (720,00)', async () => {
    ordem = order('771.24', 6);
    quote.client_data = SNAP;
    const res = await PATCH(req({ forceRecreate: true, qtdParcelas: 4 }), params);
    expect(res.status).toBe(200);
    expect(custom()).not.toHaveProperty('valorTotal');
    expect(custom()).toMatchObject({ qtdParcelas: 4 });
    const preco = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 4, ...precoEmissaoParams(SNAP) });
    expect(preco).toMatchObject({ valorTotal: 720, valorParcela: 180, qtdParcelas: 4 });
  });

  it('snapshot, 1x (720,00) → 6x sem valorTotal: omite o total; a tabela cobra 6x de 128,54 (771,24)', async () => {
    ordem = order('720.00', 1);
    quote.client_data = { ...SNAP, parcela: 1 };
    const res = await PATCH(req({ forceRecreate: true, qtdParcelas: 6 }), params);
    expect(res.status).toBe(200);
    expect(custom()).not.toHaveProperty('valorTotal');
    const preco = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 6, ...precoEmissaoParams(SNAP) });
    expect(preco).toMatchObject({ valorTotal: 771.24, valorParcela: 128.54 });
  });

  // R19: o modal sempre manda valorTotal (pré-preenchido com o total da cobrança atual). Igual ao atual (±0,01) em
  // cotação com snapshot = não explícito: reprecifica pela tabela congelada.
  it('modal: 6x → 4x com valorTotal = total atual (771,24) → reprecifica: 4x de 180,00 (720,00)', async () => {
    ordem = order('771.24', 6);
    quote.client_data = SNAP;
    const res = await PATCH(req({ forceRecreate: true, qtdParcelas: 4, valorTotal: 771.24, dueDate: '2026-12-28', billingType: 'BOLETO' }), params);
    expect(res.status).toBe(200);
    expect(custom()).not.toHaveProperty('valorTotal');
    const preco = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: custom().qtdParcelas!, ...precoEmissaoParams(SNAP) });
    expect(preco).toMatchObject({ valorTotal: 720, valorParcela: 180, qtdParcelas: 4 });
  });

  it('modal: 1x → 6x com valorTotal = 720 (diferença de 0,01) → reprecifica: 6x de 128,54 (771,24)', async () => {
    ordem = order('720.00', 1);
    quote.client_data = { ...SNAP, parcela: 1 };
    await PATCH(req({ forceRecreate: true, qtdParcelas: 6, valorTotal: 720.01 }), params);
    expect(custom()).not.toHaveProperty('valorTotal');
    const preco = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 6, ...precoEmissaoParams(quote.client_data) });
    expect(preco).toMatchObject({ valorTotal: 771.24, valorParcela: 128.54 });
  });

  it('modal: 1x → 6x em cotação feita na promoção (semJurosParcelas [6]) → 6x de 120,00 (720,00)', async () => {
    ordem = order('720.00', 1);
    quote.client_data = { ...SNAP, parcela: 1, semJurosParcelas: [6] };
    await PATCH(req({ forceRecreate: true, qtdParcelas: 6, valorTotal: 720 }), params);
    expect(custom()).not.toHaveProperty('valorTotal');
    const preco = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 6, ...precoEmissaoParams(quote.client_data) });
    expect(preco).toMatchObject({ valorTotal: 720, valorParcela: 120 });
  });

  it('valorTotal diferente do atual (mais de 0,01) continua explícito', async () => {
    ordem = order('771.24', 6);
    quote.client_data = SNAP;
    await PATCH(req({ forceRecreate: true, qtdParcelas: 4, valorTotal: 771.26 }), params);
    expect(custom()).toMatchObject({ valorTotal: 771.26, qtdParcelas: 4 });
  });

  it('cotação sem snapshot com valorTotal = atual: comportamento anterior (valor repassado)', async () => {
    ordem = order('1200.00', 1);
    quote.client_data = { tipo: '300k', parcela: 1 };
    await PATCH(req({ forceRecreate: true, qtdParcelas: 2, valorTotal: 1200 }), params);
    expect(custom()).toMatchObject({ valorTotal: 1200, qtdParcelas: 2 });
  });

  it('valorTotal explícito do admin continua valendo', async () => {
    ordem = order('771.24', 6);
    quote.client_data = SNAP;
    await PATCH(req({ forceRecreate: true, qtdParcelas: 4, valorTotal: 800 }), params);
    expect(custom()).toMatchObject({ valorTotal: 800, qtdParcelas: 4 });
  });

  it('cotação sem snapshot: comportamento anterior (total da cobrança atual)', async () => {
    ordem = order('1200.00', 1);
    quote.client_data = { tipo: '300k', parcela: 1 };
    await PATCH(req({ forceRecreate: true, qtdParcelas: 2 }), params);
    expect(custom()).toMatchObject({ valorTotal: 1200, qtdParcelas: 2 });
  });
});
