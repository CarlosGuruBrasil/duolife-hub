import { describe, it, expect } from 'vitest';
import { buildSplitChargeView, expandInstallmentGroups } from '@/lib/split/sale-summary';

const SPLIT = [
  { walletId: 'W-KEV', fixedValue: 165.56 },
  { walletId: 'W-COR', fixedValue: 122.92 },
  { walletId: 'W-ADM', fixedValue: 59.36 },
];
const LABELS = new Map([['W-KEV', 'KEV'], ['W-COR', 'Corretora da venda'], ['W-ADM', 'Net4Life Adm']]);
const base = { paymentId: 'pay_1', installmentNumber: 1, dueDate: '2026-12-28', amount: 400, installmentStatus: 'pending', outcome: 'aplicado' as const, reason: null, split: SPLIT, webhookEvents: [] as string[] };

describe('buildSplitChargeView', () => {
  it('lista cada destino com rótulo e valor e calcula o que fica na Duolife (antes da taxa)', () => {
    const v = buildSplitChargeView(base, LABELS);
    expect(v.destinos).toEqual([
      { walletId: 'W-KEV', label: 'KEV', valor: 165.56 },
      { walletId: 'W-COR', label: 'Corretora da venda', valor: 122.92 },
      { walletId: 'W-ADM', label: 'Net4Life Adm', valor: 59.36 },
    ]);
    expect(v.duolifeFica).toBe(52.16);
  });

  it('cobrança em aberto: repasse pendente', () => {
    expect(buildSplitChargeView(base, LABELS).repasse).toBe('pendente');
  });

  it('paga sem evento de split ainda: aguardando repasse', () => {
    expect(buildSplitChargeView({ ...base, installmentStatus: 'received' }, LABELS).repasse).toBe('aguardando');
  });

  it('um evento PAYMENT_SPLIT_DONE por destino: repasse feito', () => {
    const v = buildSplitChargeView({ ...base, installmentStatus: 'received', webhookEvents: ['PAYMENT_SPLIT_DONE', 'PAYMENT_SPLIT_DONE', 'PAYMENT_SPLIT_DONE'] }, LABELS);
    expect(v.repasse).toBe('feito');
  });

  it('evento de split que não é DONE: revisão', () => {
    const v = buildSplitChargeView({ ...base, installmentStatus: 'received', webhookEvents: ['PAYMENT_SPLIT_DONE', 'PAYMENT_SPLIT_CANCELLED'] }, LABELS);
    expect(v.repasse).toBe('revisao');
  });

  it('cobrança sem split ou recusada não tem destinos e carrega o motivo', () => {
    const v = buildSplitChargeView({ ...base, outcome: 'pendente_revisao', reason: 'split_recusado', split: null }, LABELS);
    expect(v.destinos).toEqual([]);
    expect(v.duolifeFica).toBeNull();
    expect(v.repasse).toBe('sem_split');
    expect(v.reason).toBe('split_recusado');
  });

  it('carteira sem rótulo conhecido mostra o início do walletId', () => {
    const v = buildSplitChargeView({ ...base, split: [{ walletId: '12345678-aaaa-bbbb-cccc-ddddeeeeffff', fixedValue: 10 }] }, LABELS);
    expect(v.destinos[0].label).toBe('Carteira 12345678…');
  });

  it('valor da cobrança desconhecido (parcela não encontrada): não inventa o que fica na Duolife', () => {
    const v = buildSplitChargeView({ ...base, amount: 0 }, LABELS);
    expect(v.destinos).toHaveLength(3);
    expect(v.duolifeFica).toBeNull();
  });
});

describe('expandInstallmentGroups', () => {
  const inst = (pay: string, n: number, grp: string | null) => ({ external_payment_id: pay, installment_number: n, due_date: null, amount: '400.00', status: 'pending', external_installment_id: grp });

  it('uma emissão parcelada vira uma linha por parcela do grupo, todas com o mesmo log', () => {
    const out = expandInstallmentGroups(['pay_1'], [inst('pay_1', 1, 'g'), inst('pay_2', 2, 'g'), inst('pay_3', 3, 'g'), inst('pay_x', 1, 'outro')]);
    expect(out).toEqual([
      { paymentId: 'pay_1', sourcePaymentId: 'pay_1' },
      { paymentId: 'pay_2', sourcePaymentId: 'pay_1' },
      { paymentId: 'pay_3', sourcePaymentId: 'pay_1' },
    ]);
  });

  it('cobrança avulsa (sem grupo) fica como está', () => {
    expect(expandInstallmentGroups(['pay_1'], [inst('pay_1', 1, null)])).toEqual([{ paymentId: 'pay_1', sourcePaymentId: 'pay_1' }]);
  });

  it('parcela que tem log próprio não é duplicada pelo grupo', () => {
    const out = expandInstallmentGroups(['pay_1', 'pay_2'], [inst('pay_1', 1, 'g'), inst('pay_2', 2, 'g')]);
    expect(out).toEqual([
      { paymentId: 'pay_1', sourcePaymentId: 'pay_1' },
      { paymentId: 'pay_2', sourcePaymentId: 'pay_2' },
    ]);
  });
});
