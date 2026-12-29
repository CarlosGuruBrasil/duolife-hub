import { describe, it, expect, vi, beforeEach } from 'vitest';

// M3 (revisão final): na recriação forçada a cobrança é precificada ANTES de cancelar a existente. Erro de preço
// (tabela indisponível 503 / regra 422) devolve ok: false e a cobrança atual fica intacta no Asaas e no banco.

const { mockSql, queries } = vi.hoisted(() => {
  const queries: string[] = [];
  const fn: any = vi.fn();
  fn.unsafe = vi.fn().mockResolvedValue([]);
  fn.begin = vi.fn(async (cb: (tx: any) => Promise<any>) => cb(fn));
  return { mockSql: fn, queries };
});

vi.mock('@/lib/pg', () => ({ sql: mockSql }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock('@/lib/side-effects-guard', () => ({ getSideEffectsSuppression: vi.fn(() => null) }));
vi.mock('@/lib/system-settings', () => ({
  getAsaasConfig: vi.fn().mockResolvedValue({ apiKey: 'k', baseUrl: 'https://asaas.invalid' }),
  getSystemSetting: vi.fn(async (_k: string, fallback?: string) => fallback ?? ''),
}));
vi.mock('@/lib/triggers/dispatcher', () => ({ dispatchDomainEvent: vi.fn() }));
vi.mock('@/lib/asaas-charges', () => ({
  deleteAsaasPayment: vi.fn().mockResolvedValue(undefined),
  deleteAsaasInstallment: vi.fn().mockResolvedValue(undefined),
  updateAsaasPayment: vi.fn(),
}));
vi.mock('@/lib/billing-v2/support', () => ({ isBillingV2Enabled: vi.fn().mockResolvedValue(false), archiveFinancialRecords: vi.fn() }));
vi.mock('@/lib/billing-v2/entry-balance', () => ({ createBoletoEntryForQuote: vi.fn() }));
vi.mock('@/lib/pricing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/pricing')>();
  return { ...actual, calcularPrecoServidor: vi.fn() };
});

import { generateAsaasPaymentForQuote } from '@/lib/asaas-service';
import { calcularPrecoServidor, PrecoTabelaIndisponivelError } from '@/lib/pricing';
import { PrecoRegraError } from '@/lib/price-discount-rules';
import { deleteAsaasInstallment, deleteAsaasPayment } from '@/lib/asaas-charges';

const COTACAO = {
  id: 'q1', status: 'pagamento_gerado', product_id: 'prod-rc-001', client_cpf_cnpj: '12345678901', client_name: 'Dra. Teste',
  premio_final: 771.24,
  client_data: {
    tipo: '300k', parcela: 6, priceTableId: 'pt-v1', priceTableVersion: 1, precoDescontoPercentual: 40,
    descontoOrigem: 'vendedor', cupomCodigo: null, semJuros: false, semJurosParcelas: [], origemVenda: 'duolife',
    checkoutId: 'pay_1', linkBoleto: 'https://boleto', clienteId: 'cus_1',
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  queries.length = 0;
  mockSql.mockReset();
  mockSql.mockImplementation((strings: unknown) => {
    if (!Array.isArray(strings)) return [];
    const q = (strings as string[]).join('?');
    queries.push(q);
    if (q.includes('FROM cotacoes')) return Promise.resolve([COTACAO]);
    if (q.includes('FROM sales')) return Promise.resolve([]);
    if (q.includes('FROM payment_orders')) {
      return Promise.resolve([{ id: 'po-1', status: 'PENDING', external_payment_id: 'pay_1', external_installment_id: 'ins_1', billing_model: 'legacy' }]);
    }
    return Promise.resolve([]);
  });
});

describe('generateAsaasPaymentForQuote — recriação forçada precifica antes de cancelar', () => {
  it('tabela indisponível (503): ok false e a cobrança atual não é cancelada nem apagada', async () => {
    vi.mocked(calcularPrecoServidor).mockRejectedValue(new PrecoTabelaIndisponivelError());
    const r = await generateAsaasPaymentForQuote('q1', { isManualAdmin: true, forceRecreate: true, customValues: { qtdParcelas: 4 } });
    expect(r).toEqual({ ok: false, error: 'A tabela de preços desta cotação está indisponível. Tente novamente.' });
    expect(deleteAsaasInstallment).not.toHaveBeenCalled();
    expect(deleteAsaasPayment).not.toHaveBeenCalled();
    expect(queries.some((q) => q.includes('DELETE FROM payment_orders'))).toBe(false);
  });

  it('regra de parcelamento (5x → 422): ok false e nada é cancelado', async () => {
    vi.mocked(calcularPrecoServidor).mockRejectedValue(
      new PrecoRegraError('parcelamento_nao_permitido', 'Parcelamento em 5x não está disponível para este plano.')
    );
    const r = await generateAsaasPaymentForQuote('q1', { isManualAdmin: true, forceRecreate: true, customValues: { qtdParcelas: 5 } });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('Parcelamento em 5x não está disponível para este plano.');
    expect(deleteAsaasInstallment).not.toHaveBeenCalled();
    expect(queries.some((q) => q.includes('DELETE FROM payment_orders'))).toBe(false);
  });

  it('preço válido: aí sim cancela a cobrança anterior (cálculo antes do cancelamento)', async () => {
    const ordem: string[] = [];
    vi.mocked(calcularPrecoServidor).mockImplementation(async () => {
      ordem.push('preco');
      return { valorOriginal: 1200, descontoPercentual: 40, valorDesconto: 480, valorTotal: 720, valorParcela: 180, qtdParcelas: 4, fonte: 'tabela' };
    });
    vi.mocked(deleteAsaasInstallment).mockImplementation(async () => { ordem.push('cancela'); return undefined as any; });
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('{}', { status: 500 })) as any;
    await generateAsaasPaymentForQuote('q1', { isManualAdmin: true, forceRecreate: true, customValues: { qtdParcelas: 4 } });
    expect(ordem.slice(0, 2)).toEqual(['preco', 'cancela']);
    expect(calcularPrecoServidor).toHaveBeenCalledTimes(1);
  });
});
