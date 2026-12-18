import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createScratchDb, TEST_DB_URL } from './_db';

// API de promoções (6x sem juros) contra o banco descartável (auth simulada; o SQL é o real).
const holder: { sql?: any; platformAdmin: boolean } = { platformAdmin: true };
const clearSpy = vi.hoisted(() => vi.fn());
vi.mock('@/lib/pg', () => ({ sql: new Proxy(function () {} as any, {
  apply: (_t, _this, args) => holder.sql(...args),
  get: (_t, prop) => holder.sql[prop],
}) }));
vi.mock('@/lib/auth', () => ({
  verifyAdminAuth: async () => ({ userId: 'admin-teste' }),
  isPlatformAdmin: () => holder.platformAdmin,
  unauthorized: () => Response.json({ error: 'unauthorized' }, { status: 401 }),
}));
vi.mock('@/lib/logger', () => ({ logger: { error: () => {}, info: () => {}, warn: () => {} } }));
vi.mock('@/lib/price-table-runtime', async (orig) => {
  const real = await orig<typeof import('@/lib/price-table-runtime')>();
  return { ...real, clearPriceTableCache: () => { clearSpy(); real.clearPriceTableCache(); } };
});

const d = TEST_DB_URL ? describe : describe.skip;
const ctxOf = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, body?: unknown) => new NextRequest('http://localhost/api/admin/produtos/prod-rc-001/promocoes', {
  method, body: body ? JSON.stringify(body) : undefined, headers: { 'content-type': 'application/json' },
});

