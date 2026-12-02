import { describe, it, expect } from 'vitest';
import { buildEntryBalanceSummary } from '@/lib/billing-v2/entry-summary';

const schedule = [
  { sequence: 1, role: 'entry', amount: '240.00', due_date: '2026-12-03' },
  { sequence: 2, role: 'balance', amount: '240.00', due_date: '2027-01-03' },
  { sequence: 3, role: 'balance', amount: '240.00', due_date: '2027-02-03' },
];

describe('resumo entrada + saldo (card de pagamento)', () => {
  it('modelo v2: entrada, quantidade e valor do saldo e total do contrato', () => {
    expect(buildEntryBalanceSummary({ billingModel: 'boleto_entry_balance_v2', scheduleItems: schedule })).toEqual({
      entryAmount: 240,
      entryDueDate: '2026-12-03',
      balanceCount: 2,
      balanceInstallmentValue: 240,
      balanceUniform: true,
      contractTotal: 720,
    });
  });

  it('resíduo de centavos na entrada: saldo continua uniforme', () => {
    const s = buildEntryBalanceSummary({
      billingModel: 'boleto_entry_balance_v2',
      scheduleItems: [
        { sequence: 1, role: 'entry', amount: 333.34, due_date: '2026-12-03' },
        { sequence: 2, role: 'balance', amount: 333.33, due_date: '2027-01-03' },
        { sequence: 3, role: 'balance', amount: 333.33, due_date: '2027-02-03' },
      ],
    });
    expect(s).toMatchObject({ entryAmount: 333.34, balanceCount: 2, balanceInstallmentValue: 333.33, balanceUniform: true, contractTotal: 1000 });
  });

  it('saldo com valores diferentes: sinaliza não uniforme', () => {
    const s = buildEntryBalanceSummary({
      billingModel: 'boleto_entry_balance_v2',
      scheduleItems: [
        { sequence: 1, role: 'entry', amount: 100, due_date: '2026-12-03' },
        { sequence: 2, role: 'balance', amount: 200, due_date: '2027-01-03' },
        { sequence: 3, role: 'balance', amount: 300, due_date: '2027-02-03' },
      ],
    });
    expect(s?.balanceUniform).toBe(false);
  });

  it('modelo legado ou sem cronograma: não há resumo', () => {
    expect(buildEntryBalanceSummary({ billingModel: 'legacy', scheduleItems: schedule })).toBeNull();
    expect(buildEntryBalanceSummary({ billingModel: null, scheduleItems: [] })).toBeNull();
    expect(buildEntryBalanceSummary({ billingModel: 'boleto_entry_balance_v2', scheduleItems: [] })).toBeNull();
  });
});
