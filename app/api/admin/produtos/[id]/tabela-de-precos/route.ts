import { NextRequest } from 'next/server';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { isPlatformAdmin, verifyAdminAuth, unauthorized } from '@/lib/auth';
import { logger } from '@/lib/logger';
import { sql } from '@/lib/pg';

// Tabela de preços e distribuição por produto (migração 039, ainda em rascunho em db/drafts).
// Só o rascunho é editável; publicada/arquivada é imutável (gatilhos no banco).

type Ctx = { params: Promise<{ id: string }> };
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

async function gate() {
  const admin = await verifyAdminAuth();
  if (!admin) return { res: unauthorized() };
  if (!isPlatformAdmin(admin)) return { res: Response.json({ error: 'Sem permissão para gerenciar produtos' }, { status: 403 }) };
  return { admin };
}

function fail(error: unknown, event: string) {
  const code = (error as { code?: string })?.code;
  if (code === '42P01') return Response.json({ notReady: true, error: 'A estrutura de tabelas de preço ainda não foi aplicada no banco.' }, { status: 200 });
  // 23000 = regra de integridade da própria migração (mensagens escritas em português para o usuário)
  if (code === '23000') return Response.json({ error: (error as Error).message }, { status: 409 });
  if (code === '23505' || code === '23514' || code === '23P01') return Response.json({ error: 'Dados inválidos para a tabela (valor repetido ou fora do limite).' }, { status: 409 });
  logger.error({ error }, event);
  return Response.json({ error: 'Erro interno' }, { status: 500 });
}

export async function GET(req: NextRequest, { params }: Ctx) {
  const g = await gate(); if (g.res) return g.res;
  const { id } = await params;
  try {
    const [product] = await sql`SELECT id, name, code FROM products WHERE id = ${id}`;
    if (!product) return Response.json({ error: 'Produto não encontrado' }, { status: 404 });
    const versions = await sql`
      SELECT id, version, name, status, published_at, source_type, source_ref
      FROM price_tables WHERE product_id = ${id} ORDER BY version DESC`;
    const wanted = Number(req.nextUrl.searchParams.get('version'));
    const chosen = versions.find(v => v.version === wanted)
      ?? versions.find(v => v.status === 'published') ?? versions[0];
    if (!chosen) return Response.json({ product, versions: [], table: null });

    const [table] = await sql`
      SELECT id, version, name, status, iof_rate, interest_month, interest_party, max_installments,
             source_type, source_ref, published_at, parent_table_id
      FROM price_tables WHERE id = ${chosen.id}`;
    const [parties, plans, tiers, rates, fixed] = await Promise.all([
      sql`SELECT party_code, label, method, payee_kind FROM price_parties WHERE price_table_id = ${chosen.id} ORDER BY sort_order, party_code`,
      sql`SELECT plan_code, group_code, display_name, coverage, deductible, list_price, max_installments
          FROM price_plans WHERE price_table_id = ${chosen.id} ORDER BY group_code NULLS FIRST, sort_order, coverage`,
      sql`SELECT id, discount_pct FROM price_tiers WHERE price_table_id = ${chosen.id} ORDER BY discount_pct`,
      sql`SELECT tier_id, party_code, from_installments, rate FROM price_tier_rates WHERE price_table_id = ${chosen.id}`,
      sql`SELECT count(*)::int AS n FROM price_plan_fixed WHERE price_table_id = ${chosen.id}`,
    ]);
    return Response.json({
      product, versions,
      table: {
        id: table.id, version: table.version, name: table.name, status: table.status,
        iofRate: num(table.iof_rate), interestMonth: num(table.interest_month), interestParty: table.interest_party,
        maxInstallments: table.max_installments, sourceType: table.source_type, sourceRef: table.source_ref,
        publishedAt: table.published_at, hasFixedAmounts: fixed[0].n > 0,
        parties: parties.map(p => ({ code: p.party_code, label: p.label, method: p.method, payeeKind: p.payee_kind })),
        plans: plans.map(p => ({ code: p.plan_code, groupCode: p.group_code, name: p.display_name, coverage: num(p.coverage), deductible: num(p.deductible), listPrice: num(p.list_price), maxInstallments: p.max_installments })),
        tiers: tiers.map(t => ({
          discountPct: num(t.discount_pct),
          rates: rates.filter(r => r.tier_id === t.id).map(r => ({ party: r.party_code, from: r.from_installments, rate: num(r.rate) })),
        })),
      },
    });
  } catch (error) { return fail(error, 'admin.price-table.get.failed'); }
}

