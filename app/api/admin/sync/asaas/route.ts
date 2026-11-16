import { NextRequest } from 'next/server';
import { verifyAdminAuth, unauthorized } from '@/lib/auth';
import { getAsaasSyncStatus, reconcileAsaasBatch } from '@/lib/asaas-sync';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

export async function GET() {
  const admin = await verifyAdminAuth();
  if (!admin) return unauthorized();

  try {
    const status = await getAsaasSyncStatus();
    return Response.json({ ok: true, status });
  } catch (err) {
    logger.error({ err }, 'api.admin.sync.asaas.status_failed');
    return Response.json({ ok: false, error: 'Erro ao consultar status Asaas' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const admin = await verifyAdminAuth();
  if (!admin) return unauthorized();

  try {
    const body = await req.json().catch(() => ({}));
    const limit = typeof body.limit === 'number' ? Math.max(1, Math.min(body.limit, 500)) : 100;
    const onlyPending = body.onlyPending !== false;

    // O botão "Sincronizar Asaas" NUNCA dispara e-mails, avisos ou cobranças: só lê o Asaas e
    // atualiza cobranças/status locais. O valor vindo do cliente é ignorado de propósito.
    const result = await reconcileAsaasBatch({
      limit,
      onlyPending,
      skipNotifications: true,
      source: 'lote',
      triggeredBy: admin.name || admin.email,
    });

    // `details` completo é pesado; devolve só o necessário para o modal.
    const { details, ...summary } = result;
    const failures = details
      .filter((d) => d.error)
      .map((d) => ({ cotacaoId: d.cotacaoId, clientName: d.clientName ?? null, error: d.error }));
    const changedItems = details
      .filter((d) => d.changed)
      .map((d) => ({ cotacaoId: d.cotacaoId, clientName: d.clientName ?? null, statusBefore: d.statusBefore, statusAfter: d.statusAfter }));

    return Response.json({ ok: true, ...summary, failures, changedItems });
  } catch (err) {
    logger.error({ err }, 'api.admin.sync.asaas.batch_failed');
    return Response.json({ ok: false, error: 'Erro ao processar reconciliação em lote com Asaas' }, { status: 500 });
  }
}
