import { safeExternalUrl } from '@/lib/safe-url';

/** Documentos já gravados na cotação: contrato assinado e boleto. Vazio quando não existe. */
export function linksDaCotacao(clientData: unknown): { contrato: string; boleto: string } {
  let dados: Record<string, unknown> = {};
  try {
    const lido = typeof clientData === 'string' ? JSON.parse(clientData) : clientData;
    if (lido && typeof lido === 'object') dados = lido as Record<string, unknown>;
  } catch {
    // client_data ilegível: sem documentos
  }
  const assinado = dados.contratoPdf || dados.signedFileUrl || dados.linkContrato;
  return {
    contrato: typeof assinado === 'string' && !assinado.includes('/verificar/') ? safeExternalUrl(assinado) : '',
    boleto: safeExternalUrl(dados.linkBoleto),
  };
}
