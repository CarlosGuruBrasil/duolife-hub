import { sql } from '@/lib/pg';
import { logger } from '@/lib/logger';
import type { SplitEntry } from '@/lib/split/calc';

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
              ${e.split ? JSON.stringify(e.split) : null}::jsonb, ${e.error ?? null})
    `;
  } catch (err) {
    logger.warn({ err, cotacaoId: e.cotacaoId }, 'split.log.falha_ao_gravar');
  }
}
