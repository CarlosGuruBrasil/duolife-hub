/**
 * Split no v2 (entrada + saldo). Harness copiado de billing-v2-entry-balance.test.ts.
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
  splitLog: [] as any[][],
  splitQueries: 0,
  deletes: 0,
};
let seq = 0;
const SNAPSHOT = { priceTableId: 'pt-v1', priceTableVersion: 1, precoDescontoPercentual: 0, semJuros: false };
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
  if (q.startsWith('INSERT INTO asaas_split_log')) { db.splitLog.push(v); return []; }
  if (q.startsWith('SELECT id, product_id, partner_id, corretora_id, client_data FROM cotacoes')) {
    db.splitQueries++;
    return [{ id: v[0], product_id: 'prod_1', partner_id: 'par_1', corretora_id: 'c1', client_data: { tipo: '300k', ...SNAPSHOT } }];
  }
  if (q.includes('FROM split_wallets')) { db.splitQueries++; return [{ id: 'sw-kev', wallet_id: 'W-KEV', active: true, label: 'KEV' }, { id: 'sw-adm', wallet_id: 'W-ADM', active: true, label: 'ADM' }]; }
  if (q.includes('FROM corretoras')) { db.splitQueries++; return [{ asaas_wallet_id: 'W-COR' }]; }
  if (q.includes('FROM partners')) { db.splitQueries++; return [{ corretora_id: 'c1', asaas_wallet_id: null }]; }
  if (q.startsWith('SELECT value FROM system_settings')) return [];
  throw new Error(`SQL não simulado: ${q}`);
}

const fakeSql: any = (strings: any, ...values: any[]) => Promise.resolve(fakeQuery(strings, ...values));
fakeSql.json = (x: unknown) => x;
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


const flag = { on: false };
vi.mock('@/lib/split/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/split/config')>();
  return { ...actual, isSplitEnabled: async () => flag.on, getSplitWalletsEnvironment: async () => null };
});
vi.mock('@/lib/system-settings', () => ({
  getSystemSetting: vi.fn(async (_k: string, f?: string) => f ?? ''),
  getAsaasConfig: vi.fn(async () => ({ isSandbox: false })),
}));
vi.mock('@/lib/split/routes', () => ({
  getTableSplitConfig: async () => ({
    enabled: true,
    routes: [
      { partyCode: 'kev', kind: 'wallet', splitWalletId: 'sw-kev' },
      { partyCode: 'broker', kind: 'sale_corretora', splitWalletId: null },
      { partyCode: 'estipulante', kind: 'issuer', splitWalletId: null },
      { partyCode: 'adm', kind: 'wallet', splitWalletId: 'sw-adm' },
    ],
  }),
}));
const DIST = { kev: 124.17, broker: 92.19, estipulante: 39.12, adm: 44.52 };
vi.mock('@/lib/price-table-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/price-table-runtime')>();
  return { ...actual, loadPriceTableById: async () => ({ id: 'pt-v1', parties: [] }), priceFromTable: () => ({ installmentValue: 300, total: 1200, distributionPerInstallment: DIST }) };
});
vi.mock('@/lib/split/wallets', () => ({ markWalletsConfirmed: vi.fn().mockResolvedValue(undefined) }));

beforeEach(() => {
  Object.assign(db, { orders: [], schedule: [], issuances: [], installments: [], occurrences: [], cotacoes: [{ id: COTACAO, status: 'pagamento_gerado' }], splitLog: [], splitQueries: 0, deletes: 0 });
  seq = 0;
  flag.on = false;
  Object.values(asaas).forEach((m) => m.mockReset());
  asaas.update.mockResolvedValue({ ok: true });
});

const ctx = { planCode: '300k', installments: 4 };
async function createEntryWithSplit(contractTotal: number) {
  asaas.create.mockResolvedValueOnce({ kind: 'created', status: 200, body: { id: 'pay_entry', status: 'PENDING', value: 300, dueDate: '2026-12-22', invoiceUrl: 'https://inv/e', bankSlipUrl: 'https://slip/e' } });
  return createBoletoEntryForQuote({
    cotacao: { id: COTACAO, client_id: 'cli_1', partner_id: 'par_1', product_id: 'prod_1', corretora_id: 'c1' },
    clientData: { tipo: '300k', ...SNAPSHOT },
    customerId: 'cus_1',
    terms: { contractTotal, installmentValue: 300, totalPayments: 4, hasEmbeddedCharges: true },
    entryDueDate: '2026-12-22',
    description: 'Seguro RC Advogado - Plano 300k',
    premioFinal: 1100,
    splitContext: ctx,
  });
}
async function issueBalance() {
  markEntryPaid();
  asaas.listByRef.mockResolvedValueOnce({ ok: true, charges: [charge('pay_entry', { status: 'RECEIVED' })], truncated: false });
  asaas.create.mockResolvedValueOnce({ kind: 'created', status: 200, body: { id: 'pay_bal_1', installment: 'ins_1' } });
  asaas.listInstallment.mockResolvedValueOnce({ ok: true, charges: balanceChildren('ins_1', ['2027-01-22', '2027-02-22', '2027-03-22']) });
  return issueBalanceForOrder(db.orders[0].id);
}

describe('split no v2 — desligado', () => {
  it('entrada e saldo saem sem split, sem consulta nova e sem registro', async () => {
    await createEntryWithSplit(1200);
    await issueBalance();
    expect(asaas.create.mock.calls[0][0]).not.toHaveProperty('split');
    expect(asaas.create.mock.calls[1][0]).not.toHaveProperty('split');
    expect(db.splitQueries).toBe(0);
    expect(db.splitLog).toHaveLength(0);
  });
});

describe('split no v2 — ligado', () => {
  beforeEach(() => { flag.on = true; });

  it('entrada com resíduo de centavos: split proporcional ao valor da entrada, log aplicado (entry)', async () => {
    await createEntryWithSplit(1200.02);
    const payload = asaas.create.mock.calls[0][0];
    expect(payload.value).toBe(300.02);
    expect(payload.split).toEqual([
      { walletId: 'W-KEV', fixedValue: 124.18 },
      { walletId: 'W-COR', fixedValue: 92.2 },
      { walletId: 'W-ADM', fixedValue: 44.52 },
    ]);
    expect(db.splitLog).toHaveLength(1);
    expect(db.splitLog[0].slice(0, 4)).toEqual([COTACAO, 'pay_entry', 'entry', 'aplicado']);
  });

  it('saldo de 300,00 por parcela: split da parcela, log aplicado (balance)', async () => {
    await createEntryWithSplit(1200);
    await issueBalance();
    const payload = asaas.create.mock.calls[1][0];
    expect(payload).toMatchObject({ installmentCount: 3, installmentValue: 300 });
    expect(payload.split).toEqual([
      { walletId: 'W-KEV', fixedValue: 124.17 },
      { walletId: 'W-COR', fixedValue: 92.19 },
      { walletId: 'W-ADM', fixedValue: 44.52 },
    ]);
    expect(db.splitLog.map((r) => r[2])).toEqual(['entry', 'balance']);
  });

  it('Asaas recusa o split na entrada: reemite sem split, entrada criada e fica para revisão', async () => {
    asaas.create
      .mockResolvedValueOnce({ kind: 'rejected', status: 400, body: {}, error: 'walletId inválido' })
      .mockResolvedValueOnce({ kind: 'created', status: 200, body: { id: 'pay_entry', status: 'PENDING', value: 300, dueDate: '2026-12-22', invoiceUrl: 'https://inv/e', bankSlipUrl: 'https://slip/e' } });
    const r = await createBoletoEntryForQuote({
      cotacao: { id: COTACAO, client_id: 'cli_1', partner_id: 'par_1', product_id: 'prod_1', corretora_id: 'c1' },
      clientData: { tipo: '300k', ...SNAPSHOT }, customerId: 'cus_1',
      terms: { contractTotal: 1200, installmentValue: 300, totalPayments: 4, hasEmbeddedCharges: true },
      entryDueDate: '2026-12-22', description: 'x', premioFinal: 1100, splitContext: ctx,
    });
    expect(r.ok).toBe(true);
    expect(asaas.create).toHaveBeenCalledTimes(2);
    expect(asaas.create.mock.calls[1][0]).not.toHaveProperty('split');
    expect(db.splitLog[0].slice(3, 5)).toEqual(['pendente_revisao', 'split_recusado']);
  });
});
