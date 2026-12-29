import { describe, it, expect } from 'vitest';
import { parsePriceTableInput } from '@/lib/price-table-input';

// Corpo do PUT da tela de tabela de preços (carga da planilha oficial como referência).
const valid = () => ({
  tableId: 't1', name: 'RC Advogados', iofRate: 0.0738, interestMonth: 0.02, interestFromInstallments: 5, interestParty: 'adm',
  maxInstallments: 6, allowedInstallments: [1, 2, 3, 4, 6],
  parties: [
    { code: 'kev', label: 'KEV', method: 'pct_of_price', payeeKind: 'insurer' },
    { code: 'broker', label: 'Corretor', method: 'pct_of_price', payeeKind: 'sale_corretora' },
    { code: 'estipulante', label: 'Estipulante', method: 'pct_of_price', payeeKind: 'company' },
    { code: 'adm', label: 'ADM (resto)', method: 'residual', payeeKind: 'company' },
  ],
  plans: [{ code: '300k', groupCode: null, name: 'Plano 300 Mil', coverage: 300000, deductible: 3000, listPrice: 1200, maxInstallments: null }],
  tiers: [
    { discountPct: 0, rates: [
      { party: 'kev', from: 1, rate: 0.4139 }, { party: 'broker', from: 1, rate: 0.3073 }, { party: 'estipulante', from: 1, rate: 0.1304 },
      { party: 'kev', from: 5, rate: 0.3859 }, { party: 'broker', from: 5, rate: 0.2869 }, { party: 'estipulante', from: 5, rate: 0.1874 }] },
    { discountPct: 40, rates: [
      { party: 'kev', from: 1, rate: 0.6889 }, { party: 'broker', from: 1, rate: 0.1397 }, { party: 'estipulante', from: 1, rate: 0.0652 },
      { party: 'kev', from: 5, rate: 0.6431 }, { party: 'broker', from: 5, rate: 0.1304 }, { party: 'estipulante', from: 5, rate: 0.1213 }] },
  ],
});
const err = (mut: (b: ReturnType<typeof valid>) => void) => {
  const b = valid(); mut(b); const r = parsePriceTableInput(b);
  return r.ok ? null : r.error;
};

describe('parsePriceTableInput', () => {
  it('aceita o payload da planilha oficial sem alterar valores', () => {
    const r = parsePriceTableInput(valid());
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.allowedInstallments).toEqual([1, 2, 3, 4, 6]);
      expect(r.data.interestFromInstallments).toBe(5);
      expect(r.data.tiers[1].rates[0].rate).toBe(0.6889);
      expect(r.data.plans[0].listPrice).toBe(1200);
    }
  });
  it('recusa dois residuais', () => {
    expect(err((b) => { b.parties[0].method = 'residual'; })).toMatch(/resto/i);
  });
  it('recusa juros > 0 sem interestParty', () => {
    expect(err((b) => { b.interestParty = null as unknown as string; })).toMatch(/juros/i);
  });
  it('recusa faixa 45', () => { expect(err((b) => { b.tiers[1].discountPct = 45; })).not.toBeNull(); });
  it('recusa faixas repetidas', () => { expect(err((b) => { b.tiers[1].discountPct = 0; })).toMatch(/repetid/i); });
  it('recusa allowedInstallments com valor acima do máximo', () => {
    expect(err((b) => { b.allowedInstallments = [1, 7]; })).toMatch(/permitid|máxim/i);
  });
  it('recusa allowedInstallments repetido ou vazio', () => {
    expect(err((b) => { b.allowedInstallments = [1, 1]; })).not.toBeNull();
    expect(err((b) => { b.allowedInstallments = []; })).not.toBeNull();
  });
  it('recusa soma de taxas > 100% numa faixa', () => {
    expect(err((b) => { b.tiers[1].rates[0].rate = 0.9; })).toMatch(/100%/);
  });
  it('recusa 5x permitido com juros quando o conjunto das parcelas com juros só começa no 6x', () => {
    expect(err((b) => {
      b.allowedInstallments = [1, 5, 6];
      for (const t of b.tiers) t.rates = t.rates.map((r) => (r.from > 1 ? { ...r, from: 6 } : r));
    })).toMatch(/à vista em 5x|juros/i);
  });
  it('recusa juros com 6x permitido e faixa sem os percentuais das parcelas com juros', () => {
    expect(err((b) => { b.tiers[1].rates = b.tiers[1].rates.filter((r) => r.from === 1); })).toMatch(/juros|parcel/i);
  });
  it('recusa plano repetido e beneficiário repetido', () => {
    expect(err((b) => { b.plans.push({ ...b.plans[0] }); })).toMatch(/repetid/i);
    expect(err((b) => { b.parties[1].code = 'kev'; })).toMatch(/repetid/i);
  });
  it('aceita taxa com 4 casas e valor de tabela em centavos sem arredondar', () => {
    const r = parsePriceTableInput({ ...valid(), plans: [{ ...valid().plans[0], listPrice: 516.67 }] });
    expect(r.ok && r.data.plans[0].listPrice).toBe(516.67);
  });
});
