/**
 * Regressão: entrada v2 paga com o webhook PERDIDO.
 *
 * A conciliação (botão "sincronizar" / rotinas) precisa chegar ao mesmo resultado do webhook:
 * entrada paga no prazo → venda criada e saldo emitido; entrada fora do prazo ou contrato
 * cancelado → ocorrência para análise, sem venda e sem saldo. E o webhook real
 * (app/api/webhook/asaas/route.ts) precisa aplicar as mesmas salvaguardas do reprocessamento.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

type Responder = { match: RegExp; rows: any[] | ((values: any[]) => any[]) };
const state = { queries: [] as Array<{ q: string; v: any[] }>, responders: [] as Responder[] };

function norm(strings: TemplateStringsArray) {
  return strings.join(' ? ').replace(/\s+/g, ' ').trim();
}
const fakeSql: any = (strings: any, ...values: any[]) => {
  if (!strings || !strings.raw) return { __helper: strings }; // sql(array) helper
  const q = norm(strings);
  state.queries.push({ q, v: values });
  const r = state.responders.find((x) => x.match.test(q));
  const rows = r ? (typeof r.rows === 'function' ? r.rows(values) : r.rows) : [];
  return Promise.resolve(rows);
};
fakeSql.begin = async (cb: (tx: any) => Promise<any>) => cb(fakeSql);

vi.mock('@/lib/pg', () => ({ sql: fakeSql }));
vi.mock('@/lib/schema', () => ({ ensureSchema: async () => {} }));

const getAsaasPayment = vi.fn();
vi.mock('@/lib/asaas-charges', () => ({
  getAsaasPayment: (...a: any[]) => getAsaasPayment(...a),
  listAsaasInstallmentPayments: vi.fn(),
  listAsaasPaymentsByExternalReference: vi.fn(),
  updateAsaasPayment: vi.fn(),
  deleteAsaasPayment: vi.fn(() => {
    throw new Error('DELETE no Asaas não pode ser chamado');
  }),
  AsaasUnavailableError: class extends Error {},
}));

const issueBalanceForOrder = vi.fn();
vi.mock('@/lib/billing-v2/entry-balance', () => ({
  issueBalanceForOrder: (...a: any[]) => issueBalanceForOrder(...a),
  runBalanceIssuanceRecovery: vi.fn(),
}));

const ensureSaleForPaidQuote = vi.fn();
vi.mock('@/lib/insurance-ops', () => ({
  ensureSaleForPaidQuote: (...a: any[]) => ensureSaleForPaidQuote(...a),
}));

const dispatchDomainEvent = vi.fn();
vi.mock('@/lib/triggers/dispatcher', () => ({
  dispatchDomainEvent: (...a: any[]) => dispatchDomainEvent(...a),
}));

const { reconcileBillingV2Order } = await import('@/lib/billing-v2/reconcile');

const ORDER = 'ord_v2_1';
const COT = 'c0ffee00-0000-4000-8000-0000000000bb';

function setup(opts: { entryDueDate: string; paidOn: string | null; quoteStatus?: string }) {
  getAsaasPayment.mockResolvedValue({
    ok: true,
    charge: opts.paidOn
      ? { id: 'pay_entry', status: 'RECEIVED', value: 180, dueDate: opts.entryDueDate, paymentDate: opts.paidOn, clientPaymentDate: opts.paidOn, billingType: 'BOLETO' }
      : { id: 'pay_entry', status: 'PENDING', value: 180, dueDate: opts.entryDueDate, billingType: 'BOLETO' },
  });
  state.responders = [
    // reconcile: cobranças conhecidas da ordem
    { match: /^SELECT id, external_payment_id, status, billing_role FROM payment_installments/, rows: [{ id: 'pi_entry', external_payment_id: 'pay_entry', status: 'pending', billing_role: 'entry' }] },
    // confirmV2EntrySale: entrada e cotação
    { match: /^SELECT id, payment_order_id, cotacao_id, billing_role FROM payment_installments/, rows: [{ id: 'pi_entry', payment_order_id: ORDER, cotacao_id: COT, billing_role: 'entry' }] },
    { match: /^SELECT id, client_id, partner_id, product_id, importancia_segurada, status, premio_final, premio_calculado FROM cotacoes/, rows: [{ id: COT, client_id: 'cli_1', partner_id: 'par_1', product_id: 'prod-rc-001', importancia_segurada: 300000, status: opts.quoteStatus || 'pagamento_gerado', premio_final: null, premio_calculado: 720 }] },
    // salvaguarda (handleV2PaidEventGuard)
    { match: /FROM payment_schedule_items WHERE payment_order_id = \? AND sequence = 1/, rows: [{ due_date: opts.entryDueDate }] },
    { match: /^SELECT status FROM billing_balance_issuances/, rows: [{ status: 'awaiting_entry' }] },
    { match: /^INSERT INTO financial_occurrences/, rows: [{ id: 'occ_1' }] },
    // situação da ordem
    { match: /AS total_count/, rows: [{ amount_total: 720, installment_count: 4, total_count: 1, paid_count: 1, paid_amount: 180 }] },
  ];
}

const executed = (re: RegExp) => state.queries.some((x) => re.test(x.q));

beforeEach(() => {
  state.queries = [];
  state.responders = [];
  getAsaasPayment.mockReset();
  issueBalanceForOrder.mockReset().mockResolvedValue({ ok: true, status: 'issued' });
  ensureSaleForPaidQuote.mockReset().mockResolvedValue({ created: true, saleId: 'sale_1' });
  dispatchDomainEvent.mockReset().mockResolvedValue(undefined);
});

describe('conciliação v2 — entrada paga sem webhook', () => {
  it('entrada paga no prazo: cria a venda, dispara PAGAMENTO_CONFIRMADO e emite o saldo', async () => {
    setup({ entryDueDate: '2026-12-03', paidOn: '2026-12-01' });

    const res = await reconcileBillingV2Order(ORDER);

    expect(res.ok).toBe(true);
    expect(res.entryPaid).toBe(true);
    expect(res.saleAction).toBe('sale_created');
    expect(ensureSaleForPaidQuote).toHaveBeenCalledWith(
      expect.objectContaining({ cotacaoId: COT, partnerId: 'par_1', premioFinal: 720 })
    );
    expect(dispatchDomainEvent).toHaveBeenCalledWith('PAGAMENTO_CONFIRMADO', expect.objectContaining({ contextId: COT }));
    expect(issueBalanceForOrder).toHaveBeenCalledWith(ORDER, { entryEffectiveDate: '2026-12-01' });
    expect(res.balanceStatus).toBe('issued');
    // Só a entrada paga de 4 previstas: a ordem fica parcialmente paga, nunca "paga".
    const orderUpdate = state.queries.find((x) => /^UPDATE payment_orders SET status/.test(x.q));
    expect(orderUpdate?.v[0]).toBe('partially_paid');
  });

  it('venda já existente (webhook chegou antes): não duplica e-mail, mas mantém o saldo', async () => {
    setup({ entryDueDate: '2026-12-03', paidOn: '2026-12-01', quoteStatus: 'aprovada' });
    ensureSaleForPaidQuote.mockResolvedValue({ created: false, saleId: 'sale_1' });

    const res = await reconcileBillingV2Order(ORDER);

    expect(res.saleAction).toBe('sale_exists');
    expect(dispatchDomainEvent).not.toHaveBeenCalled();
    expect(issueBalanceForOrder).toHaveBeenCalled();
  });

  it('entrada paga FORA do prazo: ocorrência para análise, sem venda e sem saldo', async () => {
    setup({ entryDueDate: '2026-11-02', paidOn: '2026-12-01' });

    const res = await reconcileBillingV2Order(ORDER);

    expect(res.entryPaid).toBe(true);
    expect(res.saleAction).toBe('held');
    expect(ensureSaleForPaidQuote).not.toHaveBeenCalled();
    expect(issueBalanceForOrder).not.toHaveBeenCalled();
    expect(executed(/^INSERT INTO financial_occurrences/)).toBe(true);
  });

  it('contrato cancelado por outro motivo: não reativa nem cria venda', async () => {
    setup({ entryDueDate: '2026-12-03', paidOn: '2026-12-01', quoteStatus: 'cancelada' });

    const res = await reconcileBillingV2Order(ORDER);

    expect(res.saleAction).toBe('held');
    expect(ensureSaleForPaidQuote).not.toHaveBeenCalled();
    expect(issueBalanceForOrder).not.toHaveBeenCalled();
  });

  it('entrada ainda não paga: nada de venda nem saldo', async () => {
    setup({ entryDueDate: '2026-12-03', paidOn: null });

    const res = await reconcileBillingV2Order(ORDER);

    expect(res.entryPaid).toBe(false);
    expect(ensureSaleForPaidQuote).not.toHaveBeenCalled();
    expect(issueBalanceForOrder).not.toHaveBeenCalled();
  });
});

describe('webhook real do Asaas — mesmas salvaguardas v2 do reprocessamento', () => {
  const route = readFileSync(path.resolve(__dirname, '../../app/api/webhook/asaas/route.ts'), 'utf8');

  it('aplica a salvaguarda antes de criar a venda e emite o saldo depois', () => {
    const guard = route.indexOf('await handleV2PaidEventGuard(');
    const sale = route.indexOf('await ensureSaleForPaidQuote(');
    const balance = route.indexOf('await issueBalanceAfterEntryPaid(');
    expect(guard).toBeGreaterThan(-1);
    expect(sale).toBeGreaterThan(guard);
    expect(balance).toBeGreaterThan(sale);
  });

  it('registra eventos laterais v2 e não cancela contrato v2 por estorno total', () => {
    expect(route).toContain('await handleV2SideEvents(');
    const v2Refund = route.indexOf('isRefundedEvent(event) && isV2Model(billingModel)');
    const legacyRefund = route.indexOf('await handleAsaasPaymentRefund(');
    expect(v2Refund).toBeGreaterThan(-1);
    expect(legacyRefund).toBeGreaterThan(v2Refund);
  });

  it('não rebaixa cobrança paga por evento atrasado e usa o cronograma completo da v2', () => {
    expect(route).toContain('shouldKeepPaidStatus(installment.status, event)');
    expect(route).toContain('order_installment_count');
  });

  it('ON CONFLICT compatível com o índice parcial de webhook_events', () => {
    expect(route).toContain('ON CONFLICT (provider, external_id) WHERE external_id IS NOT NULL DO NOTHING');
  });
});
