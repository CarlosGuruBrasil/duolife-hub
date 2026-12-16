import { describe, expect, it } from 'vitest';
import { brDigitadoParaIso, isoParaBr, mascaraDataBr } from '@/lib/date-filters';

describe('campo de data dd/mm/aaaa', () => {
  it('mostra a data ISO em dd/mm/aaaa', () => {
    expect(isoParaBr('2026-11-01')).toBe('01/11/2026');
    expect(isoParaBr('2026-11-01T12:00:00')).toBe('01/11/2026');
    expect(isoParaBr('')).toBe('');
  });

  it('coloca as barras enquanto a pessoa digita', () => {
    expect(mascaraDataBr('01')).toBe('01');
    expect(mascaraDataBr('011')).toBe('01/1');
    expect(mascaraDataBr('01112026')).toBe('01/11/2026');
    expect(mascaraDataBr('01/11/2026999')).toBe('01/11/2026');
  });

  it('aceita data colada no formato ISO', () => {
    expect(mascaraDataBr('2026-11-01')).toBe('01/11/2026');
  });

  it('só devolve data quando está completa e existe no calendário', () => {
    expect(brDigitadoParaIso('01/11/2026')).toBe('2026-11-01');
    expect(brDigitadoParaIso('29/02/2028')).toBe('2028-02-29');
    for (const ruim of ['01/11/202', '31/02/2026', '01/13/2026', '01/11/0202']) {
      expect(brDigitadoParaIso(ruim)).toBeNull();
    }
  });
});
