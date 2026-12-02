import { parseAtuacaoList } from '@/lib/atuacao';
import { parseCurrencyToNumber } from '@/lib/format';

export interface ClienteProfile {
  atuacao: string[];
  faturamentoAntes: string;
  faturamentoDepois: string;
  ppeCargos: '' | 'Sim' | 'Não';
  ppeRepresenta: '' | 'Sim' | 'Não';
  ppeCargoSelect: string[];
  associadoEscritorio: '' | 'Sim' | 'Não';
  nomeEscritorio: string;
  titularidadeTipo: string;
  titularidadeOutro: string;
  website: string;
  rqe: string;
}

export const EMPTY_CLIENTE_PROFILE: ClienteProfile = {
  atuacao: [],
  faturamentoAntes: '',
  faturamentoDepois: '',
  ppeCargos: '',
  ppeRepresenta: '',
  ppeCargoSelect: [],
  associadoEscritorio: '',
  nomeEscritorio: '',
  titularidadeTipo: '',
  titularidadeOutro: '',
  website: '',
  rqe: '',
};

function formatBrl(value: unknown): string {
  const n = parseCurrencyToNumber(value, NaN);
  if (!Number.isFinite(n)) return '';
  return n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function toSimNao(value: unknown): '' | 'Sim' | 'Não' {
  if (value === 'Sim' || value === true) return 'Sim';
  if (value === 'Não' || value === false) return 'Não';
  return '';
}

function toStr(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return typeof value === 'string' ? value.trim() : '';
}

const TITULARIDADE_OPCOES = ['Graduação', 'Especialização', 'Mestrado', 'Doutorado', 'Pós-Doutorado'];

function resolveTitularidade(cd: Record<string, unknown>): { tipo: string; outro: string } {
  const tipo = toStr(cd.titularidadeTipo);
  if (tipo) return { tipo, outro: toStr(cd.titularidadeOutro) };
  const livre = toStr(cd.titularidade);
  if (!livre) return { tipo: '', outro: toStr(cd.titularidadeOutro) };
  if (TITULARIDADE_OPCOES.includes(livre)) return { tipo: livre, outro: '' };
  return { tipo: 'Outro', outro: livre };
}

function toStringList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  if (typeof value === 'string' && value && value !== '0') {
    return value.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

export function buildClienteProfile(clientData: Record<string, unknown> | null | undefined): ClienteProfile {
  if (!clientData) return { ...EMPTY_CLIENTE_PROFILE, atuacao: [], ppeCargoSelect: [] };
  const cd = clientData;
  const titularidade = resolveTitularidade(cd);

  let atuacao = parseAtuacaoList(cd.atuacao);
  if (atuacao.length === 0 && Array.isArray(cd.especialidades)) {
    atuacao = parseAtuacaoList(cd.especialidades);
  }

  return {
    atuacao,
    faturamentoAntes: formatBrl(cd.faturamentoAntes),
    faturamentoDepois: formatBrl(cd.faturamentoDepois),
    ppeCargos: toSimNao(cd.ppeCargos),
    ppeRepresenta: toSimNao(cd.ppeRepresenta),
    ppeCargoSelect: toStringList(cd.ppeCargoSelect),
    associadoEscritorio: toSimNao(cd.associadoEscritorio ?? cd.associadoClinica),
    nomeEscritorio: toStr(cd.nomeEscritorio) || toStr(cd.nomeClinica),
    titularidadeTipo: titularidade.tipo,
    titularidadeOutro: titularidade.outro,
    website: toStr(cd.website),
    rqe: toStr(cd.rqe),
  };
}

export function normalizeUf(value: unknown): string {
  if (typeof value !== 'string') return '';
  const uf = value.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(uf) ? uf : '';
}

export function resolveRegistroUf(
  metadata: Record<string, unknown>,
  ramoClientData: Record<string, unknown> | null,
  ufKey: string,
): string {
  return (
    normalizeUf(metadata[ufKey]) ||
    normalizeUf(ramoClientData?.[ufKey]) ||
    normalizeUf(ramoClientData?.registroProfissionalUf) ||
    ''
  );
}

/** Valores iniciais dos campos do formulário que a seleção de cliente preenche a partir do perfil. */
export const PROFILE_PREFILL_DEFAULTS: Record<string, string | string[]> = {
  especialidades: [],
  atuacao: [],
  faturamentoAntes: '',
  faturamentoDepois: '',
  ppeCargos: 'Não',
  ppeRepresenta: 'Não',
  ppeCargoSelect: [],
  associadoEscritorio: 'Não',
  nomeEscritorio: '',
  titularidadeTipo: 'Graduação',
  titularidade: 'Graduação',
  titularidadeOutro: '',
  website: '',
  rqe: '',
};

/** Campos do formulário preenchidos pelo perfil. Só inclui chaves com valor. */
export function buildProfilePrefill(profile: ClienteProfile | null | undefined): Record<string, string | string[]> {
  if (!profile) return {};
  const out: Record<string, string | string[]> = {};
  const setStr = (key: string, value: string) => {
    if (value) out[key] = value;
  };
  if (profile.atuacao.length > 0) {
    out.especialidades = [...profile.atuacao];
    out.atuacao = [...profile.atuacao];
  }
  setStr('faturamentoAntes', profile.faturamentoAntes);
  setStr('faturamentoDepois', profile.faturamentoDepois);
  setStr('ppeCargos', profile.ppeCargos);
  setStr('ppeRepresenta', profile.ppeRepresenta);
  if (profile.ppeCargoSelect.length > 0) out.ppeCargoSelect = [...profile.ppeCargoSelect];
  setStr('associadoEscritorio', profile.associadoEscritorio);
  setStr('nomeEscritorio', profile.nomeEscritorio);
  setStr('titularidadeTipo', profile.titularidadeTipo);
  setStr('titularidade', profile.titularidadeTipo);
  setStr('titularidadeOutro', profile.titularidadeOutro);
  setStr('website', profile.website);
  setStr('rqe', profile.rqe);
  return out;
}
