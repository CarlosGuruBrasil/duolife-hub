import { describe, it, expect } from 'vitest';
import {
  EMPTY_CLIENTE_PROFILE,
  PROFILE_PREFILL_DEFAULTS,
  buildClienteProfile,
  buildProfilePrefill,
  normalizeUf,
  resolveRegistroUf,
  type ClienteProfile,
} from '@/lib/cliente-busca-profile';

const nbsp = (s: string) => s.replace(/\u00a0/g, ' ');

describe('buildClienteProfile', () => {
  it('retorna perfil vazio para null/undefined', () => {
    expect(buildClienteProfile(null)).toEqual(EMPTY_CLIENTE_PROFILE);
    expect(buildClienteProfile(undefined)).toEqual(EMPTY_CLIENTE_PROFILE);
  });

  it('formata faturamento numerico e string em BRL', () => {
    const p = buildClienteProfile({ faturamentoAntes: 150000, faturamentoDepois: 'R$ 150.000,00' });
    expect(nbsp(p.faturamentoAntes)).toBe('R$ 150.000,00');
    expect(nbsp(p.faturamentoDepois)).toBe('R$ 150.000,00');
  });

  it('faturamento vazio/invalido vira string vazia', () => {
    const p = buildClienteProfile({ faturamentoAntes: '', faturamentoDepois: 'abc' });
    expect(p.faturamentoAntes).toBe('');
    expect(p.faturamentoDepois).toBe('');
  });

  it('le atuacao e cai para especialidades', () => {
    expect(buildClienteProfile({ atuacao: 'Civil:Trabalhista' }).atuacao).toEqual(['civil', 'trabalhista']);
    expect(buildClienteProfile({ especialidades: ['Civil'] }).atuacao).toEqual(['civil']);
  });

  it('le PPE', () => {
    expect(buildClienteProfile({ ppeCargoSelect: 'a,b' }).ppeCargoSelect).toEqual(['a', 'b']);
    expect(buildClienteProfile({ ppeCargoSelect: '0' }).ppeCargoSelect).toEqual([]);
    expect(buildClienteProfile({ ppeCargoSelect: ['x'] }).ppeCargoSelect).toEqual(['x']);
    expect(buildClienteProfile({ ppeCargos: true }).ppeCargos).toBe('Sim');
    expect(buildClienteProfile({ ppeCargos: false }).ppeCargos).toBe('Não');
    expect(buildClienteProfile({ ppeRepresenta: 'Sim' }).ppeRepresenta).toBe('Sim');
    expect(buildClienteProfile({}).ppeCargos).toBe('');
    expect(buildClienteProfile({}).ppeRepresenta).toBe('');
  });

  it('mapeia campos de clinica para escritorio', () => {
    const p = buildClienteProfile({ associadoClinica: 'Sim', nomeClinica: 'X' });
    expect(p.associadoEscritorio).toBe('Sim');
    expect(p.nomeEscritorio).toBe('X');
  });

  it('le titularidade, website e rqe', () => {
    const p = buildClienteProfile({ titularidade: 'Mestrado', website: 'w.com', rqe: '123' });
    expect(p.titularidadeTipo).toBe('Mestrado');
    expect(p.website).toBe('w.com');
    expect(p.rqe).toBe('123');
  });
  it('titularidade livre fora das opcoes vira Outro + texto', () => {
    const p = buildClienteProfile({ titularidade: 'Pós-graduação' });
    expect(p.titularidadeTipo).toBe('Outro');
    expect(p.titularidadeOutro).toBe('Pós-graduação');
  });

  it('titularidade igual a uma opcao vira tipo, outro vazio', () => {
    const p = buildClienteProfile({ titularidade: 'Doutorado' });
    expect(p.titularidadeTipo).toBe('Doutorado');
    expect(p.titularidadeOutro).toBe('');
  });

  it('titularidadeTipo presente vence titularidade', () => {
    const p = buildClienteProfile({ titularidadeTipo: 'Mestrado', titularidadeOutro: 'x', titularidade: 'Doutorado' });
    expect(p.titularidadeTipo).toBe('Mestrado');
    expect(p.titularidadeOutro).toBe('x');
  });

  it('rqe e website numericos viram string', () => {
    const p = buildClienteProfile({ rqe: 12345, website: 99 });
    expect(p.rqe).toBe('12345');
    expect(p.website).toBe('99');
  });
});

describe('normalizeUf', () => {
  it('normaliza UF', () => {
    expect(normalizeUf('sc')).toBe('SC');
    expect(normalizeUf(' SC ')).toBe('SC');
    expect(normalizeUf('Santa Catarina')).toBe('');
    expect(normalizeUf(null)).toBe('');
  });
});

describe('resolveRegistroUf', () => {
  it('prioriza metadata, depois ramo, depois registroProfissionalUf', () => {
    expect(resolveRegistroUf({ oabUf: 'rs' }, { oabUf: 'SC' }, 'oabUf')).toBe('RS');
    expect(resolveRegistroUf({}, { oabUf: 'SC' }, 'oabUf')).toBe('SC');
    expect(resolveRegistroUf({}, { registroProfissionalUf: 'SC' }, 'oabUf')).toBe('SC');
    expect(resolveRegistroUf({}, null, 'oabUf')).toBe('');
  });
});

describe('buildProfilePrefill', () => {
  it('perfil vazio gera objeto vazio', () => {
    expect(buildProfilePrefill(EMPTY_CLIENTE_PROFILE)).toEqual({});
    expect(buildProfilePrefill(null)).toEqual({});
  });

  it('atuacao preenche especialidades e atuacao', () => {
    const r = buildProfilePrefill({ ...EMPTY_CLIENTE_PROFILE, atuacao: ['Civil'] });
    expect(r.especialidades).toEqual(['Civil']);
    expect(r.atuacao).toEqual(['Civil']);
  });

  it('titularidadeTipo preenche titularidade', () => {
    const r = buildProfilePrefill({ ...EMPTY_CLIENTE_PROFILE, titularidadeTipo: 'Mestrado' });
    expect(r.titularidade).toBe('Mestrado');
    expect(r.titularidadeTipo).toBe('Mestrado');
  });

  it('toda chave do prefill existe nos defaults', () => {
    const full: ClienteProfile = {
      atuacao: ['Civil'],
      faturamentoAntes: 'R$ 1,00',
      faturamentoDepois: 'R$ 2,00',
      ppeCargos: 'Sim',
      ppeRepresenta: 'Sim',
      ppeCargoSelect: ['a'],
      associadoEscritorio: 'Sim',
      nomeEscritorio: 'E',
      titularidadeTipo: 'Mestrado',
      titularidadeOutro: 'o',
      website: 'w',
      rqe: '1',
    };
    const keys = Object.keys(buildProfilePrefill(full));
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) expect(PROFILE_PREFILL_DEFAULTS).toHaveProperty(k);
    expect(Object.keys(PROFILE_PREFILL_DEFAULTS).sort()).toEqual([...keys].sort());
  });
});
