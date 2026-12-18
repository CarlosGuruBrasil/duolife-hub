import { describe, it, expect } from 'vitest';
import { computePrice, type PriceRateRow } from '@/lib/price-engine';
import fixture from '../fixtures/rc-adv-planilha-oficial.json';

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
// A distribuição não é arredondada (decisão D-B): confere a 2 casas contra os valores exibidos na planilha.
const expectDist = (got: Record<string, number>, want: Record<string, number>) => {
  expect(Object.keys(got).sort()).toEqual(Object.keys(want).sort());
  for (const k of Object.keys(want)) expect(got[k]).toBeCloseTo(want[k], 2);
};

describe('price-engine (golden da planilha)', () => {
  it('300k à vista 0%', () => {
    const r = computePrice({ ...base, listPrice: 1200, discountPct: 0, installments: 1, rates: r0 });
    expectDist(r.distributionPerInstallment, { insurer: 496.68, broker: 368.76, estipulante: 156.48, adm: 178.08 });
  });
  it('300k 2x/3x/4x 0%: mesma taxa da parcela', () => {
    const r = computePrice({ ...base, listPrice: 1200, discountPct: 0, installments: 3, interestMonth: 0, rates: r0 });
    expect(r.installmentValue).toBe(400);
    expectDist(r.distributionPerInstallment, { insurer: 165.56, broker: 122.92, estipulante: 52.16, adm: 59.36 });
  });
  it('300k 6x 0% (PMT 2%)', () => {
    const r = computePrice({ ...base, listPrice: 1200, discountPct: 0, installments: 6, rates: r0 });
    expect(r.installmentValue).toBe(214.23);
    expectDist(r.distributionPerInstallment, { insurer: 82.67, broker: 61.46, estipulante: 40.15, adm: 29.95 });
  });
  it('3mi 6x 0%', () => {
    const r = computePrice({ ...base, listPrice: 4336.67, discountPct: 0, installments: 6, rates: r0 });
    expect(r.installmentValue).toBe(774.21);
    expectDist(r.distributionPerInstallment, { insurer: 298.77, broker: 222.12, estipulante: 145.09, adm: 108.23 });
  });
  it('300k 6x 20%', () => {
    const r = computePrice({ ...base, listPrice: 1200, discountPct: 20, installments: 6, rates: r20 });
    expect(r.installmentValue).toBe(171.38);
    expectDist(r.distributionPerInstallment, { insurer: 82.67, broker: 41.71, estipulante: 25.83, adm: 21.17 });
  });
  it('300k à vista 30%: preço 840', () => {
    const r = computePrice({ ...base, listPrice: 1200, discountPct: 30, installments: 1, rates: r30 });
    expect(r.price).toBe(840);
    expect(r.distributionPerInstallment.broker).toBeCloseTo(172.12, 2);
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

// Planilha oficial (corrigida): 5 faixas x 7 planos x parcelamentos, valores lidos das células.
const kevParties = [
  { code: 'kev', method: 'pct_of_price' as const }, { code: 'broker', method: 'pct_of_price' as const },
  { code: 'estipulante', method: 'pct_of_price' as const }, { code: 'adm', method: 'residual' as const },
];
type RateSet = { kev: number; broker: number; estipulante: number };
const ratesFor = (d: number): PriceRateRow[] => {
  const t = (fixture.rates as Record<string, { from1: RateSet; from5: RateSet }>)[String(d)];
  return (['from1', 'from5'] as const).flatMap((k) => (['kev', 'broker', 'estipulante'] as const)
    .map((party) => ({ party, fromInstallments: k === 'from1' ? 1 : 5, rate: t[k][party] })));
};
const official = { iofRate: fixture.iofRate, interestMonth: fixture.interestMonth, interestFromInstallments: 5, parties: kevParties, allowedInstallments: [1, 2, 3, 4, 6], maxInstallments: 6 };
const listOf = (plan: string) => (fixture.listPrices as Record<string, number>)[plan];

describe('planilha oficial RC Advogados', () => {
  it('o fixture tem 155 casos (5 faixas x (6 planos x 5 parcelamentos + 100k à vista))', () => {
    expect(fixture.cases).toHaveLength(155);
  });

  it.each(fixture.cases)('faixa $discount% plano $plan em $n parcela(s) = planilha', (c) => {
    const r = computePrice({ ...official, listPrice: listOf(c.plan), discountPct: c.discount, installments: c.n,
      rates: ratesFor(c.discount), maxInstallments: c.plan === '100k' ? 1 : 6 });
    expect(r.price).toBe(c.price);
    // Em 2x-4x a planilha divide sem arredondar (ex.: 1mi em 3x = 677,776667); o valor cobrado é o da exibição, em centavos.
    // Em 1x e 6x a parcela é exata. A distribuição, calculada sobre o valor cobrado, difere da célula em menos de 1 centavo.
    const dividido = c.n >= 2 && c.n <= 4;
    const tolInst = dividido ? 0.005 + 1e-9 : 1e-9;
    const tolDist = dividido ? 0.005 : 1e-6;
    expect(Math.abs(r.installmentValue - c.installment)).toBeLessThanOrEqual(tolInst);
    for (const k of ['kev', 'broker', 'estipulante', 'adm'] as const)
      expect(Math.abs(r.distributionPerInstallment[k] - c[k]), k).toBeLessThanOrEqual(tolDist);
    const soma = Object.values(r.distributionPerInstallment).reduce((a, b) => a + b, 0);
    expect(soma).toBeCloseTo(r.installmentValue, 9);
  });

  it('300k a 40%: 2x de 360,00 e KEV à vista 496,008 sem arredondar', () => {
    const r2 = computePrice({ ...official, listPrice: 1200, discountPct: 40, installments: 2, rates: ratesFor(40) });
    expect(r2.installmentValue).toBe(360);
    const r1 = computePrice({ ...official, listPrice: 1200, discountPct: 40, installments: 1, rates: ratesFor(40) });
    expect(r1.distributionPerInstallment.kev).toBe(496.008);
  });

  it('percentuais do fixture são consistentes: somam 100% e 2x-4x repetem o à vista', () => {
    for (const [d, t] of Object.entries(fixture.rates as Record<string, { from1: RateSet; from5: RateSet }>)) {
      for (const k of ['from1', 'from5'] as const) {
        const soma = t[k].kev + t[k].broker + t[k].estipulante;
        expect(soma, `faixa ${d} ${k}`).toBeLessThan(1);
      }
    }
    for (const d of [0, 10, 20, 30, 40]) {
      const um = fixture.cases.filter((c) => c.discount === d && c.plan === '300k' && c.n === 1)[0];
      for (const n of [2, 3, 4]) {
        const c = fixture.cases.find((x) => x.discount === d && x.plan === '300k' && x.n === n)!;
        expect(c.kev / c.installment, `faixa ${d} ${n}x kev`).toBeCloseTo(um.kev / um.installment, 4);
        expect(c.broker / c.installment, `faixa ${d} ${n}x broker`).toBeCloseTo(um.broker / um.installment, 4);
        expect(c.estipulante / c.installment, `faixa ${d} ${n}x estipulante`).toBeCloseTo(um.estipulante / um.installment, 4);
      }
    }
  });

  it('lança: 100k em 2x (maxInstallments 1)', () => {
    expect(() => computePrice({ ...official, maxInstallments: 1, listPrice: 516.67, discountPct: 40, installments: 2, rates: ratesFor(40) }))
      .toThrow('parcelamento não permitido');
  });
  it('lança: 5x (fora de allowedInstallments)', () => {
    expect(() => computePrice({ ...official, listPrice: 1200, discountPct: 40, installments: 5, rates: ratesFor(40) }))
      .toThrow('parcelamento não permitido');
  });
  it('lança: faixa cujas taxas somam mais de 100%', () => {
    const rates = ratesFor(40).map((r) => ({ ...r, rate: 0.5 }));
    expect(() => computePrice({ ...official, listPrice: 1200, discountPct: 40, installments: 1, rates })).toThrow('distribuição excede a parcela');
  });
});

describe('arredondamento half-up decimal (achado da revisão)', () => {
  const base = { discountPct: 30, installments: 1 as const, rates: ratesFor(30) };
  it('100,35 com 30% de desconto = 70,25 (70,245 arredonda para cima)', () => {
    expect(computePrice({ ...official, ...base, listPrice: 100.35 }).price).toBe(70.25);
  });
  it('100,55 com 30% de desconto = 70,39 (70,385 arredonda para cima)', () => {
    expect(computePrice({ ...official, ...base, listPrice: 100.55 }).price).toBe(70.39);
  });
  it('concorda com o half-up exato em centavos para preços de R$ 100 a R$ 1.000 e todas as faixas', () => {
    for (let c = 10000; c <= 100000; c += 7) for (const d of [10, 20, 30, 40]) {
      const exato = Math.floor((c * (100 - d) + 50) / 100) / 100; // inteiros: c em centavos × (100−d), half-up exato
      expect(computePrice({ ...official, ...base, discountPct: d, rates: ratesFor(d), listPrice: c / 100 }).price).toBe(exato);
    }
  });
});
