import { describe, it, expect } from 'vitest';
import { ocorrenciasDeRisco, dataDaResposta } from '@/lib/risco-proposta';
import { rcAdvogadosConfig } from '@/lib/product-schemas';
import { apoliceLegivel } from '@/lib/format';

describe('risco da proposta', () => {
  const q = rcAdvogadosConfig.questionarioRisco[0];
  it('lista só as respostas com apontamento', () => {
    expect(ocorrenciasDeRisco({}, {})).toEqual([]);
    expect(ocorrenciasDeRisco({}, { [q.id]: 'Sim', [q.detailKey]: 'em aberto' })).toHaveLength(1);
  });
  it('formata a data da resposta', () => {
    expect(dataDaResposta('2025-11-24')).toBe('24/11/2025');
    expect(dataDaResposta('Início de vigência')).toBe('Início de vigência');
  });
  it('não mostra número gerado pelo sistema, mantém o da seguradora', () => {
    expect(apoliceLegivel('DL-RC-ADV-0A0326E1')).toBeNull();
    expect(apoliceLegivel('DL-RC-WIX-abc123')).toBeNull();
    expect(apoliceLegivel('AKAD-RC-883201')).toBe('AKAD-RC-883201');
  });
});
