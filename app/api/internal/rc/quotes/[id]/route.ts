import { NextRequest } from 'next/server';
import { isInternalAuthorized } from '@/lib/internal-auth';
import { logger } from '@/lib/logger';
import { getRcQuoteDetail } from '@/lib/rc-service';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!isInternalAuthorized(request)) {
    return Response.json({ error: 'Acesso não autorizado.' }, { status: 401 });
  }

  const { id } = await params;

  try {
    const cotacao = await getRcQuoteDetail(id);
    if (!cotacao) {
      return Response.json({ error: 'Cotação não encontrada' }, { status: 404 });
    }
    return Response.json({ ok: true, cotacao });
  } catch (err) {
    logger.error({ err, cotacaoId: id }, 'api.internal.rc.quotes.detail_failed');
    return Response.json({ error: 'Erro interno ao buscar detalhes da cotação RC' }, { status: 500 });
  }
}
