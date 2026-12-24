import { describe, it, expect, vi, beforeEach } from 'vitest';

// Reativação por cancelamento indevido: a cobrança das faturas restantes também leva split.
// Desligado: o payload é exatamente o de antes.

const { mockSql } = vi.hoisted(() => {
  const fn: any = vi.fn();
  fn.begin = vi.fn(async (cb: (tx: any) => Promise<any>) => cb(vi.fn(async () => [])));
  return { mockSql: fn };
});
const buildFn = vi.hoisted(() => vi.fn());

vi.mock('@/lib/pg', () => ({ sql: mockSql }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock('@/lib/system-settings', () => ({
  getAsaasConfig: vi.fn().mockResolvedValue({ apiKey: 'k', baseUrl: 'https://asaas.invalid/api/v3', isSandbox: true }),
  getSystemSetting: vi.fn(async (_k: string, f?: string) => f ?? ''),
}));
vi.mock('@/lib/split/builder', () => ({ buildSplitForCharge: (...a: any[]) => buildFn(...a) }));
vi.mock('@/lib/split/log', () => ({ recordSplitLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/split/wallets', () => ({ markWalletsConfirmed: vi.fn().mockResolvedValue(undefined) }));

import { reativarCobrancaFaltante } from '@/lib/cancelamentos-indevidos-service';

const SPLIT = [{ walletId: 'W-KEV', fixedValue: 50.1 }, { walletId: 'W-COR', fixedValue: 30.2 }];
const SNAPSHOT = { priceTableId: 'pt-v1', priceTableVersion: 1, semJuros: false, origemVenda: 'duolife' };

function setup(opts: { cancelled: number; clientData?: Record<string, any>; paid?: number }) {
  const clientData = { tipo: '300k', parcela: 4, clienteId: 'cus_1', ...SNAPSHOT, ...(opts.clientData ?? {}) };
  const paidAmount = opts.paid ?? 100;
  const insts = [
    { id: 'i1', installment_number: 1, amount: paidAmount, due_date: '2026-01-10', paid_at: '2026-01-10', status: 'paid', external_payment_id: 'p1' },
    ...Array.from({ length: opts.cancelled }, (_, k) => ({
      id: `c${k}`, installment_number: k + 2, amount: 100, due_date: `2026-0${k + 2}-10`, paid_at: null, status: 'cancelled', external_payment_id: `p${k + 2}`,
    })),
  ];
  mockSql.mockImplementation((strings: unknown) => {
    const q = Array.isArray(strings) ? (strings as string[]).join('?') : '';
    if (q.includes('FROM cotacoes c')) {
      return Promise.resolve([{
        id: 'q1', product_id: 'prod-1', corretora_id: 'c1', partner_id: 'pa1', client_id: 'cl1', client_name: 'Dra. Teste',
        client_cpf_cnpj: '12345678901', client_email: 't@t.com', client_phone: '11999999999', client_data: clientData,
        premio_total: 720, payment_order_id: null, order_installment_count: 4, policy_number: 'P1', sale_status: 'cancelada',
      }]);
    }
    if (q.includes('FROM payment_installments')) return Promise.resolve(insts);
    return Promise.resolve([]);
  });
}

let posts: any[] = [];
let responder: (n: number) => Response;
beforeEach(() => {
  vi.clearAllMocks();
  posts = [];
  buildFn.mockReset().mockResolvedValue({ apply: false, reason: 'desligado' });
  mockSql.mockReset();
  responder = () => new Response(JSON.stringify({ id: 'pay_new', installment: 'ins_1', invoiceUrl: 'https://inv', netValue: 100 }), { status: 200 });
  globalThis.fetch = vi.fn(async (url: any, init: any) => {
    if (String(url).endsWith('/payments') && init?.method === 'POST') {
      posts.push(JSON.parse(init.body));
      return responder(posts.length);
    }
    return new Response('{}', { status: 200 });
  }) as any;
});

describe('reativação: split nas faturas restantes', () => {
  it('(a) chave desligada: o payload é o de sempre, sem split', async () => {
    setup({ cancelled: 3 });
    const r = await reativarCobrancaFaltante({ cotacaoId: 'q1' });
    expect(r.ok).toBe(true);
    expect(posts).toHaveLength(1);
    expect(posts[0]).not.toHaveProperty('split');
    expect(posts[0]).toMatchObject({ customer: 'cus_1', billingType: 'UNDEFINED', installmentCount: 3, externalReference: 'q1' });
  });

  it('(b) ligado: pede o split pelo total ORIGINAL de parcelas e pelo valor da parcela restante', async () => {
    setup({ cancelled: 3 });
    buildFn.mockResolvedValue({ apply: true, split: SPLIT, remainder: 10 });
    await reativarCobrancaFaltante({ cotacaoId: 'q1' });
    expect(buildFn).toHaveBeenCalledWith({
      cotacao: { id: 'q1', product_id: 'prod-1', corretora_id: 'c1', partner_id: 'pa1' },
      clientData: expect.objectContaining({ priceTableId: 'pt-v1' }),
      planCode: '300k',
      installments: 4,
      chargeAmount: 206.67,
      billingType: 'UNDEFINED',
    });
    expect(posts[0].split).toEqual(SPLIT);
    expect(posts[0]).toMatchObject({ installmentCount: 3, installmentValue: 206.67 });
  });

  it('(c) saldo em parcela única: o repasse é calculado sobre o saldo faltante', async () => {
    setup({ cancelled: 1 });
    buildFn.mockResolvedValue({ apply: true, split: SPLIT, remainder: 10 });
    await reativarCobrancaFaltante({ cotacaoId: 'q1' });
    expect(buildFn).toHaveBeenCalledWith(expect.objectContaining({ installments: 4, chargeAmount: 620 }));
    expect(posts[0]).toMatchObject({ value: 620, split: SPLIT });
    expect(posts[0]).not.toHaveProperty('installmentCount');
  });

  it('(d) cotação sem snapshot: sai como hoje, sem split', async () => {
    setup({ cancelled: 3, clientData: { priceTableId: undefined } });
    buildFn.mockResolvedValue({ apply: false, reason: 'sem_snapshot' });
    const r = await reativarCobrancaFaltante({ cotacaoId: 'q1' });
    expect(r.ok).toBe(true);
    expect(posts).toHaveLength(1);
    expect(posts[0]).not.toHaveProperty('split');
  });

  it('(e) Asaas recusa o split: reemite sem split e a reativação segue', async () => {
    setup({ cancelled: 3 });
    buildFn.mockResolvedValue({ apply: true, split: SPLIT, remainder: 10 });
    responder = (n) =>
      n === 1
        ? new Response(JSON.stringify({ errors: [{ description: 'walletId do split inválido' }] }), { status: 400 })
        : new Response(JSON.stringify({ id: 'pay_ok', installment: 'ins_2', invoiceUrl: 'https://inv2', netValue: 100 }), { status: 200 });
    const r = await reativarCobrancaFaltante({ cotacaoId: 'q1' });
    expect(r.ok).toBe(true);
    expect(posts).toHaveLength(2);
    expect(posts[0]).toHaveProperty('split');
    expect(posts[1]).not.toHaveProperty('split');
  });

  it('planCode usa a mesma chave do cálculo de preço quando não há "tipo"', async () => {
    setup({ cancelled: 3, clientData: { tipo: undefined, nomePlano: '500k' } });
    await reativarCobrancaFaltante({ cotacaoId: 'q1' });
    expect(buildFn).toHaveBeenCalledWith(expect.objectContaining({ planCode: '500k' }));
  });
});
