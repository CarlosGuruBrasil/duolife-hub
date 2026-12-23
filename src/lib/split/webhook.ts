import { recordSplitLog } from '@/lib/split/log';

/**
 * Eventos PAYMENT_SPLIT_* do Asaas. Só registram no log do split (nunca mudam fatura, cotação ou venda):
 * DONE ⇒ aplicado; qualquer outro (divergência, bloqueio, cancelado, recusado...) ⇒ pendente_revisao.
 * Devolve true quando o evento era de split (e já foi tratado).
 */
export async function handleSplitEvent(
  event: string,
  payment: Record<string, any>,
  additionalInfo: Record<string, any> = {}
): Promise<boolean> {
  if (typeof event !== 'string' || !event.startsWith('PAYMENT_SPLIT_')) return false;

  const splitId: string | null =
    additionalInfo?.split?.id ?? additionalInfo?.splitId ?? payment?.splitId ?? null;
  const detail: string | null =
    additionalInfo?.reason ?? additionalInfo?.description ?? additionalInfo?.split?.reason ?? null;

  await recordSplitLog({
    cotacaoId: payment?.externalReference ? String(payment.externalReference) : null,
    asaasPaymentId: payment?.id ? String(payment.id) : null,
    billingRole: 'webhook',
    status: event === 'PAYMENT_SPLIT_DONE' ? 'aplicado' : 'pendente_revisao',
    reason: splitId ? `${event} (split ${splitId})` : event,
    error: detail ? String(detail) : undefined,
  });
  return true;
}
