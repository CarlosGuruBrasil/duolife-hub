import { NextRequest } from 'next/server';
import { isInternalAuthorized } from '@/lib/internal-auth';
import { logger } from '@/lib/logger';
import { sql } from '@/lib/pg';
import { generateRcContract } from '@/lib/rc-service';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!isInternalAuthorized(request)) {
    return Response.json({ error: 'Acesso não autorizado.' }, { status: 401 });
  }

  const { id } = await params;

  try {
    const [cotacao] = await sql`SELECT * FROM cotacoes WHERE id = ${id} LIMIT 1`;
    if (!cotacao) {
      return Response.json({ error: 'Cotação não encontrada' }, { status: 404 });
    }

    const result = await generateRcContract(cotacao);
    if (!result.ok) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    return Response.json(result);
  } catch (err) {
    logger.error({ err, cotacaoId: id }, 'api.internal.rc.generate-contract.failed');
    return Response.json({ error: 'Erro interno ao gerar contrato no ZapSign' }, { status: 500 });
  }
}
