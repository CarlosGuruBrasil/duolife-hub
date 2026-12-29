/** Chaves de clientData controladas pelo servidor: o WhatsApp não as altera. */
export const SERVER_CONTROLLED_CLIENT_DATA_KEYS = [
  'valor', 'valorParcela', 'parcela', 'tipoDePlano', 'tipo', 'descontoPercentual', 'descontoManualPercent',
  'cupomCodigo', 'renovacao', 'isRenovacao', 'worksystemRef', 'contratoToken', 'signUrl', 'contratoPdf',
  'contratoGeradoEm', 'assinadoEm', 'checkoutId', 'linkBoleto', 'dataVencimento',
] as const;

export function stripServerClientDataKeys(input: Record<string, unknown> | undefined): Record<string, unknown> {
  const blocked = new Set<string>(SERVER_CONTROLLED_CLIENT_DATA_KEYS);
  return Object.fromEntries(Object.entries(input ?? {}).filter(([k]) => !blocked.has(k)));
}
