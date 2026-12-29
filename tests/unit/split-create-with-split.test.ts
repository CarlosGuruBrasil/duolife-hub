import { describe, it, expect, beforeEach, vi } from 'vitest';

const logRows = vi.hoisted(() => [] as any[][]);
const { mockSql } = vi.hoisted(() => {
  const fn: any = vi.fn(async (strings: TemplateStringsArray, ...v: any[]) => {
    const q = strings.join('?').replace(/\s+/g, ' ').trim().toLowerCase();
    if (q.startsWith('insert into asaas_split_log')) logRows.push(v);
    return [];
  });
  fn.json = (x: unknown) => x;
  return { mockSql: fn };
});
const create = vi.hoisted(() => vi.fn());
const confirm = vi.hoisted(() => vi.fn());
vi.mock('@/lib/pg', () => ({ sql: mockSql }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock('@/lib/billing-v2/asaas-client', () => ({ createAsaasPayment: (...a: any[]) => create(...a) }));
vi.mock('@/lib/split/wallets', () => ({ markWalletsConfirmed: (...a: any[]) => confirm(...a) }));

import { createPaymentWithSplit } from '@/lib/split/create-with-split';
import { recordSplitLog } from '@/lib/split/log';

const payload = { customer: 'cus_1', billingType: 'BOLETO', value: 1200, externalReference: 'q1' };
const SPLIT = [{ walletId: 'W-KEV', fixedValue: 496.68 }, { walletId: 'W-ADM', fixedValue: 178.08 }];
const withSplit = { apply: true as const, split: SPLIT, remainder: 525.24 };
const ctx = { cotacaoId: 'q1', billingRole: 'single' as const };
// ordem dos valores gravados: cotacaoId, asaasPaymentId, billingRole, status, reason, split(json), error
const created = { kind: 'created' as const, status: 200, body: { id: 'pay_1' } };

beforeEach(() => {
  logRows.length = 0;
  create.mockReset();
  confirm.mockReset().mockResolvedValue(undefined);
});

describe('createPaymentWithSplit', () => {
  it('desligado: cria o payload como está e não grava log', async () => {
    create.mockResolvedValue(created);
    const r = await createPaymentWithSplit(payload, { apply: false, reason: 'desligado' }, ctx);
    expect(r).toEqual(created);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0]).toEqual(payload);
    expect(logRows).toHaveLength(0);
  });

  it('sem_snapshot e tabela_sem_split também não gravam log', async () => {
    create.mockResolvedValue(created);
    await createPaymentWithSplit(payload, { apply: false, reason: 'sem_snapshot' }, ctx);
    await createPaymentWithSplit(payload, { apply: false, reason: 'tabela_sem_split' }, ctx);
    expect(logRows).toHaveLength(0);
  });

  it('apply:false com motivo relevante grava sem_split e cria sem split', async () => {
    create.mockResolvedValue(created);
    await createPaymentWithSplit(payload, { apply: false, reason: 'sem_carteira' }, ctx);
    expect(create.mock.calls[0][0]).toEqual(payload);
    expect(logRows).toHaveLength(1);
    expect(logRows[0].slice(0, 5)).toEqual(['q1', 'pay_1', 'single', 'sem_split', 'sem_carteira']);
  });

  it('created com split: payload leva split, log aplicado e carteiras confirmadas', async () => {
    create.mockResolvedValue(created);
    const r = await createPaymentWithSplit(payload, withSplit, ctx);
    expect(r).toEqual(created);
    expect(create.mock.calls[0][0]).toEqual({ ...payload, split: SPLIT });
    expect(logRows[0].slice(0, 4)).toEqual(['q1', 'pay_1', 'single', 'aplicado']);
    expect(confirm).toHaveBeenCalledWith(['W-KEV', 'W-ADM']);
  });

  it('rejected por carteira: reenvia SEM split uma vez, devolve created e grava pendente_revisao', async () => {
    create
      .mockResolvedValueOnce({ kind: 'rejected', status: 400, body: {}, error: 'A carteira informada (walletId) é inválida' })
      .mockResolvedValueOnce(created);
    const r = await createPaymentWithSplit(payload, withSplit, ctx);
    expect(r).toEqual(created);
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1][0]).toEqual(payload);
    expect(logRows).toHaveLength(1);
    expect(logRows[0].slice(0, 5)).toEqual(['q1', 'pay_1', 'single', 'pendente_revisao', 'split_recusado']);
    expect(String(logRows[0][6])).toContain('walletId');
    expect(confirm).not.toHaveBeenCalled();
  });

  it('rejected por cliente inválido: não reenvia', async () => {
    create.mockResolvedValue({ kind: 'rejected', status: 400, body: {}, error: 'Cliente inválido' });
    const r = await createPaymentWithSplit(payload, withSplit, ctx);
    expect(r.kind).toBe('rejected');
    expect(create).toHaveBeenCalledTimes(1);
    expect(logRows).toHaveLength(0);
  });

  it('unknown com split: uma única chamada e pendente_revisao resultado_incerto', async () => {
    create.mockResolvedValue({ kind: 'unknown', status: 0, error: 'timeout' });
    const r = await createPaymentWithSplit(payload, withSplit, ctx);
    expect(r.kind).toBe('unknown');
    expect(create).toHaveBeenCalledTimes(1);
    expect(logRows[0].slice(2, 5)).toEqual(['single', 'pendente_revisao', 'resultado_incerto']);
  });
});

describe('recordSplitLog', () => {
  it('nunca lança, mesmo com o banco fora', async () => {
    mockSql.mockRejectedValueOnce(new Error('db fora'));
    await expect(recordSplitLog({ cotacaoId: 'q1', billingRole: 'single', status: 'aplicado' })).resolves.toBeUndefined();
  });
});
