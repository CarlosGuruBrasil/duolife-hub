/**
 * Cartão de crédito (limite de recusas por contratação) e troca de modalidade.
 *
 * LIMITAÇÃO DOCUMENTADA: hoje o cliente paga o cartão na fatura hospedada do Asaas (invoiceUrl).
 * Recusas comuns nessa página não geram webhook, portanto a DuoLife só enxerga as recusas que o
 * Asaas reporta (análise de risco reprovada, captura recusada) ou as que ocorrerem via API
 * (POST /v3/payments/{id}/payWithCreditCard), cuja adoção depende de decisão sobre escopo PCI.
 * Este módulo concentra as regras e a persistência para ambos os cenários.
 *
 * A EXECUÇÃO da troca (emissão da nova cobrança) ainda não está ligada a nenhuma rota: depende da
 * definição do fluxo de cartão acima e de homologação. Aqui ficam o registro, a decisão automática
 * (até o vencimento), o encaminhamento à corretora (após o vencimento, dentro da tolerância) e a
 * rastreabilidade da decisão.
 */
import { sql } from '../pg';
import { getTodayISODate } from '../business-days';
import {
  canAttemptCard,
  classifyCardAttempt,
  decideModalityChange,
  entryPaymentDeadline,
  PAID_STATUSES,
  type CardAttemptOutcome,
} from './rules';
import { recordFinancialOccurrence } from './support';

export async function getCardAttemptSummary(cotacaoId: string) {
  const [row] = await sql<{ refusals: number; pending: boolean }[]>`
    SELECT
      COUNT(*) FILTER (WHERE counts_as_refusal)::int AS refusals,
      COALESCE((
        SELECT outcome IN ('pending_risk_analysis', 'communication_error')
        FROM card_payment_attempts
        WHERE cotacao_id = ${cotacaoId}
        ORDER BY created_at DESC
        LIMIT 1
      ), false) AS pending
    FROM card_payment_attempts
    WHERE cotacao_id = ${cotacaoId}
  `;
  const refusalCount = row?.refusals ?? 0;
  const hasPendingAttempt = row?.pending === true;
  return { refusalCount, hasPendingAttempt, ...canAttemptCard({ refusalCount, hasPendingAttempt }) };
}

/** Registra o resultado de uma tentativa feita via API (nunca persiste dados sensíveis do cartão). */
export async function registerCardApiAttempt(params: {
  cotacaoId: string;
  paymentOrderId?: string | null;
  externalPaymentId?: string | null;
  httpStatus?: number | null;
  networkError?: boolean;
  paymentStatus?: string | null;
  cardBrand?: string | null;
  cardLast4?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  dedupKey?: string | null;
}): Promise<{ outcome: CardAttemptOutcome; countsAsRefusal: boolean }> {
  const classification = classifyCardAttempt({
    httpStatus: params.httpStatus,
    networkError: params.networkError,
    paymentStatus: params.paymentStatus,
  });
  await sql`
    INSERT INTO card_payment_attempts (
      cotacao_id, payment_order_id, external_payment_id, source, outcome, counts_as_refusal,
      card_brand, card_last4, error_code, error_message, dedup_key
    ) VALUES (
      ${params.cotacaoId}, ${params.paymentOrderId || null}, ${params.externalPaymentId || null}, 'api',
      ${classification.outcome}, ${classification.countsAsRefusal}, ${params.cardBrand || null},
      ${params.cardLast4 ? String(params.cardLast4).slice(-4) : null}, ${params.errorCode || null},
      ${params.errorMessage || null}, ${params.dedupKey || null}
    )
    ON CONFLICT (dedup_key) DO NOTHING
  `;
  return classification;
}

export async function requestModalityChange(params: {
  cotacaoId: string;
  toBillingType: string;
  toInstallments: number;
  requestedBy: string;
  todayIso?: string;
}) {
  const [order] = await sql<{ id: string; billing_type: string | null; due_date: string | null }[]>`
    SELECT id, billing_type, due_date::text AS due_date FROM payment_orders WHERE cotacao_id = ${params.cotacaoId} LIMIT 1
  `;
  if (!order?.due_date) {
    return { ok: false as const, error: 'Contratação sem cobrança/vencimento original para trocar a modalidade.' };
  }

  const installments = await sql<{ status: string | null }[]>`
    SELECT status FROM payment_installments WHERE payment_order_id = ${order.id}
  `;
  const statuses = installments.map((i) => String(i.status || '').toLowerCase());
  const hasConfirmedPayment = statuses.some((st) => PAID_STATUSES.includes(st));
  const card = await getCardAttemptSummary(params.cotacaoId);
  const hasPendingOperation =
    card.hasPendingAttempt || statuses.some((st) => ['awaiting_risk_analysis', 'authorized'].includes(st));

  const decision = decideModalityChange({
    todayIso: params.todayIso || getTodayISODate(),
    originalDueDate: order.due_date,
    hasPendingOperation,
    hasConfirmedPayment,
    targetBillingType: params.toBillingType,
    targetInstallments: params.toInstallments,
    cardRefusalCount: card.refusalCount,
  });

  const reason = decision.status === 'auto_approved' ? null : decision.reason;
  const rows = await sql<{ id: string }[]>`
    INSERT INTO payment_modality_change_requests (
      cotacao_id, payment_order_id, from_billing_type, to_billing_type, to_installment_count,
      original_due_date, tolerance_deadline, status, decision_reason, requested_by
    ) VALUES (
      ${params.cotacaoId}, ${order.id}, ${order.billing_type}, ${String(params.toBillingType).toUpperCase()},
      ${Math.max(1, Math.floor(params.toInstallments || 1))}, ${order.due_date}, ${entryPaymentDeadline(order.due_date)},
      ${decision.status}, ${reason}, ${params.requestedBy}
    )
    ON CONFLICT DO NOTHING
    RETURNING id
  `;
  if (!rows[0]) {
    return { ok: false as const, error: 'Já existe uma solicitação de troca de modalidade em aberto para esta contratação.' };
  }

  if (decision.status === 'pending_broker_review') {
    await recordFinancialOccurrence({
      type: 'troca_modalidade_pendente_corretora',
      dedupKey: `modality_change:${rows[0].id}`,
      cotacaoId: params.cotacaoId,
      paymentOrderId: order.id,
      severity: 'warning',
      details: { requestId: rows[0].id, to: params.toBillingType, installments: params.toInstallments },
    });
  }
  return { ok: true as const, requestId: rows[0].id, decision };
}

/**
 * Registra a decisão da corretora/administração. A verificação de permissão hierárquica deve ser
 * feita pela rota chamadora com os vínculos reais do banco (nunca com dados enviados pelo cliente).
 * A aprovação não reinicia a tolerância nem altera o vencimento original.
 */
export async function decideModalityChangeRequest(params: {
  requestId: string;
  approve: boolean;
  decidedBy: string;
  note?: string | null;
}) {
  const rows = await sql<{ id: string; status: string }[]>`
    UPDATE payment_modality_change_requests
    SET status = ${params.approve ? 'approved' : 'rejected'}, decided_by = ${params.decidedBy},
        decided_at = NOW(), decision_note = ${params.note || null}, updated_at = NOW()
    WHERE id = ${params.requestId} AND status = 'pending_broker_review'
    RETURNING id, status
  `;
  if (!rows[0]) return { ok: false as const, error: 'Solicitação inexistente ou já decidida.' };
  return { ok: true as const, status: rows[0].status };
}
