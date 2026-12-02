import type postgres from 'postgres';
import { sql } from '../pg';
import { logger } from '../logger';
import { getSystemSetting } from '../system-settings';

type Db = postgres.Sql | postgres.TransactionSql;

/**
 * Chave de ativação da arquitetura v2. DESLIGADA por padrão: enquanto não for homologada,
 * todas as novas cobranças seguem o fluxo legado inalterado.
 *   system_settings.billing_v2_enabled = 'true'  (ou env BILLING_V2_ENABLED=true)
 */
export async function isBillingV2Enabled(): Promise<boolean> {
  try {
    const value = await getSystemSetting('billing_v2_enabled', process.env.BILLING_V2_ENABLED || 'false');
    return String(value).trim().toLowerCase() === 'true';
  } catch {
    return false;
  }
}

export type OccurrenceType =
  | 'pagamento_apos_cancelamento'
  | 'pagamento_entrada_apos_prazo'
  | 'cancelamento_revertido_pagamento_no_prazo'
  | 'contrato_cancelado_inadimplencia_entrada'
  | 'contrato_cancelado_inadimplencia_recorrente'
  | 'estorno_total'
  | 'estorno_parcial'
  | 'estorno_em_processamento'
  | 'chargeback'
  | 'cartao_recusado_analise_risco'
  | 'cartao_em_analise_risco'
  | 'saldo_falha_emissao'
  | 'saldo_divergencia_conciliacao'
  | 'saldo_vencimento_divergente'
  | 'troca_modalidade_pendente_corretora'
  | 'boleto_registro_cancelado';

export interface RecordOccurrenceInput {
  type: OccurrenceType;
  dedupKey: string;
  cotacaoId?: string | null;
  paymentOrderId?: string | null;
  paymentInstallmentId?: string | null;
  externalPaymentId?: string | null;
  severity?: 'info' | 'warning' | 'critical';
  amount?: number | null;
  details?: Record<string, unknown>;
}

/**
 * Registra uma ocorrência financeira para análise (corretora/administração). Idempotente pela
 * dedup_key: reenvios do mesmo webhook ou execuções repetidas do cron não duplicam registros.
 * Ponto de integração do futuro sistema de tickets (coluna ticket_id reservada).
 */
export async function recordFinancialOccurrence(input: RecordOccurrenceInput, db: Db = sql): Promise<boolean> {
  try {
    const rows = await db<{ id: string }[]>`
      INSERT INTO financial_occurrences (
        cotacao_id, payment_order_id, payment_installment_id, external_payment_id,
        occurrence_type, severity, amount, details, dedup_key
      ) VALUES (
        ${input.cotacaoId || null}, ${input.paymentOrderId || null}, ${input.paymentInstallmentId || null},
        ${input.externalPaymentId || null}, ${input.type}, ${input.severity || 'warning'},
        ${input.amount ?? null}, ${JSON.stringify(input.details || {})}::jsonb, ${input.dedupKey}
      )
      ON CONFLICT (dedup_key) DO NOTHING
      RETURNING id
    `;
    if (rows.length > 0) {
      logger.warn({ type: input.type, cotacaoId: input.cotacaoId, dedupKey: input.dedupKey }, 'billing_v2.occurrence.recorded');
    }
    return rows.length > 0;
  } catch (err) {
    // Ocorrência nunca deve derrubar o processamento financeiro principal.
    logger.error({ err, type: input.type, cotacaoId: input.cotacaoId }, 'billing_v2.occurrence.record_failed');
    return false;
  }
}

/**
 * Copia integralmente para financial_record_archive as linhas financeiras de uma cotação
 * (ou de uma ordem específica) ANTES de rotinas de manutenção que removem registros localmente.
 * Deve ser chamada dentro da mesma transação do DELETE.
 */
export async function archiveFinancialRecords(
  tx: Db,
  params: { cotacaoId: string; orderId?: string | null; reason: string }
): Promise<void> {
  if (params.orderId) {
    await tx`
      INSERT INTO financial_record_archive (source_table, source_id, cotacao_id, reason, payload)
      SELECT 'payment_installments', pi.id, pi.cotacao_id, ${params.reason}, to_jsonb(pi)
      FROM payment_installments pi WHERE pi.payment_order_id = ${params.orderId}
    `;
    await tx`
      INSERT INTO financial_record_archive (source_table, source_id, cotacao_id, reason, payload)
      SELECT 'payment_orders', po.id, po.cotacao_id, ${params.reason}, to_jsonb(po)
      FROM payment_orders po WHERE po.id = ${params.orderId}
    `;
    return;
  }
  await tx`
    INSERT INTO financial_record_archive (source_table, source_id, cotacao_id, reason, payload)
    SELECT 'payment_installments', pi.id, pi.cotacao_id, ${params.reason}, to_jsonb(pi)
    FROM payment_installments pi WHERE pi.cotacao_id = ${params.cotacaoId}
  `;
  await tx`
    INSERT INTO financial_record_archive (source_table, source_id, cotacao_id, reason, payload)
    SELECT 'payment_orders', po.id, po.cotacao_id, ${params.reason}, to_jsonb(po)
    FROM payment_orders po WHERE po.cotacao_id = ${params.cotacaoId}
  `;
}

/** Retorna o modelo de cobrança da ordem da cotação ('legacy' quando não houver ordem). */
export async function getBillingModelForQuote(cotacaoId: string, db: Db = sql): Promise<string> {
  const [row] = await db<{ billing_model: string | null }[]>`
    SELECT billing_model FROM payment_orders WHERE cotacao_id = ${cotacaoId} LIMIT 1
  `;
  return row?.billing_model || 'legacy';
}