const putSchema = z.object({
  tableId: z.string().min(1),
  name: z.string().trim().min(2).max(120),
  iofRate: z.number().min(0).max(1),
  interestMonth: z.number().min(0).max(0.2),
  interestParty: z.string().nullable(),
  maxInstallments: z.number().int().min(1).max(12),
  parties: z.array(z.object({
    code: z.string().trim().regex(/^[a-z0-9_]{2,30}$/),
    label: z.string().trim().min(2).max(60),
    method: z.enum(['pct_of_price', 'pct_of_net', 'residual']),
    payeeKind: z.enum(['insurer', 'sale_partner', 'sale_corretora', 'company', 'external']).default('external'),
  })).min(2).max(10),
  plans: z.array(z.object({
    code: z.string().trim().min(1).max(30),
    groupCode: z.string().trim().max(10).nullable(),
    name: z.string().trim().min(1).max(80),
    coverage: z.number().positive(),
    deductible: z.number().min(0).nullable(),
    listPrice: z.number().positive(),
    maxInstallments: z.number().int().min(1).max(12).nullable(),
  })).max(200),
  tiers: z.array(z.object({
    discountPct: z.number().min(0).max(40),
    rates: z.array(z.object({ party: z.string(), from: z.number().int().min(1).max(12), rate: z.number().min(0).max(1) })),
  })).min(1).max(12),
});

