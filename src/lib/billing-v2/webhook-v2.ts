/**
 * Integração dos webhooks do Asaas com a arquitetura v2.
 * O mesmo endpoint recebe eventos de contratos legados e novos: toda decisão aqui parte do
 * billing_model persistido na ordem e do papel (billing_role) da cobrança, nunca do número da parcela.
 */
import { sql } from '../pg';
import { logger } from '../logger';
import { getAsaasPayment } from '../asaas-charges';
import { getTodayISODate } from '../business-days';
import {
  BILLING_MODELS,
  classifyCardAttempt,
  decideEntryConfirmation,
  entryPaymentDeadline,
  isPaidWithinDeadline,
} from './rules';
import { recordFinancialOccurrence, type OccurrenceType } from './support';
import { issueBalanceForOrder } from './entry-balance';

const UUID_RE = /^[0-9a-f-]{36}$/i;

interface InstallmentRef {
  id: string;
  payment_order_id: string;
  cotacao_id: string;
  billing_role?: string | null;
}

export interface PaidGuardResult {
  proceed: boolean;
  issueBalance: boolean;
  message?: string;
}

function resolveCotacaoId(installment: InstallmentRef | null, payment: Record<string, any>): string | null {
  if (installment?.cotacao_id) return installment.cotacao_id;
  const ref = payment?.externalReference;
  return typeof ref === 'string' && UUID_RE.test(ref) ? ref : null;
}

/**
 * Executado em eventos de pagamento confirmado, ANTES da criação/atualização da venda.
 */
