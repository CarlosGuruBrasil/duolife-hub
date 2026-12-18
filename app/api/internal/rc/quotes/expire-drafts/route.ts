import { NextRequest } from 'next/server';
import { z } from 'zod';
import { isInternalAuthorized } from '@/lib/internal-auth';
import { logger } from '@/lib/logger';
import { sql } from '@/lib/pg';
import { ensureSchema } from '@/lib/schema';

// Mínimo de 7 dias: um valor menor por engano apagaria rascunhos ainda recentes.
const bodySchema = z.object({
  days: z.number().int().min(7).max(365).default(30),
});

/**
 * Expira e anonimiza rascunhos do WhatsApp abandonados (LGPD). Agendado diariamente no Coolify.
 * Mantém external_ref (um replay tardio da mesma chave não cria cotação duplicada) e metadata.
 * Não toca insurance_clients (cadastro mestre) nem cotações além de 'rascunho'.
 */
export async function POST(request: NextRequest) {
  if (!isInternalAuthorized(request)) {
    return Response.json({ error: 'Acesso não autorizado.' }, { status: 401 });
  }

  // Corpo opcional: ausente ou JSON inválido equivale a {}.
  const rawBody = await request.json().catch(() => ({}));
  const parsed = bodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return Response.json({ error: 'Parâmetro days inválido (inteiro entre 7 e 365).' }, { status: 400 });
  }
  const { days } = parsed.data;

  try {
    await ensureSchema();
    const corretoraId = process.env.WORKSYSTEM_CORRETORA_ID?.trim() || 'corretora_net4life_001';

    const rows = await sql<{ id: string }[]>`
      UPDATE cotacoes
      SET client_name = 'Cliente anonimizado',
          client_cpf_cnpj = 'ANON-' || id,
          client_email = NULL,
          client_phone = NULL,
          client_data = '{}'::jsonb,
          cadastral_conflict = NULL,
          client_id = NULL,
          status = 'expirada',
          updated_at = NOW()
      WHERE external_ref LIKE 'whatsapp:%'
        AND status = 'rascunho'
        AND product_id = 'prod-rc-001'
        AND corretora_id = ${corretoraId}
        AND updated_at < now() - make_interval(days => ${days})
      RETURNING id
    `;

    const expired = rows.length;
    logger.info({ expired, days }, 'api.internal.rc.quotes.expire_drafts');
    return Response.json({ ok: true, expired });
  } catch (err) {
    logger.error({ err }, 'api.internal.rc.quotes.expire_drafts_failed');
    return Response.json({ error: 'Erro interno ao expirar rascunhos' }, { status: 500 });
  }
}
