import { describe, it, expect, vi, beforeEach } from 'vitest';

// Integração do split nos dois pontos de criação de cobrança (asaas-service e rc-service).
// Desligado: o que vai ao Asaas é exatamente o que ia antes. Ligado: o payload leva `split`.

const { mockSql } = vi.hoisted(() => {
  const fn: any = vi.fn();
  fn.unsafe = vi.fn().mockResolvedValue([]);
  fn.begin = vi.fn(async (cb: (tx: any) => Promise<any>) => cb(fn));
  return { mockSql: fn };
});
const buildFn = vi.hoisted(() => vi.fn());
const createWithSplitPayloads = vi.hoisted(() => [] as any[]);
const rcCreatePayment = vi.hoisted(() => vi.fn());
const rcSplitCreate = vi.hoisted(() => vi.fn());
const gateFn = vi.hoisted(() => vi.fn());

vi.mock('@/lib/pg', () => ({ sql: mockSql }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock('@/lib/side-effects-guard', () => ({ getSideEffectsSuppression: vi.fn(() => null) }));
vi.mock('@/lib/system-settings', () => ({
  getAsaasConfig: vi.fn().mockResolvedValue({ apiKey: 'k', baseUrl: 'https://asaas.invalid', isSandbox: true }),
  getSystemSetting: vi.fn(async (_k: string, fallback?: string) => fallback ?? ''),
  getZapSignConfig: vi.fn(),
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
vi.mock('@/lib/split/gate', () => ({ assertVendaApta: (...a: any[]) => gateFn(...a) }));
vi.mock('@/lib/split/builder', () => ({ buildSplitForCharge: (...a: any[]) => buildFn(...a) }));
vi.mock('@/lib/billing-v2/asaas-client', () => ({
  createAsaasPayment: vi.fn(async (payload: any) => {
    createWithSplitPayloads.push(payload);
    rcSplitCreate(payload);
    return { kind: 'created', status: 200, body: { id: 'pay_new', installment: null, bankSlipUrl: 'https://b', status: 'PENDING' } };
  }),
}));
vi.mock('@/lib/split/wallets', () => ({ markWalletsConfirmed: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/asaas-client', () => {
  class AsaasApiError extends Error {
    constructor(message: string, public status: number, public body: string) { super(message); }
  }
  return {
    AsaasApiError,
    createCustomer: vi.fn().mockResolvedValue({ id: 'cus_1' }),
    createPayment: (...a: any[]) => rcCreatePayment(...a),
    listInstallmentPayments: vi.fn().mockResolvedValue([]),
  };
});
vi.mock('@/lib/worksystem-sync', () => ({ NET4LIFE_CORRETORA_ID: 'c', NET4LIFE_PARTNER_IDS: [], notifyWorkSystemEvent: vi.fn() }));
vi.mock('@/lib/zapsign-client', () => ({ ZapSignApiError: class extends Error {}, detailDocument: vi.fn(), extractZapSignSignedFile: vi.fn(), normalizeZapSignStatus: vi.fn() }));

import { generateAsaasPaymentForQuote } from '@/lib/asaas-service';
import { generateRcPayment } from '@/lib/rc-service';
import { calcularPrecoServidor } from '@/lib/pricing';

const SPLIT = [{ walletId: 'W-KEV', fixedValue: 124.17 }, { walletId: 'W-COR', fixedValue: 92.19 }];
const SNAPSHOT = {
  priceTableId: 'pt-v1', priceTableVersion: 1, precoDescontoPercentual: 0,
  descontoOrigem: 'nenhum', cupomCodigo: null, semJuros: false, semJurosParcelas: [], origemVenda: 'duolife',
};
const COTACAO = {
  id: 'q1', status: 'pagamento_gerado', product_id: 'prod-rc-001', corretora_id: 'c1', partner_id: 'pa1',
  client_cpf_cnpj: '12345678901', client_name: 'Dra. Teste', premio_final: 720,
  client_data: { tipo: '300k', parcela: 4, ...SNAPSHOT, checkoutId: 'pay_1', linkBoleto: 'https://boleto', clienteId: 'cus_1' },
};
let fetchBodies: any[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  createWithSplitPayloads.length = 0;
  fetchBodies = [];
  buildFn.mockReset().mockResolvedValue({ apply: false, reason: 'desligado' });
  gateFn.mockReset().mockResolvedValue({ ok: true });
  mockSql.mockReset();
  mockSql.mockImplementation((strings: unknown) => {
    if (!Array.isArray(strings)) return [];
    const q = (strings as string[]).join('?');
    if (q.includes('FROM cotacoes')) return Promise.resolve([COTACAO]);
    if (q.includes('FROM sales')) return Promise.resolve([]);
    if (q.includes('FROM payment_orders')) {
      return Promise.resolve([{ id: 'po-1', status: 'PENDING', external_payment_id: 'pay_1', external_installment_id: 'ins_1', billing_model: 'legacy' }]);
    }
    return Promise.resolve([]);
  });
  vi.mocked(calcularPrecoServidor).mockResolvedValue({
    valorOriginal: 720, descontoPercentual: 0, valorDesconto: 0, valorTotal: 720, valorParcela: 180, qtdParcelas: 4, fonte: 'tabela',
  } as any);
  globalThis.fetch = vi.fn(async (url: any, init: any) => {
    if (String(url).endsWith('/payments') && init?.method === 'POST') fetchBodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ id: 'pay_new', installment: null, bankSlipUrl: 'https://b', status: 'PENDING' }), { status: 200 });
  }) as any;
});

const gerar = () =>
  generateAsaasPaymentForQuote('q1', { isManualAdmin: true, forceRecreate: true, customValues: { qtdParcelas: 4 } }).catch(() => undefined);

describe('asaas-service: split na criação da cobrança', () => {
  it('(a) chave geral desligada: o fetch original sai sem split e createAsaasPayment nem é usado', async () => {
    await gerar();
    expect(fetchBodies).toHaveLength(1);
    expect(fetchBodies[0]).not.toHaveProperty('split');
    expect(fetchBodies[0]).toMatchObject({ customer: 'cus_1', installmentCount: 4, installmentValue: 180, value: 180 });
    expect(createWithSplitPayloads).toHaveLength(0);
  });

  it('(b)(c) ligado em recriação forçada: o split é calculado pela parcela e vai no payload', async () => {
    buildFn.mockResolvedValue({ apply: true, split: SPLIT, remainder: 163.64 });
    await gerar();
    expect(buildFn).toHaveBeenCalledWith(
      expect.objectContaining({ installments: 4, chargeAmount: 180, planCode: '300k', billingType: expect.any(String), manualValue: false })
    );
    expect(createWithSplitPayloads).toHaveLength(1);
    expect(createWithSplitPayloads[0].split).toEqual(SPLIT);
    expect(fetchBodies).toHaveLength(0);
  });

  it('valor manual do admin é repassado ao orquestrador como manualValue', async () => {
    await generateAsaasPaymentForQuote('q1', { isManualAdmin: true, forceRecreate: true, customValues: { valorTotal: 500, qtdParcelas: 1 } }).catch(() => undefined);
    expect(buildFn).toHaveBeenCalledWith(expect.objectContaining({ manualValue: true }));
  });

  it('motivo relevante sem split (ex.: sem_carteira) usa o caminho com registro, sem split no payload', async () => {
    buildFn.mockResolvedValue({ apply: false, reason: 'sem_carteira' });
    await gerar();
    expect(createWithSplitPayloads).toHaveLength(1);
    expect(createWithSplitPayloads[0]).not.toHaveProperty('split');
  });
});

describe('rc-service: split na criação da cobrança do fluxo RC/WhatsApp', () => {
  const rcCotacao = {
    id: 'rc1', status: 'contrato_assinado', product_id: 'prod-rc-001', corretora_id: 'c1', partner_id: 'pa1',
    client_cpf_cnpj: '12345678901', client_name: 'Dra. RC', premio_calculado: 720,
    client_data: { tipoDePlano: '300k', parcela: 4, valorParcela: 180, ...SNAPSHOT },
  };

  it('(d) desligado: createPayment recebe o chargePayload original, sem split', async () => {
    rcCreatePayment.mockResolvedValue({ id: 'pay_rc', installment: null, status: 'PENDING', invoiceUrl: 'u' });
    await generateRcPayment(rcCotacao).catch(() => undefined);
    expect(rcCreatePayment).toHaveBeenCalledTimes(1);
    const sent = rcCreatePayment.mock.calls[0][0];
    expect(sent).not.toHaveProperty('split');
    expect(sent).toMatchObject({ customer: 'cus_1', billingType: 'BOLETO', installmentCount: 4, installmentValue: 180 });
    expect(createWithSplitPayloads).toHaveLength(0);
  });

  it('(d) ligado com snapshot: o payload enviado leva split', async () => {
    buildFn.mockResolvedValue({ apply: true, split: SPLIT, remainder: 163.64 });
    await generateRcPayment(rcCotacao).catch(() => undefined);
    expect(rcCreatePayment).not.toHaveBeenCalled();
    expect(createWithSplitPayloads).toHaveLength(1);
    expect(createWithSplitPayloads[0].split).toEqual(SPLIT);
    expect(createWithSplitPayloads[0]).toMatchObject({ installmentCount: 4, installmentValue: 180 });
  });
});

describe('asaas-service: porta de venda sem carteira', () => {
  it('venda não apta ⇒ devolve o erro e não chama o Asaas', async () => {
    gateFn.mockResolvedValue({ ok: false, error: 'Esta corretora ainda não tem a carteira Asaas cadastrada e não pode comercializar.' });
    const r = await generateAsaasPaymentForQuote('q1', { isManualAdmin: true, forceRecreate: true, customValues: { qtdParcelas: 4 } });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('carteira Asaas') });
    expect(gateFn).toHaveBeenCalledWith({ productId: 'prod-rc-001', corretoraId: 'c1', partnerId: 'pa1' });
    expect(fetchBodies).toHaveLength(0);
    expect(createWithSplitPayloads).toHaveLength(0);
  });
  it('venda apta ⇒ segue o fluxo normal', async () => {
    await gerar();
    expect(fetchBodies).toHaveLength(1);
  });
});

describe('rc-service: porta de venda sem carteira', () => {
  it('venda não apta ⇒ 409 com a mensagem e nenhuma chamada ao Asaas', async () => {
    gateFn.mockResolvedValue({ ok: false, error: 'Este parceiro ainda não tem a carteira Asaas cadastrada e não pode comercializar.' });
    const r: any = await generateRcPayment({ ...COTACAO, status: 'pendente', client_phone: null, client_email: null });
    expect(r).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('carteira Asaas') });
    expect(rcCreatePayment).not.toHaveBeenCalled();
    expect(createWithSplitPayloads).toHaveLength(0);
  });
});
