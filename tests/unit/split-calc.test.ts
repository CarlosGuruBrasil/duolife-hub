import { describe, it, expect } from 'vitest';
import { computeSplit, type ResolvedDestination } from '@/lib/split/calc';

// Parcela de R$ 1.200,00 da tabela RC Advogados (à vista, 0% de desconto).
const dist = { kev: 496.68, broker: 368.76, estipulante: 156.48, adm: 178.08 };
const destinations: Record<string, ResolvedDestination> = {
  kev: { kind: 'wallet', walletId: 'W-KEV' },
  broker: { kind: 'sale_corretora', walletId: 'W-COR' },
  adm: { kind: 'wallet', walletId: 'W-ADM' },
  estipulante: { kind: 'issuer', walletId: null },
};
const base = { distributionPerInstallment: dist, installmentValue: 1200, chargeAmount: 1200, destinations, estimatedFee: 3 };

describe('computeSplit', () => {
  it('(a) cobrança igual à parcela repassa os valores da tabela e deixa o resto na conta emissora', () => {
    expect(computeSplit(base)).toEqual({
      apply: true,
      split: [
        { walletId: 'W-KEV', fixedValue: 496.68 },
        { walletId: 'W-COR', fixedValue: 368.76 },
        { walletId: 'W-ADM', fixedValue: 178.08 },
      ],
      remainder: 156.48,
    });
  });

  it('(b) entrada com resíduo de centavos é proporcional ao valor da cobrança e fecha em centavos', () => {
    const r = computeSplit({ ...base, chargeAmount: 1200.02 });
    expect(r).toEqual({
      apply: true,
      split: [
        { walletId: 'W-KEV', fixedValue: 496.69 },
        { walletId: 'W-COR', fixedValue: 368.77 },
        { walletId: 'W-ADM', fixedValue: 178.08 },
      ],
      remainder: 156.48,
    });
  });

  it('(c) a mesma carteira em dois destinos vira uma única entrada somada', () => {
    const r = computeSplit({
      ...base,
      destinations: { ...destinations, adm: { kind: 'wallet', walletId: 'W-COR' } },
    });
    expect(r).toEqual({
      apply: true,
      split: [
        { walletId: 'W-KEV', fixedValue: 496.68 },
        { walletId: 'W-COR', fixedValue: 546.84 },
      ],
      remainder: 156.48,
    });
  });

  it('(d) destino sem carteira não reparte só uma parte: sem_carteira', () => {
    const r = computeSplit({ ...base, destinations: { ...destinations, broker: { kind: 'sale_corretora', walletId: null } } });
    expect(r).toEqual({ apply: false, reason: 'sem_carteira' });
  });

  it('(e) sobra menor que a taxa estimada: nao_cobre_taxa', () => {
    expect(computeSplit({ ...base, estimatedFee: 200 })).toEqual({ apply: false, reason: 'nao_cobre_taxa' });
  });

  it('(f) soma dos repasses maior que a cobrança: distribuicao_excede_parcela', () => {
    const r = computeSplit({ ...base, distributionPerInstallment: { kev: 900, broker: 400, estipulante: 0, adm: 0 } });
    expect(r).toEqual({ apply: false, reason: 'distribuicao_excede_parcela' });
  });

  it('(g) tudo na conta emissora: sem_beneficiarios', () => {
    const allIssuer: Record<string, ResolvedDestination> = {
      kev: { kind: 'issuer', walletId: null },
      broker: { kind: 'issuer', walletId: null },
      estipulante: { kind: 'issuer', walletId: null },
      adm: { kind: 'issuer', walletId: null },
    };
    expect(computeSplit({ ...base, destinations: allIssuer })).toEqual({ apply: false, reason: 'sem_beneficiarios' });
  });

  it('(h) beneficiário da tabela sem destino configurado: beneficiario_sem_destino', () => {
    const r = computeSplit({ ...base, distributionPerInstallment: { ...dist, parceiro_x: 50 } });
    expect(r).toEqual({ apply: false, reason: 'beneficiario_sem_destino' });
  });

  it('beneficiário com valor zero não exige destino', () => {
    const r = computeSplit({ ...base, distributionPerInstallment: { ...dist, parceiro_x: 0 } });
    expect(r.apply).toBe(true);
  });
});
