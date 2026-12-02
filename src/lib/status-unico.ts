import type { MatrixRuleId } from '@/lib/status-matrix';

// Um status por registro (DESIGN_SYSTEM.md §6): a matriz de 3 eixos calcula, a tela mostra isto.
export type Tom = 'sucesso' | 'atencao' | 'perigo' | 'info' | 'neutro';
export type ProximoPasso = 'contrato' | 'fatura' | 'assinatura' | 'continuar' | 'ver';

export type StatusUnico = { label: string; tom: Tom; passo: ProximoPasso };

export const STATUS_UNICO: Record<MatrixRuleId, StatusUnico> = {
  VIGENTE_EM_DIA: { label: 'Vigente', tom: 'sucesso', passo: 'contrato' },
  VIGENTE_ATRASO_LE_50: { label: 'Pagamento em atraso', tom: 'atencao', passo: 'fatura' },
  NEGOCIACAO_PENDENTE_ASSINATURA: { label: 'Falta assinatura', tom: 'atencao', passo: 'assinatura' },
  NEGOCIACAO_PENDENTE_PAGAMENTO: { label: 'Falta pagamento', tom: 'info', passo: 'fatura' },
  CADASTRADO_INATIVO: { label: 'Rascunho', tom: 'neutro', passo: 'continuar' },
  EXPIRADO_QUITADO: { label: 'Expirado', tom: 'neutro', passo: 'ver' },
  CANCELADO_PENDENTE_ASSINATURA: { label: 'Cancelado', tom: 'neutro', passo: 'ver' },
  CANCELADO_PENDENTE_PAGAMENTO: { label: 'Cancelado', tom: 'neutro', passo: 'ver' },
  CANCELADO_INADIMPLENCIA_GT_50: { label: 'Cancelado por falta de pagamento', tom: 'perigo', passo: 'ver' },
};

/** Cotação ainda em rascunho é sempre "Rascunho", seja qual for a combinação da matriz. */
export function statusDaCotacao(ruleId: MatrixRuleId, cotacaoStatus: string | null | undefined): StatusUnico {
  return cotacaoStatus === 'rascunho' ? STATUS_UNICO.CADASTRADO_INATIVO : STATUS_UNICO[ruleId];
}

/** Na carteira, cliente sem cotação é "Cadastrado", não "Rascunho". */
export function statusDoCliente(ruleId: MatrixRuleId, cotacoes: number): StatusUnico {
  const s = STATUS_UNICO[ruleId];
  return !cotacoes || ruleId === 'CADASTRADO_INATIVO' ? { label: 'Cadastrado', tom: 'neutro', passo: 'ver' } : s;
}

/** "R$ 500 mil", "R$ 1,5 milhão", "R$ 3 milhões". Sem valor: ''. */
export function coberturaCurta(valor: number | string | null | undefined): string {
  const n = Number(valor);
  if (!Number.isFinite(n) || n <= 0) return '';
  const f = (x: number) => x.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
  if (n >= 1_000_000) return `R$ ${f(n / 1_000_000)} ${n >= 2_000_000 ? 'milhões' : 'milhão'}`;
  if (n >= 1_000) return `R$ ${f(n / 1_000)} mil`;
  return `R$ ${f(n)}`;
}
