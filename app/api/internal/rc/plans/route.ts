import { NextRequest } from 'next/server';
import { isInternalAuthorized } from '@/lib/internal-auth';
import { logger } from '@/lib/logger';
import { listRcPlansAndPpe } from '@/lib/rc-service';

export async function GET(request: NextRequest) {
  if (!isInternalAuthorized(request)) {
    return Response.json({ error: 'Acesso não autorizado.' }, { status: 401 });
  }

  try {
    const { planos, cargosPpe } = await listRcPlansAndPpe();
    return Response.json({ ok: true, planos, cargosPpe });
  } catch (err) {
    logger.error({ err }, 'api.internal.rc.plans.failed');
    return Response.json({ error: 'Erro interno ao buscar planos de RC' }, { status: 500 });
  }
}
