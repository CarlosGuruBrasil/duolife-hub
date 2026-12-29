import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import type { LoadedPriceTable } from '@/lib/price-table-runtime';

// R14: a preferência de pagamento (depois de assinar) não pode gravar uma quantidade de parcelas que a tabela
// congelada da cotação não aceita, e o valor cobrado depois segue a lista de parcelas sem juros do snapshot.

const { mockSql, updates } = vi.hoisted(() => {
  const updates: string[] = [];
  const fn: any = vi.fn();
  fn.unsafe = vi.fn().mockResolvedValue([]);
  return { mockSql: fn, updates };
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
  return { ...actual, verifyAuth: vi.fn() };
});
vi.mock('@/lib/access', () => ({ getAccessibleQuoteById: vi.fn() }));
vi.mock('@/lib/asaas-service', async () => {
  const billing = await import('@/lib/billing-description');
  return {
    generateAsaasPaymentForQuote: vi.fn().mockResolvedValue({ ok: true, checkoutId: 'pay_1', linkBoleto: 'https://x' }),
    resolveOfferedBillingType: billing.resolveOfferedBillingType,
  };
});

import { verifyAuth } from '@/lib/auth';
import { getAccessibleQuoteById } from '@/lib/access';
import { generateAsaasPaymentForQuote } from '@/lib/asaas-service';
import * as runtime from '@/lib/price-table-runtime';
import { calcularPrecoServidor, snapshotFromClientData } from '@/lib/pricing';
import { POST } from '../../app/api/portal/cotacoes/[id]/salvar-preferencia-pagamento/route';

function tabela(): LoadedPriceTable {
  return {
    id: 'pt-v1',
    version: 1,
    productId: 'prod-rc-001',
    iofRate: 0.0738,
    interestMonth: 0.02,
    interestFromInstallments: 5,
    maxInstallments: 6,
    allowedInstallments: [1, 2, 3, 4, 6],
    plans: [
      { planCode: '100k', displayName: 'Plano 100 Mil', coverage: 100000, listPrice: 680, maxInstallments: 1, franchise: 1000 },
      { planCode: '300k', displayName: 'Plano 300 Mil', coverage: 300000, listPrice: 1200, maxInstallments: null, franchise: 3000 },
    ],
    tiers: [0, 10, 20, 30, 40].map((discountPct) => ({ discountPct, rates: [] })),
    parties: [{ code: 'seguradora', method: 'residual' }],
  };
}

// Cotação 300k, 40% do vendedor, 1x, feita com a promoção 6x sem juros ativa, já assinada.
function cotacao(cd: Record<string, unknown> = {}) {
  return {
    id: 'q1',
    status: 'assinado',
    product_id: 'prod-rc-001',
    client_data: {
      tipo: '300k', tipoDePlano: '300k', parcela: 1, valor: 720, descontoManualPercent: 40,
      priceTableId: 'pt-v1', priceTableVersion: 1, precoDescontoPercentual: 40, descontoOrigem: 'vendedor',
      cupomCodigo: null, semJuros: false, semJurosParcelas: [6], origemVenda: 'duolife',
      statusAssinatura: 'todas_assinadas',
      ...cd,
    },
  };
}

