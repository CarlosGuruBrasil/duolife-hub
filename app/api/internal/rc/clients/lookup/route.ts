import { NextRequest } from 'next/server';
import { z } from 'zod';
import { isInternalAuthorized } from '@/lib/internal-auth';
import {
  getClientBlockers,
  maskBirthDate,
  maskEmail,
  maskFullName,
  maskPhone,
} from '@/lib/insurance-ops';
import { decideRegistrationUpdate } from '@/lib/whatsapp-identity';
import { logger } from '@/lib/logger';
import { sql } from '@/lib/pg';
import { ensureSchema } from '@/lib/schema';

const bodySchema = z.object({
  documentNumber: z.string().trim().min(11),
  whatsappPhone: z.string().trim().min(8),
});

export async function POST(request: NextRequest) {
  if (!isInternalAuthorized(request)) {
    return Response.json({ error: 'Acesso não autorizado.' }, { status: 401 });
  }

  const raw = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return Response.json({ error: 'Corpo inválido.' }, { status: 400 });
  }

  try {
    await ensureSchema();
    const documentNumber = parsed.data.documentNumber.replace(/\D/g, '');

    const [client] = await sql<
      { id: string; full_name: string | null; email: string | null; phone: string | null; birth_date: string | Date | null }[]
    >`
      SELECT id, full_name, email, phone, birth_date
      FROM insurance_clients
      WHERE document_number = ${documentNumber}
      LIMIT 1
    `;

    if (!client) {
      return Response.json({ ok: true, exists: false, decision: null, masked: null });
    }

    const blockers = await getClientBlockers(client.id, {
      corretoraId: process.env.WORKSYSTEM_CORRETORA_ID?.trim() || 'corretora_net4life_001',
      partnerId: process.env.WORKSYSTEM_PARTNER_ID?.trim() || null,
    });
    const decision = decideRegistrationUpdate({
      existingPhone: client.phone,
      whatsappPhone: parsed.data.whatsappPhone,
      ...blockers,
    });

    return Response.json({
      ok: true,
      exists: true,
      decision,
      masked: {
        fullName: maskFullName(client.full_name),
        email: maskEmail(client.email),
        phone: maskPhone(client.phone),
        birthDate: maskBirthDate(client.birth_date),
      },
    });
  } catch (err) {
    logger.error({ err }, 'api.internal.rc.clients.lookup_failed');
    return Response.json({ error: 'Erro interno ao consultar cadastro' }, { status: 500 });
  }
}
