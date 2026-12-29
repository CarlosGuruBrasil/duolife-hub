import { NextRequest } from 'next/server';
import { isInternalAuthorized } from '@/lib/internal-auth';
import { logger } from '@/lib/logger';
import { listNet4LifeRcPartners } from '@/lib/rc-partners';
import { ensureSchema } from '@/lib/schema';

export async function GET(request: NextRequest) {
  if (!isInternalAuthorized(request)) {
    return Response.json({ error: 'Acesso não autorizado.' }, { status: 401 });
  }
  try {
    await ensureSchema();
    return Response.json({ ok: true, parceiros: await listNet4LifeRcPartners() });
  } catch (err) {
    logger.error({ err }, 'api.internal.rc.partners.list_failed');
    return Response.json({ error: 'Erro interno ao listar parceiros' }, { status: 500 });
  }
}
