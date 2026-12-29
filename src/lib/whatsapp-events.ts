import { logger } from '@/lib/logger';
import { parseJsonbField } from '@/lib/json-safe';
import { dispatchDomainEvent } from '@/lib/triggers/dispatcher';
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

    // Grava antes de enviar: se o WhatsApp estiver fora do ar, o evento fica pendente em vez de se perder.
    let eventoId: string | null = null;
    try {
      const [criado] = await sql<{ id: string }[]>`
        INSERT INTO whatsapp_events (cotacao_id, event, next_attempt_at)
        VALUES (${String(cotacao.id)}, ${event}, NOW() + make_interval(mins => ${RESERVA_MIN}))
        RETURNING id
      `;
      eventoId = criado?.id ?? null;
    } catch {
      logger.warn({ event, cotacaoId }, 'whatsapp-events.sem-registro');
    }

    const status = await enviar(event, cotacao);
    if (eventoId) {
      await registrar(eventoId, 0, status, event, String(cotacao.id));
      // Aproveita para reenviar o que ficou para trás (não depende só do agendador).
      void drainWhatsappEvents(5).catch(() => {});
    } else if (!enviado(status)) {
      logger.warn({ event, cotacaoId, status }, 'whatsapp-events.rejected');
    }
  } catch {
    try {
      logger.warn({ event, cotacaoId }, 'whatsapp-events.failed');
    } catch {
      /* nunca lança */
    }
  }
}

// Espera antes de cada nova tentativa; esgotada a lista (cerca de 22 h), a equipe é avisada.
const ATRASOS_MIN = [1, 5, 15, 60, 180, 360, 720];
// Enquanto a primeira tentativa está em andamento, o reenvio não pega a mesma linha.
const RESERVA_MIN = 5;

const enviado = (status: number | null) => status !== null && status >= 200 && status < 300;
const recusaDefinitiva = (status: number | null) =>
  status !== null && status >= 400 && status < 500 && ![401, 403, 408, 429].includes(status);

/** Uma tentativa de envio. Devolve o HTTP, ou null em erro de rede/timeout. */
async function enviar(event: string, cotacao: Record<string, any>): Promise<number | null> {
  const cd = parseJsonbField<Record<string, any>>(cotacao.client_data);
  try {
    const res = await fetch((process.env.WHATSAPP_EVENTS_URL || '').trim(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${(process.env.WHATSAPP_EVENTS_TOKEN || '').trim()}`,
      },
      body: JSON.stringify({
        event,
        cotacaoId: String(cotacao.id),
        ticketId: String(cotacao.external_ref).slice(WHATSAPP_REF_PREFIX.length),
        status: String(cotacao.status || ''),
        signUrl: str(cd.signUrl),
        linkBoleto: str(cd.linkBoleto),
        // O token do documento de assinatura fica em client_data.contratoToken (docToken em dados antigos).
        docToken: str(cd.contratoToken) || str(cd.docToken) || str(cd.tokenZapsign),
      }),
      signal: AbortSignal.timeout(6000),
      redirect: 'error',
    });
    return res.ok ? (res.status || 200) : res.status;
  } catch {
    return null;
  }
}

async function registrar(id: string, anteriores: number, http: number | null, event: string, cotacaoId: string) {
  const tentativas = anteriores + 1;
  const atraso = enviado(http) || recusaDefinitiva(http) ? undefined : ATRASOS_MIN[tentativas - 1];
  const status = enviado(http) ? 'enviado' : atraso === undefined ? 'esgotado' : 'pendente';
  try {
    await sql`
      UPDATE whatsapp_events
         SET status = ${status},
             attempts = ${tentativas},
             last_status = ${http},
             next_attempt_at = NOW() + make_interval(mins => ${atraso ?? 0}),
             sent_at = ${status === 'enviado' ? new Date() : null}
       WHERE id = ${id}
    `;
  } catch {
    logger.warn({ event, cotacaoId }, 'whatsapp-events.registro-falhou');
  }
  if (status === 'esgotado') await alertarEquipe(event, cotacaoId, tentativas, http);
  return status;
}

async function alertarEquipe(event: string, cotacaoId: string, tentativas: number, http: number | null) {
  logger.error({ event, cotacaoId, tentativas, status: http }, 'whatsapp-events.esgotado');
  const base = (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || 'https://duolife.com.br').replace(/\/$/, '');
  try {
    await dispatchDomainEvent('WHATSAPP_AVISO_FALHOU', {
      eventType: 'WHATSAPP_AVISO_FALHOU',
      contextId: cotacaoId,
      cotacao: { id: cotacaoId },
      dados: {
        cotacao_id: cotacaoId,
        aviso_evento: event,
        aviso_tentativas: String(tentativas),
        aviso_link: `${base}/portal/cotacoes/${encodeURIComponent(cotacaoId)}`,
      },
    });
  } catch {
    logger.error({ event, cotacaoId }, 'whatsapp-events.alerta-falhou');
  }
}

/** Reenvia os eventos pendentes cuja hora chegou. Seguro rodar em paralelo. */
export async function drainWhatsappEvents(limite = 20) {
  const resumo = { processados: 0, enviados: 0, pendentes: 0, esgotados: 0 };
  if (!process.env.WHATSAPP_EVENTS_URL || !process.env.WHATSAPP_EVENTS_TOKEN) return resumo;

  const linhas = await sql<{ id: string; attempts: number; event: string; cotacao_id: string }[]>`
    UPDATE whatsapp_events
       SET next_attempt_at = NOW() + make_interval(mins => ${RESERVA_MIN})
     WHERE id IN (
       SELECT id FROM whatsapp_events
        WHERE status = 'pendente' AND next_attempt_at <= NOW()
        ORDER BY next_attempt_at
        LIMIT ${limite}
        FOR UPDATE SKIP LOCKED
     )
    RETURNING id, attempts, event, cotacao_id
  `;

  for (const linha of linhas) {
    const [cotacao] = await sql<Record<string, any>[]>`SELECT * FROM cotacoes WHERE id = ${linha.cotacao_id} LIMIT 1`;
    // Cotação apagada: não há o que reenviar, e a equipe precisa saber.
    const http = cotacao ? await enviar(linha.event, cotacao) : 410;
    const status = await registrar(linha.id, linha.attempts, http, linha.event, linha.cotacao_id);
    resumo.processados += 1;
    if (status === 'enviado') resumo.enviados += 1;
    else if (status === 'pendente') resumo.pendentes += 1;
    else resumo.esgotados += 1;
  }
  return resumo;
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
