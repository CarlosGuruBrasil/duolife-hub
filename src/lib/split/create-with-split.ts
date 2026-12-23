import { createAsaasPayment, type AsaasCreateResult } from '@/lib/billing-v2/asaas-client';
import { logger } from '@/lib/logger';
import type { BuildSplitResult } from '@/lib/split/builder';
import { recordSplitLog, type SplitBillingRole } from '@/lib/split/log';
import { markWalletsConfirmed } from '@/lib/split/wallets';

// Motivos que são ruído (split desligado ou cotação antiga): não geram linha de log.
const SILENT_REASONS = new Set(['desligado', 'tabela_sem_split', 'sem_snapshot']);
// O Asaas recusou por causa do split/carteira (e não por outro dado da cobrança).
export function isSilentSplitReason(reason: string): boolean {
  return SILENT_REASONS.has(reason);
}

const SPLIT_REJECTION = /split|wallet|carteira/i;

/**
 * Cria a cobrança no Asaas com o split decidido. Falha de split nunca impede o cliente de pagar:
 * se o Asaas recusar o split, reemite SEM split uma vez e deixa registrado para revisão.
 */
export async function createPaymentWithSplit(
  payload: Record<string, unknown>,
  decision: BuildSplitResult,
  ctx: { cotacaoId: string; billingRole: SplitBillingRole },
  deps: { fetchImpl?: typeof fetch } = {}
): Promise<AsaasCreateResult> {
  if (!decision.apply) {
    const result = await createAsaasPayment(payload, deps);
    if (result.kind === 'created' && !SILENT_REASONS.has(decision.reason)) {
      await recordSplitLog({
        cotacaoId: ctx.cotacaoId,
        asaasPaymentId: result.body.id,
        billingRole: ctx.billingRole,
        status: 'sem_split',
        reason: decision.reason,
      });
    }
    return result;
  }

  const result = await createAsaasPayment({ ...payload, split: decision.split }, deps);

  if (result.kind === 'created') {
    await recordSplitLog({
      cotacaoId: ctx.cotacaoId,
      asaasPaymentId: result.body.id,
      billingRole: ctx.billingRole,
      status: 'aplicado',
      split: decision.split,
    });
    try {
      await markWalletsConfirmed(decision.split.map((s) => s.walletId));
    } catch (err) {
      logger.warn({ err }, 'split.create.confirmar_carteiras_falhou');
    }
    return result;
  }

  if (result.kind === 'rejected' && SPLIT_REJECTION.test(result.error)) {
    logger.warn({ cotacaoId: ctx.cotacaoId, error: result.error }, 'split.create.recusado_reemitindo_sem_split');
    const retry = await createAsaasPayment(payload, deps);
    await recordSplitLog({
      cotacaoId: ctx.cotacaoId,
      asaasPaymentId: retry.kind === 'created' ? retry.body.id : null,
      billingRole: ctx.billingRole,
      status: 'pendente_revisao',
      reason: 'split_recusado',
      split: decision.split,
      error: result.error,
    });
    return retry;
  }

  if (result.kind === 'unknown') {
    await recordSplitLog({
      cotacaoId: ctx.cotacaoId,
      billingRole: ctx.billingRole,
      status: 'pendente_revisao',
      reason: 'resultado_incerto',
      split: decision.split,
      error: result.error,
    });
  }
  return result;
}
