import { describe, expect, it } from 'vitest';
import { CAMPOS_DATA, chavesDeData, filtrosDeData, parametrosDeData } from '../../src/lib/filtros-data';

const ler = (p: Record<string, string>) => (chave: string) => p[chave];

describe('filtros por data', () => {
  it('cada data tem nome e parâmetros próprios', () => {
    expect(new Set(CAMPOS_DATA.map((c) => c.rotulo)).size).toBe(CAMPOS_DATA.length);
    expect(new Set(chavesDeData()).size).toBe(CAMPOS_DATA.length * 2);
    expect(parametrosDeData('vigencia')).toEqual(['vigenciaDe', 'vigenciaAte']);
  });

  it('só considera o que foi preenchido com data válida', () => {
    expect(filtrosDeData(ler({}))).toEqual([]);
    expect(filtrosDeData(ler({ pagamentoDe: "2026-01-01' OR 1=1 --" }))).toEqual([]);
    const [f] = filtrosDeData(ler({ vencimentoAte: '2026-03-31' }));
    expect([f.id, f.rotulo, f.de, f.ate]).toEqual(['vencimento', 'Vencimento da parcela', null, '2026-03-31']);
    expect(f.selo).toBe('Vencimento da parcela: até 31/03/2026');
  });

  it('o intervalo entra na própria consulta, com os dois limites', () => {
    const [f] = filtrosDeData(ler({ vencimentoDe: '2026-01-01', vencimentoAte: '2026-01-31' }));
    expect(f.sql('vendas')).toContain("x.d >= '2026-01-01' AND x.d <= '2026-01-31'");
  });

  it('não oferece pagamento da comissão, que o sistema ainda não registra', () => {
    expect(filtrosDeData(ler({ comissaoDe: '2026-01-01' }))).toEqual([]);
  });
});
