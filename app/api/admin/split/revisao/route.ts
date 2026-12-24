import { NextRequest } from 'next/server';
import { sql } from '@/lib/pg';
import { ensureSchema } from '@/lib/schema';
import { actorOf, badRequest, readJson, requireAdmin, requirePlatformAdmin, serverError } from '@/lib/split/admin-http';

/** Casos em que o split não saiu como planejado e alguém precisa olhar (ainda não resolvidos). */
export async function GET(_req: NextRequest) {
  const a = await requireAdmin();
  if ('response' in a) return a.response;
  try {
    await ensureSchema();
    const items = await sql`
      SELECT id, cotacao_id, asaas_payment_id, billing_role, status, reason, split, error, created_at
      FROM asaas_split_log
      WHERE status = 'pendente_revisao' AND resolved_at IS NULL
      ORDER BY created_at DESC
      LIMIT 200
    `;
    return Response.json({ items });
  } catch (err) {
    return serverError(err, 'revisao.get');
  }
}

/** "Marcar como resolvido": exige uma nota do que foi feito (ex.: "repassado manualmente em 10/01"). */
export async function POST(req: NextRequest) {
  const a = await requirePlatformAdmin();
  if ('response' in a) return a.response;
  try {
    await ensureSchema();
    const b = await readJson(req);
    const id = Number(b.id);
    const note = String(b.note ?? '').trim();
    if (!Number.isInteger(id) || id <= 0) return badRequest('Informe o caso (id).');
    if (note.length < 3) return badRequest('Descreva o que foi feito para resolver o caso.');
    const rows = await sql`
      UPDATE asaas_split_log
      SET resolved_at = NOW(), resolved_by = ${actorOf(a.admin)}, resolution_note = ${note}
      WHERE id = ${id} AND status = 'pendente_revisao' AND resolved_at IS NULL
      RETURNING id
    `;
    if (rows.length === 0) return badRequest('Caso não encontrado ou já resolvido.');
    return Response.json({ ok: true });
  } catch (err) {
    return serverError(err, 'revisao.post');
  }
}
