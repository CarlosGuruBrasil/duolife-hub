import { dispatchDomainEvent } from '@/lib/triggers/dispatcher';
import { logger } from '@/lib/logger';

/**
 * Avisa a equipe que um repasse do split precisa de tratamento manual.
 * Sai pelo motor de Gatilhos & Fluxos (evento SPLIT_EM_REVISAO): quem recebe e o texto
 * se editam em Admin → Gatilhos & Fluxos (padrão: supervisor@worknetseguros.com.br e marketing@net4life.com.br).
 * Nunca lança: o aviso não pode derrubar emissão nem webhook.
 */
export async function notifySplitReview(c: {
  cotacaoId: string | null;
  asaasPaymentId?: string | null;
  reason?: string | null;
  error?: string | null;
}): Promise<void> {
  try {
    const base = (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || 'https://duolife.com.br').replace(/\/$/, '');
    const r = await dispatchDomainEvent('SPLIT_EM_REVISAO', {
      eventType: 'SPLIT_EM_REVISAO',
      contextId: c.cotacaoId ?? undefined,
      ...(c.cotacaoId ? { cotacao: { id: c.cotacaoId } } : {}),
      dados: {
        split_referencia: c.cotacaoId ? `cotação ${c.cotacaoId}` : `cobrança ${c.asaasPaymentId || '—'}`,
        split_cobranca_id: c.asaasPaymentId || '—',
        split_motivo: c.reason || '—',
        split_detalhe: c.error || '—',
        split_link: `${base}/admin/split`,
      },
    });
    if (r?.errors?.length) logger.warn({ cotacaoId: c.cotacaoId, errors: r.errors }, 'split.notify.erros_no_envio');
  } catch (err) {
    logger.warn({ err, cotacaoId: c.cotacaoId }, 'split.notify.falha');
  }
}
