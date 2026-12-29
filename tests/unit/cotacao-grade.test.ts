import { describe, it, expect } from 'vitest';
import { opcoesDaGrade, descontoParaGrade, estadoDescontoCupom } from '@/lib/plan-resolution';

const grade300k = {
  '0': { '1': { parcela: 1200, total: 1200 } },
  '40': {
    '1': { parcela: 720, total: 720 },
    '2': { parcela: 360, total: 720 },
    '3': { parcela: 240, total: 720 },
    '4': { parcela: 180, total: 720 },
    '6': { parcela: 128.54, total: 771.24 },
  },
};

describe('opcoesDaGrade', () => {
  it('300k a 40% devolve a parcela da grade por quantidade, sem 5x', () => {
    expect(opcoesDaGrade(grade300k, 40, [1, 2, 3, 4, 6])).toEqual([
      { qtd: 1, valor: 720 },
      { qtd: 2, valor: 360 },
      { qtd: 3, valor: 240 },
      { qtd: 4, valor: 180 },
      { qtd: 6, valor: 128.54 },
    ]);
  });
  it('não devolve 5x quando a grade não o traz, mesmo se permitido', () => {
    expect(opcoesDaGrade(grade300k, 40, [1, 2, 3, 4, 5, 6]).map((o) => o.qtd)).not.toContain(5);
  });
  it('desconto sem faixa na grade devolve []', () => {
    expect(opcoesDaGrade(grade300k, 20, [1, 2])).toEqual([]);
  });
  it('precos ausente devolve []', () => {
    expect(opcoesDaGrade(undefined, 40, [1, 2])).toEqual([]);
  });
  it('ignora quantidade permitida ausente na grade e ordena ascendente', () => {
    expect(opcoesDaGrade(grade300k, 0, [6, 3, 1])).toEqual([{ qtd: 1, valor: 1200 }]);
  });
  it('ignora quantidade na grade que não é permitida', () => {
    expect(opcoesDaGrade(grade300k, 40, [1]).map((o) => o.qtd)).toEqual([1]);
  });
});

describe('descontoParaGrade', () => {
  it('mantém faixa disponível', () => {
    expect(descontoParaGrade(30, [0, 10, 20, 30, 40])).toBe(30);
  });
  it('faixa fora da lista vira 0', () => {
    expect(descontoParaGrade(15, [0, 10, 20, 30, 40])).toBe(0);
    expect(descontoParaGrade(NaN, [0, 10])).toBe(0);
  });
});

describe('estadoDescontoCupom', () => {
  it('cupom aplicado trava o desconto do vendedor', () => {
    expect(estadoDescontoCupom(0, true)).toEqual({ descontoTravado: true, cupomDesabilitado: false });
  });
  it('desconto do vendedor > 0 desabilita o cupom', () => {
    expect(estadoDescontoCupom(10, false)).toEqual({ descontoTravado: false, cupomDesabilitado: true });
  });
  it('sem nenhum, nada travado', () => {
    expect(estadoDescontoCupom(0, false)).toEqual({ descontoTravado: false, cupomDesabilitado: false });
  });
});

import {
  descontoDaGrade,
  totalDaOpcao,
  planoDisponivelNaGrade,
  camposPremioParaEnvio,
} from '@/lib/plan-resolution';

const grade300kTotais = {
  '40': {
    '1': { parcela: 720, total: 720 },
    '6': { parcela: 128.54, total: 771.24 },
  },
  '20': { '1': { parcela: 960, total: 960 } },
};

describe('modal e gaveta em modo tabela', () => {
  it('6x a 40% no 300k exibe total 771,24 (não o à vista 720)', () => {
    expect(totalDaOpcao(grade300kTotais, 40, 6)).toBe(771.24);
    expect(totalDaOpcao(grade300kTotais, 40, 5)).toBeUndefined();
  });
  it('modo tabela não envia prêmio nem valor de parcela', () => {
    expect(camposPremioParaEnvio(true, 771.24, 6)).toEqual({});
  });
  it('legado mantém os campos de prêmio', () => {
    expect(camposPremioParaEnvio(false, 720, 6)).toEqual({
      premio_final: 720,
      premioFinal: 720,
      valor: 720,
      valorParcela: 120,
    });
    expect(camposPremioParaEnvio(false, 0, 1)).toEqual({});
  });
  it('cupom 20% com vendedor 0 consulta a grade em 20', () => {
    expect(descontoDaGrade(0, 20, [0, 10, 20, 30, 40])).toBe(20);
    expect(descontoDaGrade(30, 0, [0, 10, 20, 30, 40])).toBe(30);
    expect(descontoDaGrade(0, 15, [0, 10, 20, 30, 40])).toBe(0);
  });
  it('plano sem precos é indisponível na tabela, disponível no legado', () => {
    expect(planoDisponivelNaGrade({}, 'tabela', 40)).toBe(false);
    expect(planoDisponivelNaGrade({ precos: grade300kTotais }, 'tabela', 40)).toBe(true);
    expect(planoDisponivelNaGrade({ precos: grade300kTotais }, 'tabela', 10)).toBe(false);
    expect(planoDisponivelNaGrade({}, 'legado', 40)).toBe(true);
    expect(planoDisponivelNaGrade({}, undefined, 40)).toBe(true);
  });
});
