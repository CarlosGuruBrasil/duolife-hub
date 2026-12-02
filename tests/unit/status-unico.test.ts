import { describe, it, expect } from 'vitest';
import { STATUS_UNICO, coberturaCurta, statusDaCotacao } from '@/lib/status-unico';

describe('status único', () => {
  it('cobre as 9 regras da matriz com 8 selos', () => {
    expect(Object.keys(STATUS_UNICO)).toHaveLength(9);
    expect(new Set(Object.values(STATUS_UNICO).map((s) => s.label)).size).toBe(8);
  });
  it('rascunho nunca aparece como falta assinatura', () => {
    expect(statusDaCotacao('NEGOCIACAO_PENDENTE_ASSINATURA', 'rascunho').label).toBe('Rascunho');
    expect(statusDaCotacao('NEGOCIACAO_PENDENTE_ASSINATURA', 'contrato_gerado').label).toBe('Falta assinatura');
  });
  it('abrevia a cobertura', () => {
    expect(coberturaCurta(100000)).toBe('R$ 100 mil');
    expect(coberturaCurta('1000000')).toBe('R$ 1 milhão');
    expect(coberturaCurta(1500000)).toBe('R$ 1,5 milhão');
    expect(coberturaCurta(3000000)).toBe('R$ 3 milhões');
    expect(coberturaCurta(null)).toBe('');
  });
});