export async function PUT(req: NextRequest, { params }: Ctx) {
  const g = await gate(); if (g.res) return g.res;
  const { id } = await params;
  const parsed = putSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: 'Dados inválidos', details: parsed.error.issues.slice(0, 5).map(i => `${i.path.join('.')}: ${i.message}`) }, { status: 400 });
  const b = parsed.data;
  const codes = new Set(b.parties.map(p => p.code));
  if (codes.size !== b.parties.length) return Response.json({ error: 'Códigos de beneficiário repetidos' }, { status: 400 });
  if (b.parties.filter(p => p.method === 'residual').length !== 1) return Response.json({ error: 'É obrigatório exatamente um beneficiário "resto" (ADM)' }, { status: 400 });
  if (b.interestMonth > 0 && (!b.interestParty || !codes.has(b.interestParty))) return Response.json({ error: 'Juros maior que zero exige escolher quem recebe o juros' }, { status: 400 });
  if (new Set(b.tiers.map(t => t.discountPct)).size !== b.tiers.length) return Response.json({ error: 'Faixas de desconto repetidas' }, { status: 400 });
  const planKeys = b.plans.map(p => `${p.groupCode ?? ''}|${p.code}`);
  if (new Set(planKeys).size !== planKeys.length) return Response.json({ error: 'Plano repetido no mesmo grupo' }, { status: 400 });
  if (b.tiers.some(t => t.rates.some(r => !codes.has(r.party)))) return Response.json({ error: 'Percentual para beneficiário inexistente' }, { status: 400 });

  try {
    await sql.begin(async tx => {
      const [t] = await tx`SELECT status FROM price_tables WHERE id = ${b.tableId} AND product_id = ${id} FOR UPDATE`;
      if (!t) throw Object.assign(new Error('Tabela não encontrada'), { code: '23000' });
      if (t.status !== 'draft') throw Object.assign(new Error('Só o rascunho pode ser editado. Crie uma nova versão.'), { code: '23000' });
      const [fx] = await tx`SELECT count(*)::int AS n FROM price_plan_fixed WHERE price_table_id = ${b.tableId}`;
      if (fx.n > 0) throw Object.assign(new Error('Esta tabela usa valor fixo por plano, que ainda não é editável por esta tela.'), { code: '23000' });

      await tx`DELETE FROM price_tier_rates WHERE price_table_id = ${b.tableId}`;
      await tx`DELETE FROM price_tiers WHERE price_table_id = ${b.tableId}`;
      await tx`DELETE FROM price_plans WHERE price_table_id = ${b.tableId}`;
      await tx`DELETE FROM price_parties WHERE price_table_id = ${b.tableId}`;
      await tx`UPDATE price_tables SET name = ${b.name}, iof_rate = ${b.iofRate}, interest_month = ${b.interestMonth},
               interest_party = ${b.interestMonth > 0 ? b.interestParty : null}, max_installments = ${b.maxInstallments}
               WHERE id = ${b.tableId}`;
      for (const [i, p] of b.parties.entries())
        await tx`INSERT INTO price_parties (price_table_id, party_code, label, method, payee_kind, sort_order)
                 VALUES (${b.tableId}, ${p.code}, ${p.label}, ${p.method}, ${p.payeeKind}, ${i + 1})`;
      for (const [i, p] of b.plans.entries())
        await tx`INSERT INTO price_plans (id, price_table_id, plan_code, group_code, display_name, coverage, deductible, list_price, max_installments, sort_order)
                 VALUES (${randomUUID()}, ${b.tableId}, ${p.code}, ${p.groupCode || null}, ${p.name}, ${p.coverage}, ${p.deductible}, ${p.listPrice}, ${p.maxInstallments}, ${i + 1})`;
      for (const t2 of b.tiers) {
        const tid = randomUUID();
        await tx`INSERT INTO price_tiers (id, price_table_id, discount_pct) VALUES (${tid}, ${b.tableId}, ${t2.discountPct})`;
        for (const r of t2.rates)
          await tx`INSERT INTO price_tier_rates (price_table_id, tier_id, party_code, from_installments, rate) VALUES (${b.tableId}, ${tid}, ${r.party}, ${r.from}, ${r.rate})`;
      }
      await tx`INSERT INTO price_audit (entity, entity_id, action, after, user_id)
               VALUES ('price_table', ${b.tableId}, 'save_draft', ${tx.json({ plans: b.plans.length, tiers: b.tiers.length, parties: b.parties.length })}, ${g.admin!.userId})`;
    });
    return Response.json({ ok: true });
  } catch (error) { return fail(error, 'admin.price-table.put.failed'); }
}

const postSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('new_blank'), name: z.string().trim().min(2).max(120).optional() }),
  z.object({ action: z.literal('new_draft'), fromTableId: z.string().min(1) }),
  z.object({ action: z.literal('publish'), tableId: z.string().min(1) }),
]);

