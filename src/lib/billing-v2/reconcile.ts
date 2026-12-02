/**
 * Conciliação dedicada às ordens boleto_entry_balance_v2.
 *
 * A sincronização legada (asaas-sync.ts) assume um único carnê por cotação e remove localmente
 * parcelas que não pertençam a ele — o que apagaria a entrada avulsa do modelo novo. Por isso as
 * ordens v2 são desviadas para esta rotina, que apenas ATUALIZA estados das cobranças já conhecidas
 * (nunca remove). Com a entrada paga, aplica as mesmas salvaguardas do webhook (confirmV2EntrySale):
 * garante a venda e só então emite o saldo — assim um webhook perdido não deixa o contrato sem venda.
 */
import { sql } from '../pg';
import { getAsaasPayment, AsaasUnavailableError } from '../asaas-charges';
import { issueBalanceForOrder } from './entry-balance';
import { confirmV2EntrySale, type EntrySaleResult } from './entry-sale';
import { PAID_STATUSES } from './rules';

export interface V2ReconcileResult {
  ok: boolean;
  chargesFound: number;
  updatedCharges: number;
  entryPaid: boolean;
  saleAction?: EntrySaleResult['action'];
  balanceStatus?: string;
  asaasUnavailable?: boolean;
  error?: string;
}

export async function reconcileBillingV2Order(orderId: string): Promise<V2ReconcileResult> {
  const installments = await sql<Array<{ id: string; external_payment_id: string; status: string | null; billing_role: string | null }>>`
    SELECT id, external_payment_id, status, billing_role
    FROM payment_installments
    WHERE payment_order_id = ${orderId} AND external_payment_id IS NOT NULL
    ORDER BY installment_number ASC
  `;

  let updated = 0;
  let entryPaid = false;
  let entryCharge: Record<string, any> | null = null;

  try {
    for (const inst of installments) {
      const remote = await getAsaasPayment(inst.external_payment_id);
      if (!remote.ok || !remote.charge) continue;
      const ch = remote.charge;
      const remoteStatus = String(ch.status || '').toLowerCase();
      const localStatus = String(inst.status || '').toLowerCase();
      const keepLocalPaid = PAID_STATUSES.includes(localStatus) && !PAID_STATUSES.includes(remoteStatus) &&
        !['refunded', 'refund_requested', 'chargeback_requested', 'chargeback_dispute', 'awaiting_chargeback_reversal'].includes(remoteStatus);
      const nextStatus = ch.deleted ? (PAID_STATUSES.includes(localStatus) ? localStatus : 'cancelled') : keepLocalPaid ? localStatus : remoteStatus;

      if (nextStatus !== localStatus) {
        await sql`
          UPDATE payment_installments
          SET status = ${nextStatus},
              effective_payment_date = COALESCE(${ch.paymentDate ? ch.paymentDate.slice(0, 10) : null}::date, effective_payment_date),
              paid_at = CASE WHEN ${PAID_STATUSES.includes(nextStatus)} THEN COALESCE(paid_at, NOW()) ELSE paid_at END,
              updated_at = NOW()
          WHERE id = ${inst.id}
        `;
        updated++;
      }
      if (inst.billing_role === 'entry' && PAID_STATUSES.includes(nextStatus)) {
        entryPaid = true;
        entryCharge = ch as Record<string, any>;
      }
    }
  } catch (err) {
    if (err instanceof AsaasUnavailableError) {
      return { ok: false, chargesFound: installments.length, updatedCharges: updated, entryPaid, asaasUnavailable: true, error: err.message };
    }
    throw err;
  }

  let balanceStatus: string | undefined;
  let saleAction: EntrySaleResult['action'] | undefined;
  if (entryPaid && entryCharge) {
    // Mesmas salvaguardas do webhook: entrada fora do prazo ou contrato cancelado → ocorrência,
    // sem venda e sem saldo. No prazo → venda garantida (idempotente) e saldo emitido.
    const confirmation = await confirmV2EntrySale({ orderId, entryCharge });
    saleAction = confirmation.action;
    if (confirmation.issueBalance) {
      const res = await issueBalanceForOrder(orderId, { entryEffectiveDate: confirmation.effectivePaymentDate });
      balanceStatus = res.status;
    }
  }

  return { ok: true, chargesFound: installments.length, updatedCharges: updated, entryPaid, saleAction, balanceStatus };
}
