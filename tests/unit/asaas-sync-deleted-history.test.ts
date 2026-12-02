import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mock do cliente SQL: registra cada query e responde conforme o texto.
// ---------------------------------------------------------------------------
type Recorded = { text: string; values: unknown[] };
const queries: Recorded[] = [];

const db = {
  cotacao: null as Record<string, unknown> | null,
  order: null as Record<string, unknown> | null,
  installments: [] as Record<string, unknown>[],
};

vi.mock('@/lib/pg', () => {
  const sql: any = (first: unknown, ...values: unknown[]) => {
    // sql([...]) — lista de valores para IN (...)
    if (Array.isArray(first) && !('raw' in (first as object))) {
      return { __list: first };
    }
    const text = (first as TemplateStringsArray).join('?');
    queries.push({ text, values });
    if (/FROM cotacoes\s+WHERE id =/.test(text)) return Promise.resolve(db.cotacao ? [db.cotacao] : []);
    if (/FROM payment_orders\s+WHERE cotacao_id =/.test(text)) return Promise.resolve(db.order ? [db.order] : []);
    if (/FROM payment_installments\s+WHERE cotacao_id =/.test(text) && /^\s*SELECT/.test(text)) {
      return Promise.resolve(db.installments);
    }
    if (/RETURNING id/.test(text)) return Promise.resolve([{ id: 'order-new' }]);
    return Promise.resolve([]);
  };
  sql.unsafe = (text: string) => ({ __unsafe: text });
  sql.begin = async (fn: (tx: unknown) => unknown) => fn(sql);
  return { sql };
});

const charges = { list: [] as Record<string, unknown>[] };

vi.mock('@/lib/asaas-charges', () => ({
  listAsaasInstallmentPayments: vi.fn(async () => ({ ok: true, charges: charges.list })),
  getAsaasPayment: vi.fn(async () => ({ ok: false })),
  listAsaasChargesForClient: vi.fn(async () => ({ ok: true, charges: [] })),
}));
vi.mock('@/lib/insurance-ops', () => ({ ensureSaleForPaidQuote: vi.fn(async () => ({ created: false })) }));
vi.mock('@/lib/triggers/dispatcher', () => ({ dispatchDomainEvent: vi.fn() }));
vi.mock('@/lib/asaas-service', () => ({ generateAsaasPaymentForQuote: vi.fn() }));

import { reconcileAsaasForQuote } from '@/lib/asaas-sync';

function charge(id: string, n: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    installment: 'inst_1',
    installmentNumber: n,
    status: 'PENDING',
    billingType: 'BOLETO',
    value: 500,
    netValue: 490,
    dueDate: '2026-12-10',
    dateCreated: '2026-11-01',
    customer: 'cus_1',
    deleted: false,
    ...extra,
  };
}

const upsertFor = (paymentId: string) =>
  queries.find((q) => q.text.includes('INSERT INTO payment_installments') && q.values.includes(paymentId));

const orderUpdate = () => queries.find((q) => /UPDATE payment_orders\s+SET\s+status =/.test(q.text));

describe('Sincronização Asaas — cobranças removidas viram histórico', () => {
  beforeEach(() => {
    queries.length = 0;
    db.cotacao = {
      id: 'cot_1',
      client_id: null,
      partner_id: 'p1',
      product_id: 'prod1',
      client_name: 'Cliente Teste',
      client_cpf_cnpj: '00000000000',
      importancia_segurada: 100000,
      premio_final: 1000,
      premio_calculado: 1000,
      status: 'pagamento_gerado',
      client_data: { externalInstallmentId: 'inst_1' },
      created_at: '2026-10-01T00:00:00Z',
    };
    db.order = {
      id: 'order_1',
      status: 'pending',
      provider_customer_id: 'cus_1',
      external_payment_id: 'pay_1',
      external_installment_id: 'inst_1',
      billing_type: 'BOLETO',
      amount_total: 1000,
      installment_count: 2,
      paid_installments: 0,
      due_date: '2026-12-10',
    };
    db.installments = [
      { id: 'i1', external_payment_id: 'pay_1', external_installment_id: 'inst_1', status: 'pending', installment_number: 1, due_date: '2026-12-10', paid_at: null },
      { id: 'i2', external_payment_id: 'pay_2', external_installment_id: 'inst_1', status: 'pending', installment_number: 2, due_date: '2027-01-10', paid_at: null },
      { id: 'i_old', external_payment_id: 'pay_old', external_installment_id: null, status: 'pending', installment_number: 1, due_date: '2026-11-10', paid_at: null },
    ];
  });

  it('nunca executa DELETE em parcelas e marca as que sumiram do Asaas como deleted', async () => {
    charges.list = [charge('pay_1', 1), charge('pay_2', 2)];

    const res = await reconcileAsaasForQuote('cot_1', { skipNotifications: true });
    expect(res.ok).toBe(true);

    expect(queries.some((q) => /DELETE FROM payment_installments/.test(q.text))).toBe(false);

    const softDeletes = queries.filter((q) => /UPDATE payment_installments\s+SET status =/.test(q.text));
    expect(softDeletes.length).toBeGreaterThan(0);
    for (const q of softDeletes) {
      expect(q.values[0]).toBe('deleted');
      // Só parcelas não pagas são marcadas
      expect(q.text).toContain('paid_at IS NULL');
    }
  });

  it('grava cobrança com deleted=true no Asaas como status deleted e não a conta como ativa', async () => {
    charges.list = [charge('pay_1', 1), charge('pay_2', 2, { deleted: true })];

    await reconcileAsaasForQuote('cot_1', { skipNotifications: true });

    const deletedUpsert = upsertFor('pay_2');
    expect(deletedUpsert).toBeDefined();
    expect(deletedUpsert!.values).toContain('deleted');
    expect(deletedUpsert!.values).not.toContain('pending');

    const activeUpsert = upsertFor('pay_1');
    expect(activeUpsert!.values).toContain('pending');

    const upd = orderUpdate();
    expect(upd).toBeDefined();
    // Uma cobrança ativa restante: pedido segue pendente (não cancelado, não quitado)
    expect(upd!.values[0]).toBe('pending');
  });

  it('marca o pedido como cancelled quando todas as cobranças foram removidas e nenhuma foi paga', async () => {
    charges.list = [charge('pay_1', 1, { deleted: true }), charge('pay_2', 2, { deleted: true })];

    await reconcileAsaasForQuote('cot_1', { skipNotifications: true });

    expect(upsertFor('pay_1')!.values).toContain('deleted');
    expect(upsertFor('pay_2')!.values).toContain('deleted');
    expect(orderUpdate()!.values[0]).toBe('cancelled');
    expect(queries.some((q) => /DELETE FROM payment_installments/.test(q.text))).toBe(false);
  });

  it('preserva o status pago local se o Asaas reportar a cobrança como removida', async () => {
    charges.list = [charge('pay_1', 1, { deleted: true })];

    await reconcileAsaasForQuote('cot_1', { skipNotifications: true });

    const upsert = upsertFor('pay_1')!;
    expect(upsert.text).toContain('payment_installments.paid_at IS NOT NULL');
    expect(upsert.text).toContain('THEN payment_installments.status');
  });
});
