import { describe, it, expect } from 'vitest';
import { parseJsonbField } from '@/lib/json-safe';

const base = { nome: 'A', dataInicioVigencia: '2026-12-03', parcela: 6 };

describe('parseJsonbField', () => {
  it('objeto', () => expect(parseJsonbField(base)).toEqual(base));
  it('string com objeto', () => expect(parseJsonbField(JSON.stringify(base))).toEqual(base));
  it('array de strings: mescla em ordem, o último vence', () =>
    expect(parseJsonbField([JSON.stringify(base), JSON.stringify({ nome: 'B', x: 1 })])).toEqual({ ...base, nome: 'B', x: 1 }));
  it('string com array de strings', () =>
    expect(parseJsonbField(JSON.stringify([JSON.stringify(base), JSON.stringify({ x: 1 })]))).toEqual({ ...base, x: 1 }));
  it('vazio, inválido e primitivos viram {}', () => {
    for (const v of [null, undefined, '', '  ', 'x{', 5, true, []]) expect(parseJsonbField(v)).toEqual({});
  });
});
