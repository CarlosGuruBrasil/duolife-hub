import { NextRequest } from 'next/server';
import { z } from 'zod';
import { verifyAdminAuth, isPlatformAdmin, unauthorized } from '@/lib/auth';
import { setAsaasSyncReviewStatus } from '@/lib/asaas-sync-review';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  reviewed: z.boolean(),
  outcome: z.enum(['ok', 'problema']).nullable().optional(),
  note: z.string().max(2000).nullable().optional(),
});

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const admin = await verifyAdminAuth();
  if (!admin || !isPlatformAdmin(admin)) return unauthorized();

  const { id } = await params;
  const parsed = bodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return Response.json({ ok: false, error: 'Dados inválidos' }, { status: 400 });
  }

  try {
    const found = await setAsaasSyncReviewStatus({
      id,
      reviewed: parsed.data.reviewed,
      outcome: parsed.data.outcome ?? null,
      note: parsed.data.note?.trim() || null,
      reviewer: admin.name || admin.email,
    });
    if (!found) return Response.json({ ok: false, error: 'Revisão não encontrada' }, { status: 404 });
    return Response.json({ ok: true });
  } catch (err) {
    logger.error({ err, id }, 'api.admin.sync.asaas.revisoes.update_failed');
    return Response.json({ ok: false, error: 'Erro ao atualizar revisão' }, { status: 500 });
  }
}
