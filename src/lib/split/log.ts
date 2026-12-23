import { sql } from '@/lib/pg';
import { logger } from '@/lib/logger';
import type { SplitEntry } from '@/lib/split/calc';
import { notifySplitReview } from '@/lib/split/notify';

export type SplitBillingRole = 'single' | 'entry' | 'balance' | 'installment' | 'webhook';
export type SplitLogStatus = 'aplicado' | 'sem_split' | 'pendente_revisao';

/** Grava o que aconteceu com o split de uma cobrança. Nunca lança: o log não pode derrubar a emissão. */
export async function recordSplitLog(e: {
  cotacaoId: string | null;
  asaasPaymentId?: string | null;
  billingRole: SplitBillingRole;
  status: SplitLogStatus;
  reason?: string;
  split?: SplitEntry[];
  error?: string;
}): Promise<void> {
  let logId: number | null = null;
  try {
    const rows = await sql<{ id: number }[]>`
      INSERT INTO asaas_split_log (cotacao_id, asaas_payment_id, billing_role, status, reason, split, error)
      VALUES (${e.cotacaoId}, ${e.asaasPaymentId ?? null}, ${e.billingRole}, ${e.status}, ${e.reason ?? null},
              ${e.split ? sql.json(e.split as any) : null}, ${e.error ?? null})
      RETURNING id
    `;
    logId = rows?.[0]?.id ?? null;
  } catch (err) {
    logger.warn({ err, cotacaoId: e.cotacaoId }, 'split.log.falha_ao_gravar');
    return;
  }
  if (e.status !== 'pendente_revisao') return;
  // Caso em Revisão: avisa a equipe por e-mail, sem segurar a emissão nem o webhook.
  // O Asaas manda um evento por destino: só o primeiro caso aberto da cobrança avisa.
  try {
    if (logId !== null && e.asaasPaymentId) {
      const [prev] = await sql<{ n: number }[]>`
        SELECT COUNT(*)::int AS n FROM asaas_split_log
        WHERE asaas_payment_id = ${e.asaasPaymentId} AND status = 'pendente_revisao' AND resolved_at IS NULL AND id < ${logId}
      `;
      if (Number(prev?.n ?? 0) > 0) return;
    }
  } catch (err) {
    logger.warn({ err, cotacaoId: e.cotacaoId }, 'split.log.falha_dedupe_aviso');
  }
  void notifySplitReview({ cotacaoId: e.cotacaoId, asaasPaymentId: e.asaasPaymentId ?? null, reason: e.reason ?? null, error: e.error ?? null }).catch((err) =>
    logger.warn({ err, cotacaoId: e.cotacaoId }, 'split.log.falha_ao_avisar')
  );
}
