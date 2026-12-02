/**
 * Regressão: inadimplência sem DELETE (legado e v2) e salvaguardas de webhook
 * (pagamento após cancelamento, estorno/chargeback, entrada v2 no prazo/fora do prazo).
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

const { cancelSaleAndQuoteForDelinquency } = await import('@/lib/insurance-ops');
const { handleV2PaidEventGuard, handleV2SideEvents } = await import('@/lib/billing-v2/webhook-v2');

const COT = 'c0ffee00-0000-4000-8000-0000000000aa';
const executed = (re: RegExp) => state.queries.some((x) => re.test(x.q));

beforeEach(() => {
  state.queries = [];
  state.responders = [];
  getAsaasPayment.mockReset();
  issueBalanceForOrder.mockReset();
});

function setupDelinquency(opts: { installmentNumber: number; paid: number; sale: boolean; risk?: boolean; model?: string }) {
  state.responders = [
    { match: /c\.metadata AS cotacao_metadata/, rows: [{ cotacao_metadata: {}, sale_metadata: {} }] },
    { match: /^SELECT id, external_payment_id, installment_number, status FROM payment_installments/, rows: [{ id: 'pi_1', external_payment_id: 'pay_1', installment_number: opts.installmentNumber, status: 'overdue' }] },
    { match: /AS paid_count/, rows: [{ paid_count: opts.paid, has_active_sale: opts.sale, has_risk_analysis: !!opts.risk, billing_model: opts.model || 'legacy', order_id: 'ord_1' }] },
    { match: /^INSERT INTO financial_occurrences/, rows: [{ id: 'occ_1' }] },
  ];
}

describe('inadimplência — nenhuma exclusão', () => {
  it('o código de inadimplência não importa mais DELETE do Asaas', () => {
    const src = readFileSync(path.resolve(__dirname, '../../src/lib/insurance-ops.ts'), 'utf8');
    expect(src).not.toMatch(/deleteAsaasPayment|deleteAsaasInstallment/);
  });

  it('entrada não paga (legado com parcelas futuras): cancela o contrato na DuoLife, sem DELETE', async () => {
    setupDelinquency({ installmentNumber: 1, paid: 0, sale: false });
    getAsaasPayment.mockResolvedValue({ ok: true, charge: { status: 'OVERDUE' } });
    const r = await cancelSaleAndQuoteForDelinquency({ cotacaoId: COT, installmentId: 'pi_1', installmentNumber: 1, reason: 'teste' });
    expect(r).toEqual({ success: true, canceled: true });
    expect(executed(/^DELETE/)).toBe(false);
    expect(executed(/UPDATE cotacoes SET status = 'cancelada'/)).toBe(true);
    expect(executed(/UPDATE payment_schedule_items SET status = 'not_issued_cancelled'/)).toBe(true);
    expect(executed(/UPDATE billing_balance_issuances SET status = 'not_issued_cancelled'/)).toBe(true);
    // entrada sem apólice: não mexe em vendas/comissões
    expect(executed(/^UPDATE (sales|commissions)/)).toBe(false);
  });

  it('parcelas vencidas mantêm o estado real (relatório mostra o atraso); só as não vencidas são encerradas', async () => {
    setupDelinquency({ installmentNumber: 1, paid: 0, sale: false });
    getAsaasPayment.mockResolvedValue({ ok: true, charge: { status: 'OVERDUE' } });
    await cancelSaleAndQuoteForDelinquency({ cotacaoId: COT, installmentId: 'pi_1', installmentNumber: 1, reason: 'teste' });
    const overdueUpd = state.queries.find((x) => /^UPDATE payment_installments SET admin_cancelled_at = NOW\(\)/.test(x.q));
    expect(overdueUpd?.q).toMatch(/due_date < CURRENT_DATE/);
    expect(overdueUpd?.q).not.toMatch(/status = 'cancelled'/);
    const futureUpd = state.queries.find((x) => /^UPDATE payment_installments SET status = 'cancelled'/.test(x.q));
    expect(futureUpd?.q).toMatch(/due_date >= CURRENT_DATE/);
  });

  it('marca o contrato para o relatório de cancelamentos às seguradoras (cancelamento externo pendente)', async () => {
    setupDelinquency({ installmentNumber: 1, paid: 0, sale: false });
    getAsaasPayment.mockResolvedValue({ ok: true, charge: { status: 'OVERDUE' } });
    await cancelSaleAndQuoteForDelinquency({ cotacaoId: COT, installmentId: 'pi_1', installmentNumber: 1, reason: 'teste' });
    const upd = state.queries.find((x) => /^UPDATE cotacoes SET status = 'cancelada'/.test(x.q));
    const meta = JSON.parse(upd!.v.find((v) => typeof v === 'string' && v.includes('cancel_reason')));
    expect(meta).toMatchObject({ cancel_reason: 'delinquency', cancel_rule: 'BR-031', insurer_cancellation_status: 'pending_manual' });
  });

  it('parcela recorrente vencida, mesmo com parcelas anteriores pagas: cancela contrato, apólice e comissões internamente', async () => {
    setupDelinquency({ installmentNumber: 3, paid: 2, sale: true });
    getAsaasPayment.mockResolvedValue({ ok: true, charge: { status: 'OVERDUE' } });
    const r = await cancelSaleAndQuoteForDelinquency({ cotacaoId: COT, installmentId: 'pi_1', installmentNumber: 3, reason: 'teste' });
    expect(r).toEqual({ success: true, canceled: true });
    expect(executed(/^DELETE/)).toBe(false);
    expect(executed(/^UPDATE sales SET status = 'cancelada'/)).toBe(true);
    expect(executed(/^UPDATE commissions SET status = 'estornada'/)).toBe(true);
    expect(executed(/^UPDATE cotacoes SET status = 'cancelada'/)).toBe(true);
    const occ = state.queries.find((x) => /^INSERT INTO financial_occurrences/.test(x.q));
    expect(occ?.v).toContain('contrato_cancelado_inadimplencia_recorrente');
  });

  it('pagamento confirmado no Asaas (webhook perdido): não cancela', async () => {
    setupDelinquency({ installmentNumber: 3, paid: 2, sale: true });
    getAsaasPayment.mockResolvedValue({ ok: true, charge: { status: 'RECEIVED' } });
    const r = await cancelSaleAndQuoteForDelinquency({ cotacaoId: COT, installmentId: 'pi_1', installmentNumber: 3, reason: 'teste' });
    expect(r.canceled).toBe(false);
    expect(executed(/^UPDATE/)).toBe(false);
  });

  it('Asaas indisponível para conferência: adia o cancelamento (nunca cancela no escuro)', async () => {
    setupDelinquency({ installmentNumber: 1, paid: 0, sale: false });
    getAsaasPayment.mockResolvedValue({ ok: false });
    const r = await cancelSaleAndQuoteForDelinquency({ cotacaoId: COT, installmentId: 'pi_1', reason: 'teste' });
    expect(r.canceled).toBe(false);
    expect(executed(/^UPDATE/)).toBe(false);
  });

  it('análise antifraude pendente: nenhuma ação', async () => {
    setupDelinquency({ installmentNumber: 1, paid: 0, sale: false, risk: true });
    const r = await cancelSaleAndQuoteForDelinquency({ cotacaoId: COT, installmentId: 'pi_1', reason: 'teste' });
    expect(r.canceled).toBe(false);
    expect(executed(/^UPDATE/)).toBe(false);
  });

  it('imunidade/reativação manual continua respeitada', async () => {
    state.responders = [{ match: /c\.metadata AS cotacao_metadata/, rows: [{ cotacao_metadata: { isento_cancelamento: true }, sale_metadata: {} }] }];
    const r = await cancelSaleAndQuoteForDelinquency({ cotacaoId: COT, reason: 'teste' });
    expect(r).toEqual({ success: true, canceled: false });
    expect(state.queries).toHaveLength(1);
  });
});

describe('webhook — pagamento confirmado sobre contrato cancelado', () => {
  it('legado ativo: segue o fluxo normal sem consultas extras', async () => {
    const g = await handleV2PaidEventGuard({
      cotacao: { id: COT, status: 'pagamento_gerado' },
      installment: { id: 'pi_1', payment_order_id: 'ord_1', cotacao_id: COT, billing_role: null },
      billingModel: 'legacy',
      payment: { id: 'pay_1', value: 100 },
      effectivePaymentDate: '2026-12-10',
    });
    expect(g).toEqual({ proceed: true, issueBalance: false });
    expect(state.queries).toHaveLength(0);
  });

  it('Pix/boleto pago após cancelamento: registra ocorrência e NÃO reativa (nem cria venda)', async () => {
    const g = await handleV2PaidEventGuard({
      cotacao: { id: COT, status: 'cancelada' },
      installment: { id: 'pi_1', payment_order_id: 'ord_1', cotacao_id: COT, billing_role: 'single' },
      billingModel: 'single_v2',
      payment: { id: 'pay_1', value: 100, billingType: 'PIX' },
      effectivePaymentDate: '2026-12-30',
    });
    expect(g.proceed).toBe(false);
    const occ = state.queries.find((x) => /^INSERT INTO financial_occurrences/.test(x.q));
    expect(occ?.v).toContain('pagamento_apos_cancelamento');
    expect(executed(/^UPDATE cotacoes/)).toBe(false);
  });

  function setupEntry(issuanceStatus: string) {
    state.responders = [
      { match: /^SELECT due_date::text AS due_date FROM payment_schedule_items/, rows: [{ due_date: '2026-12-22' }] },
      { match: /^SELECT status FROM billing_balance_issuances/, rows: [{ status: issuanceStatus }] },
      { match: /^INSERT INTO financial_occurrences/, rows: [{ id: 'occ' }] },
    ];
  }

  it('entrada v2 paga no prazo: autoriza emissão do saldo', async () => {
    setupEntry('awaiting_entry');
    const g = await handleV2PaidEventGuard({
      cotacao: { id: COT, status: 'pagamento_gerado' },
      installment: { id: 'pi_1', payment_order_id: 'ord_1', cotacao_id: COT, billing_role: 'entry' },
      billingModel: 'boleto_entry_balance_v2',
      payment: { id: 'pay_e', value: 300 },
      effectivePaymentDate: '2026-12-24',
    });
    expect(g).toEqual({ proceed: true, issueBalance: true });
  });

  it('entrada v2 paga no prazo e confirmada após cancelamento: restaura após conferência no Asaas', async () => {
    setupEntry('not_issued_cancelled');
    getAsaasPayment.mockResolvedValue({ ok: true, charge: { status: 'RECEIVED', paymentDate: '2026-12-23' } });
    const cot = { id: COT, status: 'cancelada' };
    const g = await handleV2PaidEventGuard({
      cotacao: cot,
      installment: { id: 'pi_1', payment_order_id: 'ord_1', cotacao_id: COT, billing_role: 'entry' },
      billingModel: 'boleto_entry_balance_v2',
      payment: { id: 'pay_e', value: 300, dueDate: '2026-12-22' },
      effectivePaymentDate: '2026-12-23',
    });
    expect(g).toEqual({ proceed: true, issueBalance: true });
    expect(executed(/UPDATE cotacoes SET status = 'pagamento_gerado'/)).toBe(true);
    expect(executed(/^DELETE/)).toBe(false);
  });

  it('entrada v2 paga após o prazo em contrato cancelado: análise, sem reativação', async () => {
    setupEntry('not_issued_cancelled');
    const g = await handleV2PaidEventGuard({
      cotacao: { id: COT, status: 'cancelada' },
      installment: { id: 'pi_1', payment_order_id: 'ord_1', cotacao_id: COT, billing_role: 'entry' },
      billingModel: 'boleto_entry_balance_v2',
      payment: { id: 'pay_e', value: 300 },
      effectivePaymentDate: '2026-12-30',
    });
    expect(g.proceed).toBe(false);
    expect(executed(/^UPDATE cotacoes/)).toBe(false);
  });
});

describe('webhook — estornos e chargeback apenas registram', () => {
  it.each([
    ['PAYMENT_CHARGEBACK_REQUESTED', 'chargeback'],
    ['PAYMENT_PARTIALLY_REFUNDED', 'estorno_parcial'],
    ['PAYMENT_REFUNDED', 'estorno_total'],
  ])('%s gera ocorrência %s sem alterar contrato', async (event, type) => {
    state.responders = [{ match: /^INSERT INTO financial_occurrences/, rows: [{ id: 'occ' }] }];
    await handleV2SideEvents({
      event,
      payment: { id: 'pay_1', value: 500, externalReference: COT, billingType: 'CREDIT_CARD' },
      installment: { id: 'pi_1', payment_order_id: 'ord_1', cotacao_id: COT },
      billingModel: 'card_native_v2',
    });
    const occ = state.queries.find((x) => /^INSERT INTO financial_occurrences/.test(x.q));
    expect(occ?.v).toContain(type);
    expect(executed(/^UPDATE (cotacoes|sales|commissions)/)).toBe(false);
  });

  it('análise de risco reprovada conta como recusa confirmada; aguardando análise não conta', async () => {
    await handleV2SideEvents({ event: 'PAYMENT_REPROVED_BY_RISK_ANALYSIS', payment: { id: 'pay_1', externalReference: COT }, installment: null, billingModel: 'card_native_v2' });
    await handleV2SideEvents({ event: 'PAYMENT_AWAITING_RISK_ANALYSIS', payment: { id: 'pay_2', externalReference: COT }, installment: null, billingModel: 'card_native_v2' });
    const attempts = state.queries.filter((x) => /^INSERT INTO card_payment_attempts/.test(x.q));
    expect(attempts).toHaveLength(2);
    expect(attempts[0].v).toContain('refused');
    expect(attempts[0].v).toContain(true);
    expect(attempts[1].v).toContain('pending_risk_analysis');
    expect(attempts[1].v).toContain(false);
  });
});
