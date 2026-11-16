import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/pg', () => ({ sql: vi.fn() }));
vi.mock('@/lib/system-settings', () => ({
  getAsaasConfig: vi.fn().mockResolvedValue({ apiKey: 'test-key', baseUrl: 'https://asaas.test/api/v3' }),
}));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { diffAsaasSyncSnapshots, type AsaasSyncSnapshot } from '@/lib/asaas-sync-review';
import { getAsaasPayment, AsaasUnavailableError } from '@/lib/asaas-charges';

const base: AsaasSyncSnapshot = {
  cotacao: {
    status: 'assinado',
    premio_final: '100.00',
    client_name: 'Cliente Teste',
    checkoutId: 'pay_1',
    externalInstallmentId: null,
    linkBoleto: null,
    dataVencimento: '2026-11-01',
  },
  order: { id: 'o1', status: 'pending', paid_installments: 0 },
  installments: [{ external_payment_id: 'pay_1', installment_number: 1, status: 'pending' }],
  sale: null,
};

describe('diffAsaasSyncSnapshots', () => {
  it('não acusa mudança quando nada mudou', () => {
    expect(diffAsaasSyncSnapshots(base, structuredClone(base))).toEqual([]);
  });

  it('lista campos alterados de cotação, ordem, parcela e venda criada', () => {
    const after = structuredClone(base);
    after.cotacao!.status = 'aprovada';
    after.order!.status = 'paid';
    after.installments[0].status = 'received';
    after.sale = { id: 's1', status: 'active' };

    const paths = diffAsaasSyncSnapshots(base, after).map((c) => c.path);
    expect(paths).toContain('cotacao.status');
    expect(paths).toContain('ordem.status');
    expect(paths).toContain('parcela[1:pay_1].status');
    expect(paths).toContain('venda.id');
    expect(paths).not.toContain('venda');
  });

  it('acusa parcela removida', () => {
    const after = structuredClone(base);
    after.installments = [];
    const changes = diffAsaasSyncSnapshots(base, after);
    expect(changes.some((c) => c.path.startsWith('parcela[1:pay_1]') && c.after === null)).toBe(true);
  });
});

describe('asaasGet (via getAsaasPayment)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('tenta de novo em 429 e retorna a cobrança quando o Asaas volta', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('{}', { status: 429 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'pay_1', status: 'RECEIVED', value: 10 }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const promise = getAsaasPayment('pay_1');
    await vi.runAllTimersAsync();
    const res = await promise;

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.ok).toBe(true);
    expect(res.charge?.id).toBe('pay_1');
  });

  it('lança AsaasUnavailableError quando o Asaas segue indisponível (não vira "não encontrada")', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response('{}', { status: 503 })));

    const promise = getAsaasPayment('pay_1');
    const assertion = expect(promise).rejects.toBeInstanceOf(AsaasUnavailableError);
    await vi.runAllTimersAsync();
    await assertion;
  });

  it('404 continua sendo resposta definitiva (sem retry)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ errors: [{ description: 'not found' }] }), { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await getAsaasPayment('pay_x');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.ok).toBe(false);
  });
});