export async function handleV2PaidEventGuard(params: {
  cotacao: { id: string; status: string };
  installment: InstallmentRef | null;
  billingModel: string;
  payment: Record<string, any>;
  effectivePaymentDate: string | null;
}): Promise<PaidGuardResult> {
  const { cotacao, installment, billingModel, payment } = params;
  const cancelled = cotacao.status === 'cancelada' || cotacao.status === 'recusada';

  const isV2Entry =
    billingModel === BILLING_MODELS.BOLETO_ENTRY_BALANCE_V2 && installment?.billing_role === 'entry';

  if (!isV2Entry) {
    if (!cancelled) return { proceed: true, issueBalance: false };
    await recordFinancialOccurrence({
      type: 'pagamento_apos_cancelamento',
      dedupKey: `paid_after_cancel:${payment.id}`,
      cotacaoId: cotacao.id,
      paymentOrderId: installment?.payment_order_id,
      paymentInstallmentId: installment?.id,
      externalPaymentId: payment.id,
      severity: 'critical',
      amount: Number(payment.value) || null,
      details: {
        billingModel,
        billingType: payment.billingType,
        cotacaoStatus: cotacao.status,
        effectivePaymentDate: params.effectivePaymentDate,
      },
    });
    return {
      proceed: false,
      issueBalance: false,
      message: 'Pagamento recebido após cancelamento registrado para análise; contrato não reativado automaticamente.',
    };
  }

  const orderId = installment!.payment_order_id;
  const [entryItem] = await sql<{ due_date: string }[]>`
    SELECT due_date::text AS due_date FROM payment_schedule_items
    WHERE payment_order_id = ${orderId} AND sequence = 1
  `;
  const [issuance] = await sql<{ status: string }[]>`
    SELECT status FROM billing_balance_issuances WHERE payment_order_id = ${orderId}
  `;

  let effectiveDate = params.effectivePaymentDate;
  if (!effectiveDate) {
    const remote = await getAsaasPayment(payment.id).catch(() => null);
    effectiveDate = remote?.ok && remote.charge?.paymentDate ? remote.charge.paymentDate.slice(0, 10) : null;
  }

  const decision = decideEntryConfirmation({
    effectivePaymentDate: effectiveDate,
    entryDueDate: entryItem?.due_date || String(payment.dueDate || '').slice(0, 10),
    todayIso: getTodayISODate(),
    cotacaoStatus: cotacao.status,
    cancelledByEntryDelinquency: issuance?.status === 'not_issued_cancelled',
  });

  if (decision.action === 'issue_balance') {
    if (decision.lateConfirmation) {
      logger.info({ cotacaoId: cotacao.id, effectiveDate }, 'billing_v2.entry.late_confirmation_paid_on_time');
    }
    return { proceed: true, issueBalance: true };
  }

  if (decision.action === 'issue_balance_and_restore') {
    // Conciliação comprovada: confere o estado atual diretamente no Asaas antes de corrigir.
    const remote = await getAsaasPayment(payment.id).catch(() => null);
    const remoteStatus = String(remote?.charge?.status || '').toUpperCase();
    const remoteDate = remote?.charge?.paymentDate?.slice(0, 10) || null;
    const deadline = entryPaymentDeadline(entryItem?.due_date || String(payment.dueDate).slice(0, 10));
    const verified =
      Boolean(remote?.ok) &&
      ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'].includes(remoteStatus) &&
      Boolean(remoteDate) &&
      isPaidWithinDeadline(remoteDate!, deadline);

    if (!verified) {
      await recordFinancialOccurrence({
        type: 'pagamento_apos_cancelamento',
        dedupKey: `paid_after_cancel:${payment.id}`,
        cotacaoId: cotacao.id,
        paymentOrderId: orderId,
        paymentInstallmentId: installment!.id,
        externalPaymentId: payment.id,
        severity: 'critical',
        amount: Number(payment.value) || null,
        details: { reason: 'conciliacao_nao_comprovada', remoteStatus, remoteDate, deadline },
      });
      return { proceed: false, issueBalance: false, message: 'Pagamento registrado; conciliação não comprovada, encaminhado para análise.' };
    }

    await sql.begin(async (tx) => {
      await tx`
        UPDATE cotacoes
        SET status = 'pagamento_gerado',
            metadata = (COALESCE(metadata, '{}'::jsonb) - 'cancel_reason' - 'insurer_cancellation_status')
              || ${JSON.stringify({ cancel_reverted_at: new Date().toISOString(), cancel_reverted_reason: 'pagamento_no_prazo_confirmado_apos_cancelamento' })}::jsonb,
            updated_at = NOW()
        WHERE id = ${cotacao.id} AND status = 'cancelada'
      `;
      await tx`UPDATE payment_orders SET status = 'partially_paid', updated_at = NOW() WHERE id = ${orderId}`;
      await tx`
        UPDATE payment_schedule_items SET status = 'scheduled', updated_at = NOW()
        WHERE payment_order_id = ${orderId} AND status = 'not_issued_cancelled'
      `;
      await tx`
        UPDATE billing_balance_issuances SET status = 'awaiting_entry', last_error = NULL, updated_at = NOW()
        WHERE payment_order_id = ${orderId} AND status = 'not_issued_cancelled'
      `;
      await tx`
        UPDATE payment_installments
        SET notes = COALESCE(notes || ' | ', '') || ${'Cancelamento revertido: pagamento efetuado no prazo (' + remoteDate + ') e confirmado após o cancelamento'},
            updated_at = NOW()
        WHERE id = ${installment!.id}
      `;
    });
    await recordFinancialOccurrence({
      type: 'cancelamento_revertido_pagamento_no_prazo',
      dedupKey: `restore_on_time:${payment.id}`,
      cotacaoId: cotacao.id,
      paymentOrderId: orderId,
      paymentInstallmentId: installment!.id,
      externalPaymentId: payment.id,
      severity: 'info',
      amount: Number(payment.value) || null,
      details: { effectivePaymentDate: remoteDate, deadline },
    });
    cotacao.status = 'pagamento_gerado';
    return { proceed: true, issueBalance: true };
  }

  // decision.action === 'review'
  await recordFinancialOccurrence({
    type: cancelled ? 'pagamento_apos_cancelamento' : 'pagamento_entrada_apos_prazo',
    dedupKey: `${cancelled ? 'paid_after_cancel' : 'entry_paid_late'}:${payment.id}`,
    cotacaoId: cotacao.id,
    paymentOrderId: orderId,
    paymentInstallmentId: installment!.id,
    externalPaymentId: payment.id,
    severity: 'critical',
    amount: Number(payment.value) || null,
    details: { reason: decision.reason, effectivePaymentDate: effectiveDate, entryDueDate: entryItem?.due_date },
  });
  return {
    proceed: false,
    issueBalance: false,
    message: 'Pagamento da entrada registrado e encaminhado para análise (fora do prazo ou contrato cancelado).',
  };
}