function req(body: Record<string, unknown>) {
  return new NextRequest('http://localhost:3000/api/portal/cotacoes/q1/salvar-preferencia-pagamento', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

const params = { params: Promise.resolve({ id: 'q1' }) };

beforeEach(() => {
  vi.clearAllMocks();
  updates.length = 0;
  mockSql.mockReset();
  mockSql.mockImplementation((strings: unknown, ...values: unknown[]) => {
    if (!Array.isArray(strings)) return [];
    const q = (strings as string[]).join('?');
    if (q.includes('UPDATE cotacoes')) updates.push(String(values[0]));
    return Promise.resolve([]);
  });
  vi.mocked(verifyAuth).mockResolvedValue({ userId: 'u1', role: 'partner_admin', partnerId: 'p1', permissions: {} } as any);
  vi.mocked(runtime.loadPriceTableById).mockResolvedValue(tabela());
  vi.mocked(runtime.getActivePromotion).mockResolvedValue(null);
});

describe('POST salvar-preferencia-pagamento — cotação com snapshot', () => {
  it('cotada 1x na promoção, cliente escolhe 6x: grava 6 e a emissão sai 6x de 120,00 (total 720,00)', async () => {
    vi.mocked(getAccessibleQuoteById).mockResolvedValue(cotacao() as any);
    const res = await POST(req({ billingType: 'BOLETO', parcelas: 6 }), params);
    expect(res.status).toBe(200);
    expect(JSON.parse(updates[0])).toMatchObject({ parcela: 6, parcelasPreferidas: 6 });
    expect(vi.mocked(generateAsaasPaymentForQuote).mock.calls[0][1]).toMatchObject({ customValues: { qtdParcelas: 6 } });

    // o que a emissão cobra com esse client_data (mesmo caminho do Asaas: snapshot gravado, promoção hoje inativa)
    const preco = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 6, snapshot: snapshotFromClientData(JSON.parse(updates[0])) });
    expect(preco).toMatchObject({ valorParcela: 120, valorTotal: 720, qtdParcelas: 6 });
  });

  it('cotada sem promoção, cliente escolhe 6x: a emissão sai 6x de 128,54 (total 771,24)', async () => {
    vi.mocked(getAccessibleQuoteById).mockResolvedValue(cotacao({ semJurosParcelas: [] }) as any);
    const res = await POST(req({ billingType: 'BOLETO', parcelas: 6 }), params);
    expect(res.status).toBe(200);
    const preco = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 6, snapshot: snapshotFromClientData(JSON.parse(updates[0])) });
    expect(preco).toMatchObject({ valorParcela: 128.54, valorTotal: 771.24 });
  });

  it('5 parcelas → 422 parcelamento_nao_permitido; nada é gravado nem cobrado', async () => {
    vi.mocked(getAccessibleQuoteById).mockResolvedValue(cotacao() as any);
    const res = await POST(req({ billingType: 'BOLETO', parcelas: 5 }), params);
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'Parcelamento em 5x não está disponível para este plano.', code: 'parcelamento_nao_permitido' });
    expect(updates).toHaveLength(0);
    expect(generateAsaasPaymentForQuote).not.toHaveBeenCalled();
  });

  it('100k em 2 parcelas → 422; nada é gravado', async () => {
    vi.mocked(getAccessibleQuoteById).mockResolvedValue(
      cotacao({ tipo: '100k', tipoDePlano: '100k', valor: 408, semJurosParcelas: [] }) as any
    );
    const res = await POST(req({ billingType: 'BOLETO', parcelas: 2 }), params);
    expect(res.status).toBe(422);
    expect((await res.json()).code).toBe('parcelamento_nao_permitido');
    expect(updates).toHaveLength(0);
  });

  it('R19: plano fora da tabela gravada (cálculo null) → 422; nada é gravado', async () => {
    vi.mocked(getAccessibleQuoteById).mockResolvedValue(cotacao({ tipo: '200k', tipoDePlano: '200k' }) as any);
    const res = await POST(req({ billingType: 'BOLETO', parcelas: 6 }), params);
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'Plano indisponível na tabela de preços.' });
    expect(updates).toHaveLength(0);
    expect(generateAsaasPaymentForQuote).not.toHaveBeenCalled();
  });

  it('tabela gravada indisponível → 503; nada é gravado', async () => {
    vi.mocked(runtime.loadPriceTableById).mockResolvedValue(null);
    vi.mocked(getAccessibleQuoteById).mockResolvedValue(cotacao() as any);
    const res = await POST(req({ billingType: 'BOLETO', parcelas: 6 }), params);
    expect(res.status).toBe(503);
    expect(updates).toHaveLength(0);
  });
});

describe('POST salvar-preferencia-pagamento — cotação sem snapshot (comportamento anterior)', () => {
  it('grava a quantidade pedida sem consultar a tabela', async () => {
    vi.mocked(getAccessibleQuoteById).mockResolvedValue({
      id: 'q1', status: 'contrato_gerado', product_id: 'prod-rc-001', client_data: { tipo: '300k', parcela: 1 },
    } as any);
    const res = await POST(req({ billingType: 'BOLETO', parcelas: 5 }), params);
    expect(res.status).toBe(200);
    expect(JSON.parse(updates[0])).toMatchObject({ parcela: 5 });
    expect(runtime.loadPriceTableById).not.toHaveBeenCalled();
  });
});
