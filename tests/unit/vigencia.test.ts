import { describe, expect, it } from 'vitest';
import { dataDeRegistro, lerVigencia, rotuloVigencia } from '../../src/lib/vigencia';

describe('filtro de início de vigência', () => {
  it('lê o intervalo e aceita só uma das pontas', () => {
    expect(lerVigencia('2026-01-01', '2026-01-31')).toEqual({ de: '2026-01-01', ate: '2026-01-31' });
    expect(lerVigencia('2026-01-01', undefined)).toEqual({ de: '2026-01-01', ate: null });
  });

  it('ignora valor que não é data aaaa-mm-dd', () => {
    expect(lerVigencia('01/01/2026', "2026-01-01' OR 1=1")).toEqual({ de: null, ate: null });
    expect(lerVigencia(['2026-01-01'], '2026-02-31')).toEqual({ de: null, ate: null });
  });

  it('monta o rótulo do selo', () => {
    expect(rotuloVigencia('2026-01-01', '2026-01-31')).toBe('Início de vigência: 01/01/2026 até 31/01/2026');
    expect(rotuloVigencia('2026-01-01', null)).toBe('Início de vigência: a partir de 01/01/2026');
    expect(rotuloVigencia(null, '2026-01-31')).toBe('Início de vigência: até 31/01/2026');
    expect(rotuloVigencia(null, null)).toBe('');
  });
});

describe('datas nomeadas', () => {
  it('nomeia o selo do fim de vigência', () => {
    expect(rotuloVigencia('2027-01-01', null, 'Fim de vigência')).toBe('Fim de vigência: a partir de 01/01/2027');
  });

  it('mostra a data do registro no dia de Brasília', () => {
    expect(dataDeRegistro(new Date('2026-03-11T01:30:00Z'))).toBe('10/03/2026');
    expect(dataDeRegistro(null)).toBe('-');
  });
});
