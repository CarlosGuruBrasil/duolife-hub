import { sql } from '@/lib/pg';
import { logger } from '@/lib/logger';
import type { SplitEntry } from '@/lib/split/calc';
import { notifySplitReview } from '@/lib/split/notify';

export type SplitBillingRole = 'single' | 'entry' | 'balance' | 'installment' | 'webhook';
export type SplitLogStatus = 'aplicado' | 'sem_split' | 'pendente_revisao';

/** Grava o que aconteceu com o split de uma cobrança. Nunca lança: o log não pode derrubar a emissão. */
export async function recordSplitLog(e: {
  cotacaoId: string;
  asaasPaymentId?: string | null;
  billingRole: SplitBillingRole;
  status: SplitLogStatus;
  reason?: string;
  split?: SplitEntry[];
  error?: string;
}): Promise<void> {
  try {
    await sql`
      INSERT INTO asaas_split_log (cotacao_id, asaas_payment_id, billing_role, status, reason, split, error)
      VALUES (${e.cotacaoId}, ${e.asaasPaymentId ?? null}, ${e.billingRole}, ${e.status}, ${e.reason ?? null},
              ${e.split ? sql.json(e.split as any) : null}, ${e.error ?? null})
    `;
  } catch (err) {
    logger.warn({ err, cotacaoId: e.cotacaoId }, 'split.log.falha_ao_gravar');
    return;
  }
  // Caso em Revisão: avisa a equipe por e-mail (nunca derruba a emissão nem o webhook).
  if (e.status === 'pendente_revisao') {
    try {
      await notifySplitReview({ cotacaoId: e.cotacaoId, asaasPaymentId: e.asaasPaymentId ?? null, reason: e.reason ?? null, error: e.error ?? null });
    } catch (err) {
      logger.warn({ err, cotacaoId: e.cotacaoId }, 'split.log.falha_ao_avisar');
    }
  }
}
