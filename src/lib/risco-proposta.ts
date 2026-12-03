import { getRamoConfig, rcAdvogadosConfig, isHealthQuote } from '@/lib/product-schemas';

/** Respostas do questionário de risco que merecem atenção (usada no alerta e no card de respostas). */
export function ocorrenciasDeRisco(
  cotacao: { product_flow_key?: string | null; product_id?: string | null },
  cd: Record<string, any>,
): { pergunta: string; resposta: string; detalhe: string }[] {
  const ramo =
    getRamoConfig(cotacao.product_flow_key || cotacao.product_id || cd.ramoId) ||
    (isHealthQuote(cotacao as any, cd) ? getRamoConfig('rc-medicos') : rcAdvogadosConfig) ||
    rcAdvogadosConfig;
  return (ramo.questionarioRisco || rcAdvogadosConfig.questionarioRisco).flatMap((q) => {
    const resposta = String(cd[q.id] || 'Não');
    const detalhe = String(cd[q.detailKey] || '').trim();
    return resposta === 'Sim' || detalhe !== ''
      ? [{ pergunta: q.question, resposta, detalhe: detalhe || 'Sem detalhamento adicional informado.' }]
      : [];
  });
}

/** "2025-11-24" vira "24/11/2025"; outros textos passam como estão. */
export function dataDaResposta(valor: unknown): string {
  const texto = String(valor || '').trim();
  const iso = texto.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return iso ? `${iso[3]}/${iso[2]}/${iso[1]}` : texto;
}