export async function POST(req: NextRequest, { params }: Ctx) {
  const g = await gate(); if (g.res) return g.res;
  const { id } = await params;
  const parsed = postSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: 'Ação inválida' }, { status: 400 });
  const b = parsed.data;
  try {
    const result = await sql.begin(async tx => {
      const [prod] = await tx`SELECT id FROM products WHERE id = ${id}`;
      if (!prod) throw Object.assign(new Error('Produto não encontrado'), { code: '23000' });

      if (b.action === 'publish') {
        const [cur] = await tx`SELECT id FROM price_tables WHERE id = ${b.tableId} AND product_id = ${id}`;
        if (!cur) throw Object.assign(new Error('Tabela não encontrada'), { code: '23000' });
        await tx`UPDATE price_tables SET status = 'published', published_by = ${g.admin!.userId}, published_at = now() WHERE id = ${b.tableId}`;  // valida no gatilho
        await tx`UPDATE price_tables SET status = 'archived' WHERE product_id = ${id} AND status = 'published' AND id <> ${b.tableId}`;
        await tx`INSERT INTO price_audit (entity, entity_id, action, user_id) VALUES ('price_table', ${b.tableId}, 'publish', ${g.admin!.userId})`;
        return { id: b.tableId };
      }

      const [{ v }] = await tx`SELECT COALESCE(max(version), 0) + 1 AS v FROM price_tables WHERE product_id = ${id}`;
      const newId = randomUUID();
      if (b.action === 'new_blank') {
        await tx`INSERT INTO price_tables (id, product_id, version, name, status, source_type, created_by)
                 VALUES (${newId}, ${id}, ${v}, ${b.name ?? 'Tabela padrão'}, 'draft', 'manual', ${g.admin!.userId})`;
        const parties = [['insurer', 'Seguradora', 'pct_of_price', 'insurer'], ['broker', 'Corretor', 'pct_of_price', 'sale_corretora'],
          ['estipulante', 'Estipulante', 'pct_of_price', 'company'], ['adm', 'ADM (resto)', 'residual', 'company']];
        for (const [i, p] of parties.entries())
          await tx`INSERT INTO price_parties (price_table_id, party_code, label, method, payee_kind, sort_order) VALUES (${newId}, ${p[0]}, ${p[1]}, ${p[2]}, ${p[3]}, ${i + 1})`;
        for (const d of [0, 10, 20, 30, 40]) {
          const tid = randomUUID();
          await tx`INSERT INTO price_tiers (id, price_table_id, discount_pct) VALUES (${tid}, ${newId}, ${d})`;
          for (const p of parties.slice(0, 3))
            await tx`INSERT INTO price_tier_rates (price_table_id, tier_id, party_code, from_installments, rate) VALUES (${newId}, ${tid}, ${p[0]}, 1, 0)`;
        }
      } else {
        const [src] = await tx`SELECT id FROM price_tables WHERE id = ${b.fromTableId} AND product_id = ${id}`;
        if (!src) throw Object.assign(new Error('Tabela de origem não encontrada'), { code: '23000' });
        const [fx] = await tx`SELECT count(*)::int AS n FROM price_plan_fixed WHERE price_table_id = ${b.fromTableId}`;
        if (fx.n > 0) throw Object.assign(new Error('Tabela com valor fixo por plano ainda não pode ser copiada por esta tela.'), { code: '23000' });
        await tx`INSERT INTO price_tables (id, product_id, version, name, status, iof_rate, interest_month, interest_party, max_installments, parent_table_id, source_type, source_ref, created_by)
                 SELECT ${newId}, product_id, ${v}, name, 'draft', iof_rate, interest_month, interest_party, max_installments, id, 'copy', 'cópia de versão anterior', ${g.admin!.userId}
                 FROM price_tables WHERE id = ${b.fromTableId}`;
        await tx`INSERT INTO price_parties (price_table_id, party_code, label, method, payee_kind, sort_order)
                 SELECT ${newId}, party_code, label, method, payee_kind, sort_order FROM price_parties WHERE price_table_id = ${b.fromTableId}`;
        await tx`INSERT INTO price_plans (id, price_table_id, plan_code, group_code, display_name, coverage, deductible, list_price, max_installments, sort_order)
                 SELECT gen_random_uuid()::text, ${newId}, plan_code, group_code, display_name, coverage, deductible, list_price, max_installments, sort_order
                 FROM price_plans WHERE price_table_id = ${b.fromTableId}`;
        await tx`INSERT INTO price_tiers (id, price_table_id, discount_pct)
                 SELECT gen_random_uuid()::text, ${newId}, discount_pct FROM price_tiers WHERE price_table_id = ${b.fromTableId}`;
        await tx`INSERT INTO price_tier_rates (price_table_id, tier_id, party_code, from_installments, rate)
                 SELECT ${newId}, nt.id, r.party_code, r.from_installments, r.rate
                 FROM price_tier_rates r
                 JOIN price_tiers ot ON ot.id = r.tier_id
                 JOIN price_tiers nt ON nt.price_table_id = ${newId} AND nt.discount_pct = ot.discount_pct
                 WHERE r.price_table_id = ${b.fromTableId}`;
      }
      await tx`INSERT INTO price_audit (entity, entity_id, action, user_id) VALUES ('price_table', ${newId}, ${b.action}, ${g.admin!.userId})`;
      return { id: newId, version: v };
    });
    return Response.json({ ok: true, ...result });
  } catch (error) { return fail(error, 'admin.price-table.post.failed'); }
}
