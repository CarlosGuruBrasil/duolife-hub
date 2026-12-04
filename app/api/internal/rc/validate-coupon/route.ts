import { NextRequest } from 'next/server';
import { isInternalAuthorized } from '@/lib/internal-auth';
import { logger } from '@/lib/logger';
import { validateRcCoupon } from '@/lib/rc-service';

export async function POST(request: NextRequest) {
  if (!isInternalAuthorized(request)) {
    return Response.json({ error: 'Acesso não autorizado.' }, { status: 401 });
  }

  try {
    const body = (await request.json().catch(() => null)) as { code?: string } | null;
    const result = await validateRcCoupon(body?.code ?? '');
    if (!result.ok) {
      return Response.json({ ok: false, error: result.error }, { status: result.status });
    }
    return Response.json(result);
  } catch (err) {
    logger.error({ err }, 'api.internal.rc.validate-coupon.failed');
    return Response.json({ error: 'Erro interno ao validar cupom' }, { status: 500 });
  }
}
