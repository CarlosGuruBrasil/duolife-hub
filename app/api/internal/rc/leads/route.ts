import { NextRequest } from 'next/server';
import { z } from 'zod';
import { isInternalAuthorized } from '@/lib/internal-auth';
import { logger } from '@/lib/logger';
import { sql } from '@/lib/pg';
import { ensureSchema } from '@/lib/schema';

const bodySchema = z.object({
  ticketId: z.string().trim().min(1),
  phone: z.string().trim().min(1).refine((p) => p.replace(/\D/g, '').length >= 10),
  name: z.string().trim().optional(),
});

// Mesma resolução de parceiro/corretora do POST /api/internal/rc/quotes (Net4Life).
async function resolveTargetPartnerId(): Promise<string | null> {
  const configured = process.env.WORKSYSTEM_PARTNER_ID?.trim();
  if (configured) return configured;

  const [partner] = await sql<{ id: string }[]>`
    SELECT id FROM partners
    WHERE status = 'active'
    ORDER BY (id = 'partner_net4life_master') DESC, (razao_social ILIKE '%net4life%' OR coalesce(nome_fantasia, '') ILIKE '%net4life%') DESC, created_at ASC
    LIMIT 1
  `;
  return partner?.id ?? null;
}

/** Registra o lead do WhatsApp antes de haver CPF. Idempotente por ticketId. */
export async function PUT(request: NextRequest) {
  if (!isInternalAuthorized(request)) {
    return Response.json({ error: 'Acesso não autorizado.' }, { status: 401 });
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: 'Corpo inválido.' }, { status: 400 });
  }

  try {
    await ensureSchema();
    const partnerId = await resolveTargetPartnerId();
    if (!partnerId) {
      return Response.json({ error: 'Nenhum parceiro ativo encontrado no DuoLife' }, { status: 422 });
    }
    const corretoraId = process.env.WORKSYSTEM_CORRETORA_ID?.trim() || 'corretora_net4life_001';
    const externalId = `whatsapp:${parsed.data.ticketId}`;
    const name = parsed.data.name || null;

    const [lead] = await sql<{ id: string }[]>`
      INSERT INTO leads (
        partner_id, corretora_id, external_id, nome, telefone,
        origem, status, source_system, data_cadastro, synced_at
      )
      VALUES (
        ${partnerId}, ${corretoraId}, ${externalId}, ${name}, ${parsed.data.phone},
        ${'whatsapp'}, ${'novo'}, ${'whatsapp'}, NOW(), NOW()
      )
      ON CONFLICT (source_system, external_id) WHERE source_system = 'whatsapp'
      DO UPDATE SET
        nome = COALESCE(EXCLUDED.nome, leads.nome),
        telefone = EXCLUDED.telefone,
        data_atualizacao = NOW(),
        synced_at = NOW()
      RETURNING id
    `;

    return Response.json({ ok: true, leadId: lead.id });
  } catch (err) {
    logger.error({ err }, 'api.internal.rc.leads.upsert_failed');
    return Response.json({ error: 'Erro interno ao registrar lead' }, { status: 500 });
  }
}
