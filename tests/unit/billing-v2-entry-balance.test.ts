/**
 * Testes do serviço entrada + saldo com banco e Asaas simulados em memória.
 * Evidências: emissão somente da entrada, saldo só após confirmação, uma única emissão do saldo
 * (webhook duplicado, concorrência, falha de comunicação), alinhamento de vencimentos e ausência
 * de qualquer exclusão.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Row = Record<string, any>;
const db = {
  orders: [] as Row[],
  schedule: [] as Row[],
  issuances: [] as Row[],
  installments: [] as Row[],
  occurrences: [] as Row[],
  cotacoes: [] as Row[],
  deletes: 0,
};
let seq = 0;
const nextId = (p: string) => `${p}_${++seq}`;

function norm(strings: TemplateStringsArray) {
  return strings.join(' ? ').replace(/\s+/g, ' ').trim();
}

function fakeQuery(strings: TemplateStringsArray, ...v: any[]): any[] {
  const q = norm(strings);
  if (/^DELETE/i.test(q)) {
    db.deletes++;
    return [];
  }
  // ---------- payment_orders ----------
  if (q.startsWith('INSERT INTO payment_orders')) {
    const [cotacaoId, clientId, partnerId, productId, customerId, model, total, count, due, desc] = v;
    if (db.orders.some((o) => o.cotacao_id === cotacaoId)) return [];
    const o = { id: nextId('ord'), cotacao_id: cotacaoId, client_id: clientId, partner_id: partnerId, product_id: productId,
      provider_customer_id: customerId, billing_model: model, status: 'creating', amount_total: total, installment_count: count,
      due_date: due, description: desc, updated_at: new Date(), balance_external_installment_id: null, external_payment_id: null };
    db.orders.push(o);
    return [{ id: o.id }];
  }
  if (q.startsWith('SELECT id, status, billing_model, updated_at FROM payment_orders')) {
    return db.orders.filter((o) => o.cotacao_id === v[0]);
  }
  if (q.startsWith("UPDATE payment_orders SET status = 'creating'")) {
    const o = db.orders.find((x) => x.id === v[0]); if (o) { o.status = 'creating'; o.updated_at = new Date(); } return [];
  }
  if (q.includes("UPDATE payment_orders SET status = 'creation_unknown'") || q.startsWith("UPDATE payment_orders SET status = 'creation_unknown'")) {
    const o = db.orders.find((x) => x.id === v[v.length - 1]); if (o) o.status = 'creation_unknown'; return [];
  }
  if (q.startsWith('UPDATE payment_orders SET status = ? , external_payment_id')) {
    const [status, extId, , , id] = v; const o = db.orders.find((x) => x.id === id);
    if (o) { o.status = status; o.external_payment_id = extId; } return [];
  }
  if (q.startsWith('UPDATE payment_orders SET balance_external_installment_id')) {
    const o = db.orders.find((x) => x.id === v[1]); if (o) o.balance_external_installment_id = v[0]; return [];
  }
  if (q.startsWith('SELECT id, cotacao_id, client_id, billing_model, provider_customer_id, description FROM payment_orders')) {
    return db.orders.filter((o) => o.id === v[0]);
  }
  if (q.startsWith('SELECT external_payment_id, invoice_url')) return db.orders.filter((o) => o.id === v[0]);
  // ---------- schedule ----------
  if (q.startsWith('INSERT INTO payment_schedule_items')) {
    const [orderId, cotacaoId, s, role, amount, due] = v;
    if (!db.schedule.some((x) => x.payment_order_id === orderId && x.sequence === s)) {
      db.schedule.push({ id: nextId('sch'), payment_order_id: orderId, cotacao_id: cotacaoId, sequence: s, role, amount: String(amount), due_date: due, status: 'scheduled', external_payment_id: null });
    }
    return [];
  }
  if (q.startsWith("UPDATE payment_schedule_items SET status = 'issued'")) {
    // entrada: (instId, extId, dueDate, orderId) ; saldo: (instId, extId, dueDate, orderId, sequence)
    const [instId, extId, due, orderId, s] = v;
    const item = db.schedule.find((x) => x.payment_order_id === orderId && x.sequence === (s ?? 1));
    if (item) Object.assign(item, { status: 'issued', payment_installment_id: instId, external_payment_id: extId, asaas_due_date: due });
    return [];
  }
  if (q.startsWith('UPDATE payment_schedule_items SET asaas_due_date')) {
    const item = db.schedule.find((x) => x.external_payment_id === v[1]); if (item) item.asaas_due_date = v[0]; return [];
  }
  if (q.startsWith('SELECT due_date::text AS due_date FROM payment_schedule_items')) {
    return db.schedule.filter((x) => x.payment_order_id === v[0] && x.sequence === 1);
  }
  if (q.startsWith('SELECT sequence, amount, due_date::text AS due_date FROM payment_schedule_items')) {
    return db.schedule.filter((x) => x.payment_order_id === v[0]).sort((a, b) => a.sequence - b.sequence);
  }
  // ---------- issuances ----------
  if (q.startsWith('INSERT INTO billing_balance_issuances')) {
    if (!db.issuances.some((x) => x.payment_order_id === v[0])) {
      db.issuances.push({ payment_order_id: v[0], cotacao_id: v[1], status: 'awaiting_entry', attempts: 0, locked_until: null });
    }
    return [];
  }
  if (q.startsWith('WITH prev AS')) {
    const b = db.issuances.find((x) => x.payment_order_id === v[0]);
    if (!b) return [];
    const expired = b.status === 'issuing' && b.locked_until && b.locked_until < Date.now();
    if (!['awaiting_entry', 'failed', 'unknown'].includes(b.status) && !expired) return [];
    const previous = b.status === 'issuing' ? 'unknown' : b.status;
    b.status = 'issuing'; b.attempts += 1; b.locked_until = Date.now() + 5 * 60_000;
    return [{ payment_order_id: b.payment_order_id, cotacao_id: b.cotacao_id, previous_status: previous, attempts: b.attempts }];
  }
  if (q.startsWith('SELECT status, external_installment_id FROM billing_balance_issuances')) {
    return db.issuances.filter((x) => x.payment_order_id === v[0]);
  }
  if (q.startsWith("UPDATE billing_balance_issuances SET status = 'issued'")) {
    const b = db.issuances.find((x) => x.payment_order_id === v[1]); if (b) Object.assign(b, { status: 'issued', external_installment_id: v[0], locked_until: null }); return [];
  }
  if (q.startsWith("UPDATE billing_balance_issuances SET status = 'needs_review'")) {
    const b = db.issuances.find((x) => x.payment_order_id === v[1]); if (b) Object.assign(b, { status: 'needs_review', last_error: v[0] }); return [];
  }
  if (q.startsWith('UPDATE billing_balance_issuances SET status = ? , locked_until = NULL')) {
    const b = db.issuances.find((x) => x.payment_order_id === v[v.length - 1]); if (b) Object.assign(b, { status: v[0], locked_until: null, last_error: v[1] }); return [];
  }
  // ---------- installments ----------
  if (q.startsWith('INSERT INTO payment_installments')) {
    const [orderId, cotacaoId, clientId, extId, groupId, n, status, amount, , due] = v;
    const existing = db.installments.find((x) => x.external_payment_id === extId);
    if (existing) return [{ id: existing.id }];
    const isBalance = q.includes("'balance'");
    const row = isBalance
      ? { id: nextId('pi'), payment_order_id: orderId, cotacao_id: cotacaoId, client_id: clientId, external_payment_id: extId, external_installment_id: groupId, installment_number: n, status, amount, due_date: due, billing_role: 'balance' }
      : { id: nextId('pi'), payment_order_id: orderId, cotacao_id: cotacaoId, client_id: clientId, external_payment_id: extId, external_installment_id: null, installment_number: 1, status: v[4], amount: v[5], due_date: v[7], billing_role: 'entry', effective_payment_date: null };
    db.installments.push(row);
    return [{ id: row.id }];
  }
  if (q.startsWith('SELECT status, external_payment_id, effective_payment_date::text')) {
    return db.installments.filter((x) => x.payment_order_id === v[0] && x.billing_role === 'entry');
  }
  if (q.startsWith('UPDATE payment_installments SET due_date')) {
    const r = db.installments.find((x) => x.external_payment_id === v[1]); if (r) r.due_date = v[0]; return [];
  }
  // ---------- outros ----------
  if (q.startsWith('SELECT status FROM cotacoes')) return db.cotacoes.filter((c) => c.id === v[0]);
  if (q.startsWith('UPDATE cotacoes')) return [];
  if (q.startsWith('INSERT INTO financial_occurrences')) {
    const key = v[8];
    if (db.occurrences.some((o) => o.dedup_key === key)) return [];
    db.occurrences.push({ type: v[4], dedup_key: key });
    return [{ id: nextId('occ') }];
  }
  if (q.startsWith('SELECT value FROM system_settings')) return [];
  throw new Error(`SQL não simulado: ${q}`);
}

const fakeSql: any = (strings: any, ...values: any[]) => Promise.resolve(fakeQuery(strings, ...values));
fakeSql.begin = async (cb: (tx: any) => Promise<any>) => cb(fakeSql);

vi.mock('@/lib/pg', () => ({ sql: fakeSql }));
vi.mock('@/lib/schema', () => ({ ensureSchema: async () => {} }));

const asaas = {
  create: vi.fn(),
  listByRef: vi.fn(),
  listInstallment: vi.fn(),
  update: vi.fn(),
  get: vi.fn(),
};
vi.mock('@/lib/billing-v2/asaas-client', () => ({ createAsaasPayment: (...a: any[]) => asaas.create(...a) }));
vi.mock('@/lib/asaas-charges', () => ({
  listAsaasPaymentsByExternalReference: (...a: any[]) => asaas.listByRef(...a),
  listAsaasInstallmentPayments: (...a: any[]) => asaas.listInstallment(...a),
  updateAsaasPayment: (...a: any[]) => asaas.update(...a),
  getAsaasPayment: (...a: any[]) => asaas.get(...a),
  AsaasUnavailableError: class extends Error {},
}));

const { createBoletoEntryForQuote, issueBalanceForOrder } = await import('@/lib/billing-v2/entry-balance');

const COTACAO = 'c0ffee00-0000-4000-8000-000000000001';

function charge(id: string, extra: Partial<Record<string, any>> = {}) {
  return { id, customer: 'cus_1', installment: null, installmentNumber: null, description: null, billingType: 'BOLETO',
    status: 'PENDING', value: 300, netValue: 298, dateCreated: '2026-12-01', dueDate: null, originalDueDate: null,
    paymentDate: null, invoiceUrl: `https://inv/${id}`, bankSlipUrl: `https://slip/${id}`, transactionReceiptUrl: null,
    invoiceNumber: null, externalReference: COTACAO, deleted: false, ...extra };
}

function balanceChildren(group: string, dueDates: string[]) {
  return dueDates.map((d, i) => charge(`pay_bal_${i + 1}`, { installment: group, installmentNumber: i + 1, dueDate: d }));
}

async function createEntry() {
  asaas.create.mockResolvedValueOnce({ kind: 'created', status: 200, body: { id: 'pay_entry', status: 'PENDING', value: 300, dueDate: '2026-12-22', invoiceUrl: 'https://inv/e', bankSlipUrl: 'https://slip/e' } });
  return createBoletoEntryForQuote({
    cotacao: { id: COTACAO, client_id: 'cli_1', partner_id: 'par_1', product_id: 'prod_1' },
    clientData: {},
    customerId: 'cus_1',
    terms: { contractTotal: 1200, installmentValue: 300, totalPayments: 4, hasEmbeddedCharges: true },
    entryDueDate: '2026-12-22',
    description: 'Seguro RC Advogado - Plano 300k',
    premioFinal: 1100,
  });
}

function markEntryPaid(date = '2026-12-23') {
  const e = db.installments.find((x) => x.billing_role === 'entry')!;
  e.status = 'received';
  e.effective_payment_date = date;
}

beforeEach(() => {
  Object.assign(db, { orders: [], schedule: [], issuances: [], installments: [], occurrences: [], cotacoes: [{ id: COTACAO, status: 'pagamento_gerado' }], deletes: 0 });
  seq = 0;
  Object.values(asaas).forEach((m) => m.mockReset());
  asaas.update.mockResolvedValue({ ok: true });
});

describe('boleto entrada + saldo — contratação', () => {
  it('cria no Asaas somente a entrada, com D+2 de cancelamento do registro, e grava o cronograma completo', async () => {
    const r = await createEntry();
    expect(r.ok).toBe(true);
    expect(asaas.create).toHaveBeenCalledTimes(1);
    const payload = asaas.create.mock.calls[0][0];
    expect(payload).toMatchObject({ billingType: 'BOLETO', value: 300, dueDate: '2026-12-22', externalReference: COTACAO, daysAfterDueDateToRegistrationCancellation: 2 });
    expect(payload.installmentCount).toBeUndefined();

    expect(db.orders[0].billing_model).toBe('boleto_entry_balance_v2');
    expect(db.schedule.map((s) => [s.sequence, s.due_date, s.status])).toEqual([
      [1, '2026-12-22', 'issued'],
      [2, '2027-01-22', 'scheduled'],
      [3, '2027-02-22', 'scheduled'],
      [4, '2027-03-22', 'scheduled'],
    ]);
    expect(db.schedule.filter((s) => s.sequence > 1).every((s) => s.external_payment_id === null)).toBe(true);
    expect(db.installments).toHaveLength(1);
    expect(db.issuances[0].status).toBe('awaiting_entry');
  });

  it('segunda chamada não cria nova entrada (idempotência por cotação)', async () => {
    await createEntry();
    db.orders[0].status = 'pending';
    const again = await createBoletoEntryForQuote({
      cotacao: { id: COTACAO, client_id: 'cli_1', partner_id: 'par_1', product_id: 'prod_1' },
      clientData: {}, customerId: 'cus_1',
      terms: { contractTotal: 1200, installmentValue: 300, totalPayments: 4, hasEmbeddedCharges: true },
      entryDueDate: '2026-12-22', description: 'x', premioFinal: 1100,
    });
    expect(again.alreadyExisted).toBe(true);
    expect(asaas.create).toHaveBeenCalledTimes(1);
  });

  it('resultado incerto na criação da entrada: retomada concilia e adota a cobrança existente sem novo POST', async () => {
    asaas.create.mockResolvedValueOnce({ kind: 'unknown', status: 0, error: 'timeout' });
    const params = {
      cotacao: { id: COTACAO, client_id: 'cli_1', partner_id: 'par_1', product_id: 'prod_1' },
      clientData: {}, customerId: 'cus_1',
      terms: { contractTotal: 1200, installmentValue: 300, totalPayments: 4, hasEmbeddedCharges: true },
      entryDueDate: '2026-12-22', description: 'x', premioFinal: 1100,
    };
    const first = await createBoletoEntryForQuote(params);
    expect(first.ok).toBe(false);
    expect(db.orders[0].status).toBe('creation_unknown');

    asaas.listByRef.mockResolvedValueOnce({ ok: true, charges: [charge('pay_entry_real', { dueDate: '2026-12-22' })], truncated: false });
    const second = await createBoletoEntryForQuote(params);
    expect(second.ok).toBe(true);
    expect(second.checkoutId).toBe('pay_entry_real');
    expect(asaas.create).toHaveBeenCalledTimes(1);
  });
});

describe('boleto entrada + saldo — emissão do saldo', () => {
  it('não emite o saldo antes da confirmação da entrada', async () => {
    await createEntry();
    const r = await issueBalanceForOrder(db.orders[0].id);
    expect(r.status).toBe('not_eligible');
    expect(asaas.create).toHaveBeenCalledTimes(1); // apenas a entrada
  });

  it('após a entrada paga: cria o parcelamento do saldo com D+20, vincula IDs e mantém vencimentos', async () => {
    await createEntry();
    markEntryPaid();
    asaas.listByRef.mockResolvedValueOnce({ ok: true, charges: [charge('pay_entry', { status: 'RECEIVED' })], truncated: false });
    asaas.create.mockResolvedValueOnce({ kind: 'created', status: 200, body: { id: 'pay_bal_1', installment: 'ins_1' } });
    asaas.listInstallment.mockResolvedValueOnce({ ok: true, charges: balanceChildren('ins_1', ['2027-01-22', '2027-02-22', '2027-03-22']) });

    const r = await issueBalanceForOrder(db.orders[0].id);
    expect(r).toMatchObject({ ok: true, status: 'issued', externalInstallmentId: 'ins_1' });

    const payload = asaas.create.mock.calls[1][0];
    expect(payload).toMatchObject({ installmentCount: 3, installmentValue: 300, dueDate: '2027-01-22', daysAfterDueDateToRegistrationCancellation: 20, externalReference: COTACAO });
    const balance = db.installments.filter((x) => x.billing_role === 'balance');
    expect(balance.map((b) => b.installment_number)).toEqual([2, 3, 4]); // numeração contratual contínua
    expect(db.schedule.every((s) => s.status === 'issued')).toBe(true);
    expect(db.orders[0].balance_external_installment_id).toBe('ins_1');
    // Entrada e saldo levam a numeração do contrato na descrição (saldo começa na parcela 2).
    expect(asaas.create.mock.calls[0][0].description).toBe('Parcela 1 de 4. Seguro RC Advogado - Plano 300k');
    expect(payload.description).toBe('Seguro RC Advogado - Plano 300k');
    expect(asaas.update.mock.calls).toEqual([
      ['pay_bal_1', { description: 'Parcela 2 de 4. Seguro RC Advogado - Plano 300k' }],
      ['pay_bal_2', { description: 'Parcela 3 de 4. Seguro RC Advogado - Plano 300k' }],
      ['pay_bal_3', { description: 'Parcela 4 de 4. Seguro RC Advogado - Plano 300k' }],
    ]);
  });

  it('webhook duplicado: a segunda confirmação não gera outro parcelamento', async () => {
    await createEntry();
    markEntryPaid();
    asaas.listByRef.mockResolvedValue({ ok: true, charges: [], truncated: false });
    asaas.create.mockResolvedValueOnce({ kind: 'created', status: 200, body: { id: 'pay_bal_1', installment: 'ins_1' } });
    asaas.listInstallment.mockResolvedValueOnce({ ok: true, charges: balanceChildren('ins_1', ['2027-01-22', '2027-02-22', '2027-03-22']) });

    await issueBalanceForOrder(db.orders[0].id);
    const second = await issueBalanceForOrder(db.orders[0].id);
    expect(second.status).toBe('already_issued');
    expect(asaas.create).toHaveBeenCalledTimes(2); // entrada + 1 saldo
  });

  it('chamadas concorrentes: apenas uma emite', async () => {
    await createEntry();
    markEntryPaid();
    asaas.listByRef.mockResolvedValue({ ok: true, charges: [], truncated: false });
    asaas.create.mockResolvedValue({ kind: 'created', status: 200, body: { id: 'pay_bal_1', installment: 'ins_1' } });
    asaas.listInstallment.mockResolvedValue({ ok: true, charges: balanceChildren('ins_1', ['2027-01-22', '2027-02-22', '2027-03-22']) });

    const results = await Promise.all([issueBalanceForOrder(db.orders[0].id), issueBalanceForOrder(db.orders[0].id)]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toContain('issued');
    expect(statuses.filter((s) => s === 'issued')).toHaveLength(1);
    expect(asaas.create).toHaveBeenCalledTimes(2); // entrada + 1 saldo
  });

  it('falha de comunicação após o Asaas criar: nova tentativa concilia e adota, sem duplicar', async () => {
    await createEntry();
    markEntryPaid();
    asaas.listByRef.mockResolvedValueOnce({ ok: true, charges: [], truncated: false });
    asaas.create.mockResolvedValueOnce({ kind: 'unknown', status: 0, error: 'socket hang up' });
    const first = await issueBalanceForOrder(db.orders[0].id);
    expect(first.status).toBe('unknown');

    // O Asaas havia criado o parcelamento: a conciliação o encontra por externalReference
    asaas.listByRef.mockResolvedValueOnce({
      ok: true,
      charges: [charge('pay_entry', { status: 'RECEIVED' }), ...balanceChildren('ins_9', ['2027-01-22', '2027-02-22', '2027-03-22'])],
      truncated: false,
    });
    const retry = await issueBalanceForOrder(db.orders[0].id);
    expect(retry).toMatchObject({ ok: true, status: 'issued', externalInstallmentId: 'ins_9' });
    expect(asaas.create).toHaveBeenCalledTimes(2); // entrada + tentativa original; nenhuma nova
  });

  it('mais de um parcelamento encontrado: bloqueia e encaminha para análise', async () => {
    await createEntry();
    markEntryPaid();
    asaas.listByRef.mockResolvedValueOnce({
      ok: true,
      charges: [...balanceChildren('ins_a', ['2027-01-22']), ...balanceChildren('ins_b', ['2027-01-22'])],
      truncated: false,
    });
    const r = await issueBalanceForOrder(db.orders[0].id);
    expect(r.status).toBe('needs_review');
    expect(db.occurrences.map((o) => o.type)).toContain('saldo_divergencia_conciliacao');
    expect(asaas.create).toHaveBeenCalledTimes(1);
  });

  it('vencimento divergente devolvido pelo Asaas é corrigido para a data contratual', async () => {
    const r0 = await (async () => {
      asaas.create.mockResolvedValueOnce({ kind: 'created', status: 200, body: { id: 'pay_entry', status: 'PENDING', value: 300 } });
      return createBoletoEntryForQuote({
        cotacao: { id: COTACAO, client_id: null, partner_id: 'p', product_id: 'x' }, clientData: {}, customerId: 'cus_1',
        terms: { contractTotal: 1200, installmentValue: 300, totalPayments: 4, hasEmbeddedCharges: true },
        entryDueDate: '2027-01-31', description: 'x', premioFinal: 1100,
      });
    })();
    expect(r0.ok).toBe(true);
    markEntryPaid('2027-01-31');
    asaas.listByRef.mockResolvedValueOnce({ ok: true, charges: [], truncated: false });
    asaas.create.mockResolvedValueOnce({ kind: 'created', status: 200, body: { id: 'pay_bal_1', installment: 'ins_1' } });
    // Asaas acumula a partir de 28/02 -> 28/03 e 28/04
    asaas.listInstallment.mockResolvedValueOnce({ ok: true, charges: balanceChildren('ins_1', ['2027-02-28', '2027-03-28', '2027-04-28']) });

    const r = await issueBalanceForOrder(db.orders[0].id);
    expect(r.status).toBe('issued');
    expect(asaas.update.mock.calls.filter((c) => c[1].dueDate).map((c) => [c[0], c[1].dueDate])).toEqual([
      ['pay_bal_2', '2027-03-31'],
      ['pay_bal_3', '2027-04-30'],
    ]);
  });

  it('entrada paga após o prazo: não emite o saldo e encaminha para análise', async () => {
    await createEntry();
    markEntryPaid('2026-12-29'); // prazo era 24/12/2026
    const r = await issueBalanceForOrder(db.orders[0].id);
    expect(r.status).toBe('needs_review');
    expect(db.occurrences.map((o) => o.type)).toContain('pagamento_entrada_apos_prazo');
    expect(asaas.create).toHaveBeenCalledTimes(1);
  });

  it('contrato cancelado: saldo não é emitido automaticamente', async () => {
    await createEntry();
    markEntryPaid();
    db.cotacoes[0].status = 'cancelada';
    const r = await issueBalanceForOrder(db.orders[0].id);
    expect(r.status).toBe('not_eligible');
    expect(asaas.create).toHaveBeenCalledTimes(1);
  });

  it('nenhum fluxo executa DELETE', async () => {
    await createEntry();
    markEntryPaid();
    asaas.listByRef.mockResolvedValue({ ok: true, charges: [], truncated: false });
    asaas.create.mockResolvedValueOnce({ kind: 'rejected', status: 400, body: {}, error: 'invalid' });
    await issueBalanceForOrder(db.orders[0].id);
    expect(db.deletes).toBe(0);
  });
});
