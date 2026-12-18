import { describe, it, expect } from 'vitest';
import { descontoInicialProposta, faixaAbaixo, AVISO_DESCONTO_CUPOM } from '@/lib/plan-resolution';

// F1 (revisão final): o modal de edição começa o desconto do vendedor pelo snapshot da cotação, nunca inferindo
// pelo prêmio (inferir dava 40 numa cotação 1x com cupom e 36 numa 6x com juros).
const FAIXAS = [0, 10, 20, 30, 40];

describe('descontoInicialProposta', () => {
  it('cotação com cupom (snapshot): vendedor 0, cupom 40 travado, sem inferência', () => {
    const cd = {
      priceTableId: 'pt-v1', precoDescontoPercentual: 40, descontoOrigem: 'cupom', cupomCodigo: 'PROMO40',
      descontoManualPercent: 0, descontoPercentual: 40, valor: 771.24, parcela: 6,
    };
    expect(descontoInicialProposta(cd, FAIXAS)).toEqual({ descontoVendedor: 0, descontoCupom: 40, congelado: true });
  });

  it('cotação com desconto do vendedor (snapshot): usa precoDescontoPercentual', () => {
    const cd = { priceTableId: 'pt-v1', precoDescontoPercentual: 30, descontoOrigem: 'vendedor', descontoManualPercent: 30 };
    expect(descontoInicialProposta(cd, FAIXAS)).toEqual({ descontoVendedor: 30, descontoCupom: null, congelado: true });
  });

  it('snapshot sem desconto: 0, mesmo com prêmio 6x acima do preço de tabela', () => {
    const cd = { priceTableId: 'pt-v1', precoDescontoPercentual: 0, descontoOrigem: 'nenhum', valor: 1285.38 };
    expect(descontoInicialProposta(cd, FAIXAS)).toEqual({ descontoVendedor: 0, descontoCupom: null, congelado: true });
  });

  it('cotação antiga (sem snapshot): desconto gravado, limitado a 0–40, com inferência liberada', () => {
    expect(descontoInicialProposta({ descontoManualPercent: 15 }, FAIXAS)).toEqual({ descontoVendedor: 15, descontoCupom: null, congelado: false });
    expect(descontoInicialProposta({ descontoPercentual: 55 }, FAIXAS)).toEqual({ descontoVendedor: 40, descontoCupom: null, congelado: false });
    expect(descontoInicialProposta({}, FAIXAS)).toEqual({ descontoVendedor: 0, descontoCupom: null, congelado: false });
  });

  it('mensagem do bloqueio por cupom', () => {
    expect(AVISO_DESCONTO_CUPOM).toBe('Desconto aplicado por cupom.');
  });
});

describe('faixaAbaixo (normaliza desconto legado fora das faixas)', () => {
  it('fica na faixa igual ou na imediatamente inferior (nunca aumenta o desconto)', () => {
    expect(faixaAbaixo(15, FAIXAS)).toBe(10);
    expect(faixaAbaixo(36, FAIXAS)).toBe(30);
    expect(faixaAbaixo(5, FAIXAS)).toBe(0);
    expect(faixaAbaixo(40, FAIXAS)).toBe(40);
    expect(faixaAbaixo(0, FAIXAS)).toBe(0);
    expect(faixaAbaixo(45, FAIXAS)).toBe(40);
  });
});
