import { logger } from '@/lib/logger';
import { parseJsonbField } from '@/lib/json-safe';
import { sql } from '@/lib/pg';
import type { WorkSystemEventType } from '@/lib/worksystem-sync';

const WHATSAPP_REF_PREFIX = 'whatsapp:';

export type WhatsappEventType = WorkSystemEventType | 'cadastral_conflict_resolved';

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v : null;
}

/**
 * Avisa o serviço de WhatsApp sobre mudanças de uma cotação criada por ele (external_ref 'whatsapp:<ticket>').
 * Nunca lança. Corpo sem PII: só os campos abaixo. Não loga token nem URL.
 */
export async function notifyWhatsappEvent(params: {
  event: WhatsappEventType;
  cotacao: Record<string, any>;
}): Promise<void> {
  const { event } = params;
  const cotacaoId = params.cotacao?.id;
  try {
    const url = (process.env.WHATSAPP_EVENTS_URL || '').trim();
    const token = (process.env.WHATSAPP_EVENTS_TOKEN || '').trim();
    if (!url || !token || !/^https?:\/\//i.test(url)) return;

    let cotacao: Record<string, any> = params.cotacao || {};
    // Callers (webhooks) mandam linha parcial: completa pelo id quando external_ref não veio.
    if (cotacao.external_ref === undefined && cotacaoId) {
      const [row] = await sql<Record<string, any>[]>`SELECT * FROM cotacoes WHERE id = ${cotacaoId} LIMIT 1`;
      cotacao = { ...row, ...cotacao, external_ref: row?.external_ref };
    }

    const ref = cotacao.external_ref;
    if (typeof ref !== 'string' || !ref.startsWith(WHATSAPP_REF_PREFIX)) return;

    const cd = parseJsonbField<Record<string, any>>(cotacao.client_data);
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        event,
        cotacaoId: String(cotacao.id),
        ticketId: ref.slice(WHATSAPP_REF_PREFIX.length),
        status: String(cotacao.status || ''),
        signUrl: str(cd.signUrl),
        linkBoleto: str(cd.linkBoleto),
        // O token do documento de assinatura fica em client_data.contratoToken (docToken em dados antigos).
        docToken: str(cd.contratoToken) || str(cd.docToken) || str(cd.tokenZapsign),
      }),
      signal: AbortSignal.timeout(6000),
      redirect: 'error',
    });
    if (!res.ok) logger.warn({ event, cotacaoId, status: res.status }, 'whatsapp-events.rejected');
  } catch {
    try {
      logger.warn({ event, cotacaoId }, 'whatsapp-events.failed');
    } catch {
      /* nunca lança */
    }
  }
}

/**
 * Relê a cotação já gravada e emite o evento (não aciona o WorkSystem). Fire and forget: nunca lança.
 */
export async function emitWhatsappEventById(event: WhatsappEventType, cotacaoId: string | null | undefined): Promise<void> {
  try {
    if (!cotacaoId || !process.env.WHATSAPP_EVENTS_URL || !process.env.WHATSAPP_EVENTS_TOKEN) return;
    const [row] = await sql<Record<string, any>[]>`SELECT * FROM cotacoes WHERE id = ${cotacaoId} LIMIT 1`;
    if (!row) return;
    await notifyWhatsappEvent({ event, cotacao: row });
  } catch {
    /* nunca lança */
  }
}