d('API de promoções', () => {
  let db: Awaited<ReturnType<typeof createScratchDb>>;
  let route: typeof import('../../app/api/admin/produtos/[id]/promocoes/route');
  let runtime: typeof import('@/lib/price-table-runtime');
  beforeAll(async () => {
    db = await createScratchDb(['039-price-tables.sql', '040-seed-rc-advogados-price-table.sql', '041-price-promotions.sql']);
    holder.sql = db.sql;
    route = await import('../../app/api/admin/produtos/[id]/promocoes/route');
    runtime = await import('@/lib/price-table-runtime');
  });
  afterAll(async () => { await db?.drop(); });
  beforeEach(() => { holder.platformAdmin = true; clearSpy.mockClear(); });

  const create = async (body: unknown = { name: '  6x sem juros de verão  ' }) => {
    const res = await route.POST(req('POST', body), ctxOf('prod-rc-001'));
    return { res, json: await res.json() };
  };

  it('403 para quem não é administrador de plataforma, em todos os métodos', async () => {
    holder.platformAdmin = false;
    for (const [m, fn] of [['GET', route.GET], ['POST', route.POST], ['PATCH', route.PATCH]] as const) {
      const res = await fn(req(m, m === 'GET' ? undefined : { name: 'x', id: 'y' }), ctxOf('prod-rc-001'));
      expect(res.status).toBe(403);
      expect((await res.json()).error).toBe('Sem permissão para gerenciar produtos');
    }
    const [{ n }] = await db.sql`SELECT count(*)::int AS n FROM price_promotions`;
    expect(n).toBe(0);
  });

  it('POST cria inativa, com nome aparado, e a auditoria registra create', async () => {
    const { res, json } = await create();
    expect(res.status).toBe(200);
    const [row] = await db.sql`SELECT * FROM price_promotions WHERE id = ${json.id}`;
    expect(row.active).toBe(false);
    expect(row.name).toBe('6x sem juros de verão');
    expect(row.kind).toBe('no_interest');
    expect(row.installments).toEqual([6]);
    expect(row.created_by).toBe('admin-teste');
    const [a] = await db.sql`SELECT * FROM price_audit WHERE entity = 'price_promotion' AND entity_id = ${json.id}`;
    expect(a.action).toBe('create');
    expect(a.user_id).toBe('admin-teste');
    expect(a.after.name).toBe('6x sem juros de verão');
    expect(a.after.active).toBe(false);
    expect(await runtime.getActivePromotion('prod-rc-001')).toBeNull();
  });

  it('POST recusa nome vazio e nome com mais de 120 caracteres', async () => {
    expect((await create({ name: '   ' })).res.status).toBe(400);
    expect((await create({ name: 'a'.repeat(121) })).res.status).toBe(400);
  });

  it('PATCH active:true liga a promoção (getActivePromotion não-nulo), audita activate e limpa o cache; active:false desliga', async () => {
    const { json } = await create({ name: 'Liga e desliga' });
    clearSpy.mockClear();
    const on = await route.PATCH(req('PATCH', { id: json.id, active: true }), ctxOf('prod-rc-001'));
    expect(on.status).toBe(200);
    expect(clearSpy).toHaveBeenCalled();
    const ativa = await runtime.getActivePromotion('prod-rc-001');
    expect(ativa).not.toBeNull();
    expect(ativa!.id).toBe(json.id);
    expect(ativa!.installments).toEqual([6]);
    const g = await (await route.GET(req('GET'), ctxOf('prod-rc-001'))).json();
    expect(g.ativaAgora).toBe(true);

    clearSpy.mockClear();
    const off = await route.PATCH(req('PATCH', { id: json.id, active: false }), ctxOf('prod-rc-001'));
    expect(off.status).toBe(200);
    expect(clearSpy).toHaveBeenCalled();
    expect(await runtime.getActivePromotion('prod-rc-001')).toBeNull();
    const acts = await db.sql`SELECT action, before, after FROM price_audit WHERE entity = 'price_promotion' AND entity_id = ${json.id} ORDER BY id`;
    expect(acts.map((r: any) => r.action)).toEqual(['create', 'activate', 'deactivate']);
    expect(acts[1].before.active).toBe(false);
    expect(acts[1].after.active).toBe(true);
  });

  it('PATCH de nome e datas audita update; promoção agendada ou encerrada não conta como ativa agora', async () => {
    const { json } = await create({ name: 'Datas' });
    const fut = new Date(Date.now() + 86400_000).toISOString();
    const fut2 = new Date(Date.now() + 2 * 86400_000).toISOString();
    const r = await route.PATCH(req('PATCH', { id: json.id, name: ' Datas 2 ', active: true, startsAt: fut, endsAt: fut2 }), ctxOf('prod-rc-001'));
    expect(r.status).toBe(200);
    const g = await (await route.GET(req('GET'), ctxOf('prod-rc-001'))).json();
    expect(g.ativaAgora).toBe(false);
    const item = g.promocoes.find((p: any) => p.id === json.id);
    expect(item).toMatchObject({ name: 'Datas 2', active: true, installments: [6] });
    expect(new Date(item.startsAt).toISOString()).toBe(fut);
    const r2 = await route.PATCH(req('PATCH', { id: json.id, name: 'Só nome' }), ctxOf('prod-rc-001'));
    expect(r2.status).toBe(200);
    const [last] = await db.sql`SELECT action FROM price_audit WHERE entity_id = ${json.id} ORDER BY id DESC LIMIT 1`;
    expect(last.action).toBe('update');
    await db.sql`UPDATE price_promotions SET active = false WHERE id = ${json.id}`;
  });

  it('GET devolve { promocoes, ativaAgora } e 404 para produto inexistente', async () => {
    const res = await route.GET(req('GET'), ctxOf('prod-rc-001'));
    const g = await res.json();
    expect(Array.isArray(g.promocoes)).toBe(true);
    expect(typeof g.ativaAgora).toBe('boolean');
    expect(g.promocoes[0]).toHaveProperty('id');
    expect(g.promocoes[0]).toHaveProperty('active');
    expect((await route.GET(req('GET'), ctxOf('nao-existe'))).status).toBe(404);
  });

  it('endsAt anterior ou igual a startsAt → 400 (POST e PATCH), sem gravar nada', async () => {
    const a = new Date(Date.now() + 86400_000).toISOString();
    const b = new Date(Date.now() + 3600_000).toISOString();
    const [{ n: antes }] = await db.sql`SELECT count(*)::int AS n FROM price_promotions`;
    const bad = await create({ name: 'Invertida', startsAt: a, endsAt: b });
    expect(bad.res.status).toBe(400);
    expect(bad.json.error).toBe('A data de término deve ser posterior à data de início.');
    const [{ n: depois }] = await db.sql`SELECT count(*)::int AS n FROM price_promotions`;
    expect(depois).toBe(antes);

    const { json } = await create({ name: 'Com início', startsAt: a });
    const patch = await route.PATCH(req('PATCH', { id: json.id, endsAt: b }), ctxOf('prod-rc-001'));
    expect(patch.status).toBe(400);
  });

  it('PATCH em promoção de outro produto ou inexistente → 404', async () => {
    const { json } = await create({ name: 'Do RC' });
    const other = await route.PATCH(req('PATCH', { id: json.id, active: true }), ctxOf('prod-x'));
    expect(other.status).toBe(404);
    const [row] = await db.sql`SELECT active FROM price_promotions WHERE id = ${json.id}`;
    expect(row.active).toBe(false);
    expect((await route.PATCH(req('PATCH', { id: 'nao-existe', active: true }), ctxOf('prod-rc-001'))).status).toBe(404);
  });

  it('a auditoria entra na mesma transação: falha na auditoria desfaz a promoção', async () => {
    await db.sql.unsafe(`CREATE FUNCTION t_audit_boom() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$ LANGUAGE plpgsql`);
    await db.sql.unsafe(`CREATE TRIGGER t_audit_boom BEFORE INSERT ON price_audit FOR EACH ROW EXECUTE FUNCTION t_audit_boom()`);
    try {
      const [{ n: antes }] = await db.sql`SELECT count(*)::int AS n FROM price_promotions`;
      clearSpy.mockClear();
      const r = await route.POST(req('POST', { name: 'Não deve ficar' }), ctxOf('prod-rc-001'));
      expect(r.status).toBe(500);
      const [{ n: depois }] = await db.sql`SELECT count(*)::int AS n FROM price_promotions`;
      expect(depois).toBe(antes);
      expect(clearSpy).not.toHaveBeenCalled();
    } finally {
      await db.sql.unsafe(`DROP TRIGGER t_audit_boom ON price_audit`);
    }
  });
});
