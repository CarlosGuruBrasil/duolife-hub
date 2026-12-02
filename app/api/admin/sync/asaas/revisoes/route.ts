import { NextRequest } from 'next/server';
import { verifyAdminAuth, isPlatformAdmin, unauthorized } from '@/lib/auth';
import { listAsaasSyncReviews } from '@/lib/asaas-sync-review';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

const STATUS = new Set(['pendente', 'revisado', 'todos']);
const SOURCES = new Set(['lote', 'lote_pendencias', 'manual_admin', 'manual_portal']);

export async function GET(req: NextRequest) {
  const admin = await verifyAdminAuth();
  if (!admin || !isPlatformAdmin(admin)) return unauthorized();

  const url = new URL(req.url);
  const statusParam = url.searchParams.get('status') || 'pendente';
  const status = (STATUS.has(statusParam) ? statusParam : 'pendente') as 'pendente' | 'revisado' | 'todos';
  const sourceParam = url.searchParams.get('source');
  const source = sourceParam && SOURCES.has(sourceParam) ? sourceParam : null;
  const runId = url.searchParams.get('runId')?.slice(0, 64) || null;
  const search = url.searchParams.get('q')?.slice(0, 120) || null;
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
  const pageSize = Math.min(100, Math.max(5, Number(url.searchParams.get('pageSize')) || 25));

  try {
    const data = await listAsaasSyncReviews({ status, source, runId, search, page, pageSize });
    return Response.json({ ok: true, page, pageSize, ...data });
  } catch (err) {
    logger.error({ err }, 'api.admin.sync.asaas.revisoes.list_failed');
    return Response.json(
      { ok: false, error: 'Erro ao listar revisões. Verifique se a migração 032 foi aplicada.' },
      { status: 500 }
    );
  }
}
