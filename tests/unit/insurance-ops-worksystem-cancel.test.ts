import { describe, it, expect, vi, beforeEach } from 'vitest';

// Cancelamento por inadimplência (BR-031) avisa o WorkSystem; cancelamento que não ocorreu não avisa.

const estado = vi.hoisted(() => ({ metadata: { cotacao_metadata: {}, sale_metadata: {} } as Record<string, any> }));
const notificar = vi.hoisted(() => vi.fn());
const { mockSql } = vi.hoisted(() => {
  const answer = (strings: TemplateStringsArray) => {
    const q = strings.join('?').replace(/\s+/g, ' ').trim();
    if (q.includes('c.metadata AS cotacao_metadata')) return [estado.metadata];
    if (q.includes('SELECT id, external_payment_id, installment_number, status')) return [{ id: 'i2', external_payment_id: 'pay_2', installment_number: 2, status: 'overdue' }];
    if (q.includes('AS paid_count')) return [{ paid_count: 1, has_active_sale: true, has_risk_analysis: false, billing_model: 'v2', order_id: 'po1' }];
    return [];
  };
  const fn: any = vi.fn(async (...a: any[]) => answer(a[0]));
  fn.begin = vi.fn(async (cb: any) => cb(fn));
  return { mockSql: fn };
});
vi.mock('@/lib/pg', () => ({ sql: mockSql }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock('@/lib/split/guards', () => ({ isCommissionViaSplit: async () => false }));
vi.mock('@/lib/asaas-charges', () => ({ getAsaasPayment: vi.fn().mockResolvedValue({ ok: true, charge: { status: 'OVERDUE' } }) }));
vi.mock('@/lib/billing-v2/support', () => ({ recordFinancialOccurrence: vi.fn() }));
vi.mock('@/lib/client-draft-storage', () => ({ generateClientSessionToken: vi.fn() }));
vi.mock('@/lib/worksystem-sync', () => ({ notifyWorkSystemEvent: notificar }));

import { cancelSaleAndQuoteForDelinquency } from '@/lib/insurance-ops';

beforeEach(() => {
  notificar.mockReset().mockResolvedValue(undefined);
  estado.metadata = { cotacao_metadata: {}, sale_metadata: {} };
});

describe('cancelamento por inadimplência avisa o WorkSystem', () => {
  it('depois de cancelar, envia sale_cancelled com o motivo', async () => {
    const r = await cancelSaleAndQuoteForDelinquency({ cotacaoId: 'q1', reason: 'Decurso de prazo' });

    expect(r).toMatchObject({ success: true, canceled: true });
    expect(notificar).toHaveBeenCalledTimes(1);
    expect(notificar).toHaveBeenCalledWith({
      event: 'sale_cancelled',
      cotacao: { id: 'q1', status: 'cancelada' },
      motivo: 'inadimplencia_br031',
    });
  });

  it('contrato com imunidade contra cancelamento não é cancelado nem avisado', async () => {
    estado.metadata = { cotacao_metadata: { isento_cancelamento: true }, sale_metadata: {} };
    const r = await cancelSaleAndQuoteForDelinquency({ cotacaoId: 'q1', reason: 'Decurso de prazo' });

    expect(r).toMatchObject({ success: true, canceled: false });
    expect(notificar).not.toHaveBeenCalled();
  });

  it('falha ao avisar o WorkSystem não desfaz nem quebra o cancelamento', async () => {
    notificar.mockRejectedValue(new Error('fora do ar'));
    const r = await cancelSaleAndQuoteForDelinquency({ cotacaoId: 'q1', reason: 'Decurso de prazo' });
    expect(r).toMatchObject({ success: true, canceled: true });
  });
});
