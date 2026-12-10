import { describe, it, expect } from 'vitest';
import { computePrice, type PriceRateRow } from '@/lib/price-engine';

// Valores conferidos contra a planilha "RC ADV NOVA DUOLIFE_DESCONTOS" (RC Advogados, plano 300k e 3mi).
const parties = [
  { code: 'insurer', method: 'pct_of_price' as const }, { code: 'broker', method: 'pct_of_price' as const },
  { code: 'estipulante', method: 'pct_of_price' as const }, { code: 'adm', method: 'residual' as const },
];
const rates = (a: number, b: number, c: number, a6: number, b6: number, c6: number): PriceRateRow[] => [
  { party: 'insurer', fromInstallments: 1, rate: a }, { party: 'broker', fromInstallments: 1, rate: b }, { party: 'estipulante', fromInstallments: 1, rate: c },
  { party: 'insurer', fromInstallments: 5, rate: a6 }, { party: 'broker', fromInstallments: 5, rate: b6 }, { party: 'estipulante', fromInstallments: 5, rate: c6 },
];
const base = { iofRate: 0.0738, interestMonth: 0.02, parties };
const r0 = rates(.4139, .3073, .1304, .3859, .2869, .1874);
const r20 = rates(.5167, .2608, .0931, .4824, .2434, .1507);
const r30 = rates(.5908, .2049, .0838, .5513, .1913, .1417);

describe('price-engine (golden da planilha)', () => {
  it('300k à vista 0%', () => {
    const r = computePrice({ ...base, listPrice: 1200, discountPct: 0, installments: 1, rates: r0 });
    expect(r.distributionPerInstallment).toEqual({ insurer: 496.68, broker: 368.76, estipulante: 156.48, adm: 178.08 });
  });
  it('300k 2x/3x/4x 0%: mesma taxa da parcela', () => {
    const r = computePrice({ ...base, listPrice: 1200, discountPct: 0, installments: 3, interestMonth: 0, rates: r0 });
    expect(r.installmentValue).toBe(400);
    expect(r.distributionPerInstallment).toEqual({ insurer: 165.56, broker: 122.92, estipulante: 52.16, adm: 59.36 });
  });
  it('300k 6x 0% (PMT 2%)', () => {
    const r = computePrice({ ...base, listPrice: 1200, discountPct: 0, installments: 6, rates: r0 });
    expect(r.installmentValue).toBe(214.23);
    expect(r.distributionPerInstallment).toEqual({ insurer: 82.67, broker: 61.46, estipulante: 40.15, adm: 29.95 });
  });
  it('3mi 6x 0%', () => {
    const r = computePrice({ ...base, listPrice: 4336.67, discountPct: 0, installments: 6, rates: r0 });
    expect(r.installmentValue).toBe(774.21);
    expect(r.distributionPerInstallment).toEqual({ insurer: 298.77, broker: 222.12, estipulante: 145.09, adm: 108.23 });
  });
  it('300k 6x 20%', () => {
    const r = computePrice({ ...base, listPrice: 1200, discountPct: 20, installments: 6, rates: r20 });
    expect(r.installmentValue).toBe(171.38);
    expect(r.distributionPerInstallment).toEqual({ insurer: 82.67, broker: 41.71, estipulante: 25.83, adm: 21.17 });
  });
  it('300k à vista 30%: preço 840', () => {
    const r = computePrice({ ...base, listPrice: 1200, discountPct: 30, installments: 1, rates: r30 });
    expect(r.price).toBe(840);
    expect(r.distributionPerInstallment.broker).toBe(172.12);
  });
  it('campanha sem juros é promoção (interestMonth 0), não altera o valor de tabela', () => {
    const r = computePrice({ ...base, listPrice: 1200, discountPct: 0, installments: 6, interestMonth: 0, rates: r0 });
    expect(r.installmentValue).toBe(200);
    expect(r.total).toBe(1200);
  });
  it('a soma da distribuição fecha na parcela', () => {
    const r = computePrice({ ...base, listPrice: 1200, discountPct: 20, installments: 6, rates: r20 });
    expect(Object.values(r.distributionPerInstallment).reduce((a, b) => a + b, 0)).toBeCloseTo(r.installmentValue, 2);
  });
});
