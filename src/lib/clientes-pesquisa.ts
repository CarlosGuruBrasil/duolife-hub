/**
 * Dados de cliente só aparecem depois de uma pesquisa (LGPD): texto com 3 caracteres ou mais,
 * ou um filtro que restrinja a lista. Ordenação, página e "todos" não contam.
 */
const FILTROS = ['productId', 'quotesFilter', 'quoteStatus', 'signatureStatus', 'paymentStatus', 'corretoraId', 'partnerId', 'isRenewal', 'periodPreset'];

export function temPesquisaDeCliente(params: Record<string, string | string[] | undefined>): boolean {
  const texto = typeof params.q === 'string' ? params.q.trim() : '';
  if (texto.length >= 3) return true;
  return FILTROS.some((chave) => {
    const valor = params[chave];
    return typeof valor === 'string' && valor !== '' && valor !== 'all';
  });
}
