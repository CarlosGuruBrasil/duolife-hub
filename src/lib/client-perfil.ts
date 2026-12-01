import { parseAtuacaoList } from '@/lib/atuacao';

// Perfil profissional do cliente (titularidade, escritório, faturamento, áreas, PPE).
// Mesma forma na gravação (insurance_clients.metadata.perfil) e na leitura (/api/clientes/busca),
// para o formulário reaproveitar o que o cliente já informou em vez de pedir de novo.
export type ClientePerfil = {
  associadoEscritorio?: 'Sim' | 'Não';
  nomeEscritorio?: string;
  titularidade?: string;
  titularidadeTipo?: string;
  titularidadeOutro?: string;
  faturamentoAntes?: string;
  faturamentoDepois?: string;
  atuacao?: string[];
  ppeCargos?: 'Sim' | 'Não';
  ppeRepresenta?: 'Sim' | 'Não';
  ppeCargoSelect?: string[];
};

const text = (v: unknown): string | undefined => {
  if (typeof v !== 'string' && typeof v !== 'number') return undefined;
  const s = String(v).trim();
  return s && s !== 'null' && s !== 'undefined' ? s : undefined;
};
const simNao = (v: unknown): 'Sim' | 'Não' | undefined => {
  if (v === true) return 'Sim';
  const s = text(v)?.toLowerCase();
  if (s === 'sim' || s === 'true') return 'Sim';
  if (s === 'não' || s === 'nao' || s === 'false') return 'Não';
  return undefined;
};

export function buildClientePerfil(data: Record<string, unknown> | null | undefined): ClientePerfil {
  const d = data ?? {};
  const perfil: ClientePerfil = {};

  const assoc = simNao(d.associadoEscritorio);
  if (assoc) perfil.associadoEscritorio = assoc;
  const nomeEscritorio = assoc === 'Não' ? undefined : text(d.nomeEscritorio);
  if (nomeEscritorio) perfil.nomeEscritorio = nomeEscritorio;

  for (const key of ['titularidade', 'titularidadeTipo', 'titularidadeOutro', 'faturamentoAntes', 'faturamentoDepois'] as const) {
    const v = text(d[key]);
    if (v) perfil[key] = v;
  }

  const atuacao = parseAtuacaoList(d.atuacao);
  if (atuacao.length) perfil.atuacao = atuacao;

  const ppeCargos = simNao(d.ppeCargos);
  if (ppeCargos) perfil.ppeCargos = ppeCargos;
  const ppeRepresenta = simNao(d.ppeRepresenta);
  if (ppeRepresenta) perfil.ppeRepresenta = ppeRepresenta;
  const sel = Array.isArray(d.ppeCargoSelect)
    ? d.ppeCargoSelect.map(String)
    : typeof d.ppeCargoSelect === 'string' && d.ppeCargoSelect !== '0' ? d.ppeCargoSelect.split(',') : [];
  const ppeSel = sel.map((s) => s.trim()).filter(Boolean);
  if (ppeSel.length) perfil.ppeCargoSelect = ppeSel;

  return perfil;
}