/** Emite o saldo após a confirmação da entrada sem nunca derrubar o processamento do webhook. */
export async function issueBalanceAfterEntryPaid(orderId: string, effectivePaymentDate: string | null): Promise<void> {
  try {
    const result = await issueBalanceForOrder(orderId, { entryEffectiveDate: effectivePaymentDate });
    logger.info({ orderId, status: result.status, error: result.error }, 'billing_v2.balance.issue_after_entry');
  } catch (err) {
    // A rotina de recuperação (cron) retoma emissões pendentes.
    logger.error({ err, orderId }, 'billing_v2.balance.issue_after_entry_failed');
  }
}

const SIDE_EVENT_OCCURRENCE: Record<string, { type: OccurrenceType; severity: 'info' | 'warning' | 'critical' }> = {
  PAYMENT_REFUNDED: { type: 'estorno_total', severity: 'critical' },
  PAYMENT_PARTIALLY_REFUNDED: { type: 'estorno_parcial', severity: 'warning' },
  PAYMENT_REFUND_IN_PROGRESS: { type: 'estorno_em_processamento', severity: 'warning' },
  PAYMENT_CHARGEBACK_REQUESTED: { type: 'chargeback', severity: 'critical' },
  PAYMENT_CHARGEBACK_DISPUTE: { type: 'chargeback', severity: 'critical' },
  PAYMENT_AWAITING_CHARGEBACK_REVERSAL: { type: 'chargeback', severity: 'critical' },
  PAYMENT_REPROVED_BY_RISK_ANALYSIS: { type: 'cartao_recusado_analise_risco', severity: 'warning' },
  PAYMENT_AWAITING_RISK_ANALYSIS: { type: 'cartao_em_analise_risco', severity: 'info' },
};

const CARD_EVENTS = [
  'PAYMENT_AWAITING_RISK_ANALYSIS',
  'PAYMENT_APPROVED_BY_RISK_ANALYSIS',
  'PAYMENT_REPROVED_BY_RISK_ANALYSIS',
  'PAYMENT_CREDIT_CARD_CAPTURE_REFUSED',
];

/**
 * Eventos complementares: registram histórico e ocorrências, sem alterar o estado contratual.
 */
export async function handleV2SideEvents(params: {
  event: string;
  payment: Record<string, any>;
  installment: InstallmentRef | null;
  billingModel: string;
}): Promise<void> {
  const { event, payment, installment, billingModel } = params;
  const cotacaoId = resolveCotacaoId(installment, payment);
  if (!cotacaoId) return;

  try {
    const occ = SIDE_EVENT_OCCURRENCE[event];
    if (occ) {
      await recordFinancialOccurrence({
        type: occ.type,
        dedupKey: `${event}:${payment.id}`,
        cotacaoId,
        paymentOrderId: installment?.payment_order_id,
        paymentInstallmentId: installment?.id,
        externalPaymentId: payment.id,
        severity: occ.severity,
        amount: Number(payment.value) || null,
        details: {
          event,
          billingModel,
          billingType: payment.billingType,
          status: payment.status,
          value: payment.value,
          netValue: payment.netValue,
          refunds: payment.refunds ?? null,
          chargeback: payment.chargeback ?? null,
        },
      });
    }

    if (CARD_EVENTS.includes(event)) {
      const { outcome, countsAsRefusal } = classifyCardAttempt({ webhookEvent: event });
      await sql`
        INSERT INTO card_payment_attempts (
          cotacao_id, payment_order_id, external_payment_id, source, outcome, counts_as_refusal,
          card_brand, card_last4, dedup_key, raw
        ) VALUES (
          ${cotacaoId}, ${installment?.payment_order_id || null}, ${payment.id}, 'webhook', ${outcome}, ${countsAsRefusal},
          ${payment.creditCard?.creditCardBrand || null}, ${payment.creditCard?.creditCardNumber ? String(payment.creditCard.creditCardNumber).slice(-4) : null},
          ${`${event}:${payment.id}`}, ${JSON.stringify({ event, status: payment.status })}::jsonb
        )
        ON CONFLICT (dedup_key) DO NOTHING
      `;
    }
  } catch (err) {
    logger.error({ err, event, cotacaoId }, 'billing_v2.webhook.side_event_failed');
  }
}
