import { describe, it, expect, vi, beforeEach } from 'vitest';

// Estorno do Asaas (PAYMENT_REFUNDED) cancela a venda e avisa o WorkSystem, uma única vez.

const estado = vi.hoisted(() => ({ vendaCancelada: true }));
const notificar = vi.hoisted(() => vi.fn());
const { mockSql } = vi.hoisted(() => {
  const answer = (strings: TemplateStringsArray) => {
    const q = strings.join('?').replace(/\s+/g, ' ').trim();
    if (q.startsWith('UPDATE sales') && q.includes('RETURNING')) return estado.vendaCancelada ? [{ id: 'sale-1' }] : [];
    return [];
  };
  const fn: any = vi.fn(async (...a: any[]) => answer(a[0]));
  fn.begin = vi.fn(async (cb: any) => cb(fn));
  return { mockSql: fn };
});
vi.mock('@/lib/pg', () => ({ sql: mockSql }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock('@/lib/split/guards', () => ({ isCommissionViaSplit: async () => false }));
vi.mock('@/lib/asaas-charges', () => ({ getAsaasPayment: vi.fn() }));
vi.mock('@/lib/billing-v2/support', () => ({ recordFinancialOccurrence: vi.fn() }));
vi.mock('@/lib/client-draft-storage', () => ({ generateClientSessionToken: vi.fn() }));
vi.mock('@/lib/worksystem-sync', () => ({ notifyWorkSystemEvent: notificar }));

import { handleAsaasPaymentRefund } from '@/lib/insurance-ops';

beforeEach(() => {
  notificar.mockReset().mockResolvedValue(undefined);
  estado.vendaCancelada = true;
});

describe('estorno do Asaas avisa o WorkSystem', () => {
  it('ao cancelar a venda, envia sale_cancelled com o motivo do estorno', async () => {
    const r = await handleAsaasPaymentRefund('cot-1', 'PAYMENT_REFUNDED');

    expect(r).toMatchObject({ success: true, updated: true });
    expect(notificar).toHaveBeenCalledTimes(1);
    expect(notificar).toHaveBeenCalledWith({
      event: 'sale_cancelled',
      cotacao: { id: 'cot-1', status: 'cancelada' },
      motivo: 'estorno_asaas',
    });
  });

  it('se a venda já estava cancelada (webhook repetido), não avisa de novo', async () => {
    estado.vendaCancelada = false;
    await handleAsaasPaymentRefund('cot-1', 'PAYMENT_REFUNDED');
    expect(notificar).not.toHaveBeenCalled();
  });

  it('falha ao avisar o WorkSystem não desfaz nem quebra o estorno', async () => {
    notificar.mockRejectedValue(new Error('fora do ar'));
    const r = await handleAsaasPaymentRefund('cot-1', 'PAYMENT_REFUNDED');
    expect(r).toMatchObject({ success: true, updated: true });
  });

  it('cotacaoId vazio não cancela nem avisa', async () => {
    const r = await handleAsaasPaymentRefund('', 'PAYMENT_REFUNDED');
    expect(r.success).toBe(false);
    expect(notificar).not.toHaveBeenCalled();
  });
});
