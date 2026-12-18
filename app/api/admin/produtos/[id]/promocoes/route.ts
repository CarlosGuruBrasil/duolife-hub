import { NextRequest } from 'next/server';
import { z } from 'zod';
import { isPlatformAdmin, verifyAdminAuth, unauthorized } from '@/lib/auth';
import { logger } from '@/lib/logger';
import { sql } from '@/lib/pg';
import { clearPriceTableCache, getActivePromotion } from '@/lib/price-table-runtime';

// Promoção "6x sem juros" por produto (migração 041). Vale para todas as vendas enquanto ativa;
// o servidor de preços já a aplica, aqui só se gerenciam os registros. Toda mudança entra em price_audit na mesma transação.

type Ctx = { params: Promise<{ id: string }> };

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function gate() {
  const admin = await verifyAdminAuth();
  if (!admin) return { res: unauthorized() };
  if (!isPlatformAdmin(admin)) return { res: Response.json({ error: 'Sem permissão para gerenciar produtos' }, { status: 403 }) };
  return { admin };
}

function fail(error: unknown, event: string) {
  if (error instanceof HttpError) return Response.json({ error: error.message }, { status: error.status });
  const code = (error as { code?: string })?.code;
  if (code === '42P01') return Response.json({ notReady: true, error: 'A estrutura de promoções ainda não foi aplicada no banco.' }, { status: 200 });
  logger.error({ error }, event);
  return Response.json({ error: 'Erro interno' }, { status: 500 });
}

const dateField = z.string().trim().refine((v) => !Number.isNaN(new Date(v).getTime()), 'Data inválida').transform((v) => new Date(v));
const nameField = z.string().trim().min(1, 'Informe o nome da promoção').max(120, 'O nome pode ter no máximo 120 caracteres');
const ORDEM = 'A data de término deve ser posterior à data de início.';

const postSchema = z.object({ name: nameField, startsAt: dateField.nullish(), endsAt: dateField.nullish() });
const patchSchema = z.object({
  id: z.string().min(1),
  active: z.boolean().optional(),
  name: nameField.optional(),
  startsAt: dateField.nullable().optional(),
  endsAt: dateField.nullable().optional(),
});

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const summary = (r: any) => ({ name: r.name, active: r.active, startsAt: iso(r.starts_at), endsAt: iso(r.ends_at), installments: (r.installments as number[]).map(Number) });
const view = (r: any) => ({ id: r.id, name: r.name, kind: r.kind, installments: (r.installments as number[]).map(Number), active: r.active, startsAt: iso(r.starts_at), endsAt: iso(r.ends_at), createdAt: iso(r.created_at) });

function checarOrdem(starts: Date | null | undefined, ends: Date | null | undefined) {
  if (starts && ends && ends.getTime() <= starts.getTime()) throw new HttpError(400, ORDEM);
}

export async function GET(_req: NextRequest, { params }: Ctx) {
  const g = await gate(); if (g.res) return g.res;
  const { id } = await params;
  try {
    const [product] = await sql`SELECT id FROM products WHERE id = ${id}`;
    if (!product) return Response.json({ error: 'Produto não encontrado' }, { status: 404 });
    const rows = await sql`SELECT id, name, kind, installments, active, starts_at, ends_at, created_at
      FROM price_promotions WHERE product_id = ${id} ORDER BY created_at DESC, id`;
    // getActivePromotion consulta o banco a cada chamada (só a tabela é cacheada): a resposta não fica velha
    const ativa = await getActivePromotion(id);
    return Response.json({ promocoes: rows.map(view), ativaAgora: ativa !== null });
  } catch (error) { return fail(error, 'admin.price-promotions.get.failed'); }
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const g = await gate(); if (g.res) return g.res;
  const { id } = await params;
  const parsed = postSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message || 'Dados da promoção inválidos' }, { status: 400 });
  const b = parsed.data;
  try {
    checarOrdem(b.startsAt, b.endsAt);
    const created = await sql.begin(async (tx) => {
      const [prod] = await tx`SELECT id FROM products WHERE id = ${id}`;
      if (!prod) throw new HttpError(404, 'Produto não encontrado');
      const [row] = await tx`INSERT INTO price_promotions (product_id, kind, name, starts_at, ends_at, active, created_by)
        VALUES (${id}, 'no_interest', ${b.name}, ${b.startsAt ?? null}, ${b.endsAt ?? null}, false, ${g.admin!.userId})
        RETURNING id, name, kind, installments, active, starts_at, ends_at, created_at`;
      await tx`INSERT INTO price_audit (entity, entity_id, action, after, user_id)
        VALUES ('price_promotion', ${row.id}, 'create', ${tx.json(summary(row))}, ${g.admin!.userId})`;
      return row;
    });
    clearPriceTableCache();
    return Response.json({ ok: true, id: created.id, promocao: view(created) });
  } catch (error) { return fail(error, 'admin.price-promotions.post.failed'); }
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const g = await gate(); if (g.res) return g.res;
  const { id } = await params;
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message || 'Dados da promoção inválidos' }, { status: 400 });
  const b = parsed.data;
  try {
    const updated = await sql.begin(async (tx) => {
      const [cur] = await tx`SELECT id, name, kind, installments, active, starts_at, ends_at, created_at
        FROM price_promotions WHERE id = ${b.id} AND product_id = ${id} FOR UPDATE`;
      if (!cur) throw new HttpError(404, 'Promoção não encontrada');
      const name = b.name ?? cur.name;
      const active = b.active ?? cur.active;
      const startsAt: Date | null = b.startsAt === undefined ? cur.starts_at : b.startsAt;
      const endsAt: Date | null = b.endsAt === undefined ? cur.ends_at : b.endsAt;
      checarOrdem(startsAt, endsAt);
      const [row] = await tx`UPDATE price_promotions SET name = ${name}, active = ${active}, starts_at = ${startsAt}, ends_at = ${endsAt}, updated_at = now()
        WHERE id = ${b.id} RETURNING id, name, kind, installments, active, starts_at, ends_at, created_at`;
      const action = active !== cur.active ? (active ? 'activate' : 'deactivate') : 'update';
      await tx`INSERT INTO price_audit (entity, entity_id, action, before, after, user_id)
        VALUES ('price_promotion', ${b.id}, ${action}, ${tx.json(summary(cur))}, ${tx.json(summary(row))}, ${g.admin!.userId})`;
      return row;
    });
    clearPriceTableCache();
    return Response.json({ ok: true, promocao: view(updated) });
  } catch (error) { return fail(error, 'admin.price-promotions.patch.failed'); }
}
