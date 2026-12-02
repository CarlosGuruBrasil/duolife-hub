import { describe, it, expect } from 'vitest';
import { buildClientePerfil } from '@/lib/client-perfil';

describe('buildClientePerfil', () => {
  it('vazio ou nulo não gera campos', () => {
    expect(buildClientePerfil(undefined)).toEqual({});
    expect(buildClientePerfil({ titularidade: '', nomeEscritorio: 'null' })).toEqual({});
  });
  it('normaliza Sim/Não, PPE e áreas', () => {
    const p = buildClientePerfil({
      associadoEscritorio: 'Sim', nomeEscritorio: ' SIM ADVOCACIA ', titularidade: 'Especialização',
      faturamentoAntes: 'R$ 400.000,00', atuacao: 'civil:criminal', ppeCargos: 'Não', ppeCargoSelect: '0',
    });
    expect(p).toMatchObject({ associadoEscritorio: 'Sim', nomeEscritorio: 'SIM ADVOCACIA', titularidade: 'Especialização', faturamentoAntes: 'R$ 400.000,00', ppeCargos: 'Não' });
    expect(p.atuacao).toEqual(['civil', 'criminal']);
    expect(p.ppeCargoSelect).toBeUndefined();
  });
  it('sem escritório associado descarta o nome', () => {
    expect(buildClientePerfil({ associadoEscritorio: 'Não', nomeEscritorio: 'Qualquer' })).toEqual({ associadoEscritorio: 'Não' });
  });
});
