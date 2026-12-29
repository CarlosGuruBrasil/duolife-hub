import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminAuth } from '@/lib/auth';
import { verifyWebhookToken } from '@/lib/webhook-auth';
import { getSystemSetting } from '@/lib/system-settings';
import { logger } from '@/lib/logger';
import { sql } from '@/lib/pg';
import { drainWhatsappEvents } from '@/lib/whatsapp-events';
import { drainWorkSystemEvents } from '@/lib/worksystem-sync';

/**
 * Reenvia ao WorkSystem (e ao WhatsApp) os eventos que falharam e devolve o resumo do registro.
 *
 * Acesso: `Authorization: Bearer <CRON_SECRET>` (ou `x-cron-secret`) para o agendador,
 * ou sessão de administrador. Sem credencial: 401 (esta rota não é pública).
 * Mesmo sem agendador, cada novo evento da Net4Life já reenvia até 5 pendentes.
 */
export const dynamic = 'force-dynamic';

async function autorizado(req: NextRequest): Promise<boolean> {
  const segredo = (await getSystemSetting('CRON_SECRET', process.env.CRON_SECRET || '')).trim();
  const auth = req.headers.get('authorization') || '';
  const informado = (auth.startsWith('Bearer ') ? auth.slice(7).trim() : '') || (req.headers.get('x-cron-secret') || '').trim();
  if (segredo && informado && verifyWebhookToken(informado, segredo)) return true;
  return Boolean(await verifyAdminAuth());
}

async function tratar(req: NextRequest) {
  if (!(await autorizado(req))) {
    return NextResponse.json({ error: 'Não autorizado.' }, { status: 401 });
  }
  try {
    const reenvio = req.nextUrl.searchParams.get('somenteResumo') === '1'
      ? null
      : await drainWorkSystemEvents(50);
    // O mesmo agendamento reenvia os avisos ao WhatsApp (contrato, boleto).
    const whatsapp = req.nextUrl.searchParams.get('somenteResumo') === '1' ? null : await drainWhatsappEvents(50);
    const porStatus = await sql<{ status: string; total: string }[]>`
      SELECT status, COUNT(*)::text AS total FROM worksystem_events GROUP BY status
    `;
    const problemas = await sql<Record<string, unknown>[]>`
      SELECT id, cotacao_id, event, status, attempts, last_status, last_error, next_attempt_at, created_at
        FROM worksystem_events
       WHERE status <> 'enviado'
       ORDER BY created_at DESC
       LIMIT 20
    `;
    return NextResponse.json({
      ok: true,
      reenvio,
      whatsapp,
      registro: Object.fromEntries(porStatus.map((l) => [l.status, Number(l.total)])),
      problemas,
    });
  } catch (err) {
    logger.error({ err }, 'cron.worksystem-eventos.falhou');
    return NextResponse.json({ error: 'Erro ao reenviar eventos.' }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  return tratar(req);
}

export async function POST(req: NextRequest) {
  return tratar(req);
}
