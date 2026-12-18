import { NextRequest } from 'next/server';
import { isInternalAuthorized } from '@/lib/internal-auth';
import { logger } from '@/lib/logger';
import { generateRcContract, getNet4LifeRcQuoteById } from '@/lib/rc-service';
import { precoErrorResponse } from '@/lib/pricing';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!isInternalAuthorized(request)) {
    return Response.json({ error: 'Acesso não autorizado.' }, { status: 401 });
  }

  const { id } = await params;

  try {
    const cotacao = await getNet4LifeRcQuoteById(id);
    if (!cotacao) {
      return Response.json({ error: 'Cotação não encontrada' }, { status: 404 });
    }

    const result = await generateRcContract(cotacao);
    if (!result.ok) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    return Response.json(result);
  } catch (err) {
    const respostaPreco = precoErrorResponse(err);
    if (respostaPreco) return respostaPreco;
    logger.error({ err, cotacaoId: id }, 'api.internal.rc.generate-contract.failed');
    return Response.json({ error: 'Erro interno ao gerar contrato no ZapSign' }, { status: 500 });
  }
}
