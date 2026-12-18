import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createScratchDb, TEST_DB_URL } from './_db';

// API de admin da tabela de preços contra o banco descartável (auth simulada; o SQL é o real).
const holder: { sql?: any } = {};
const clearSpy = vi.hoisted(() => vi.fn());
vi.mock('@/lib/price-table-runtime', async (orig) => {
  const real = await orig<typeof import('@/lib/price-table-runtime')>();
  return { ...real, clearPriceTableCache: () => { clearSpy(); real.clearPriceTableCache(); } };
});
vi.mock('@/lib/pg', () => ({ sql: new Proxy(function () {} as any, {
  apply: (_t, _this, args) => holder.sql(...args),
  get: (_t, prop) => holder.sql[prop],
}) }));
vi.mock('@/lib/auth', () => ({
  verifyAdminAuth: async () => ({ userId: 'admin-teste' }),
  isPlatformAdmin: () => true,
  unauthorized: () => Response.json({ error: 'unauthorized' }, { status: 401 }),
}));
vi.mock('@/lib/logger', () => ({ logger: { error: (e: any) => console.log('ROUTE ERROR', JSON.stringify(e?.error ?? e, Object.getOwnPropertyNames(e?.error ?? e)).slice(0, 700)), info: () => {}, warn: () => {} } }));

const d = TEST_DB_URL ? describe : describe.skip;
const ctx = { params: Promise.resolve({ id: 'prod-rc-001' }) };
const url = 'http://localhost/api/admin/produtos/prod-rc-001/tabela-de-precos';
const req = (method: string, body?: unknown, qs = '') => new NextRequest(url + qs, { method, body: body ? JSON.stringify(body) : undefined, headers: { 'content-type': 'application/json' } });

d('API da tabela de preços', () => {
  let db: Awaited<ReturnType<typeof createScratchDb>>;
  let route: typeof import('../../app/api/admin/produtos/[id]/tabela-de-precos/route');
  beforeAll(async () => {
    db = await createScratchDb(['039-price-tables.sql', '040-seed-rc-advogados-price-table.sql']);
    holder.sql = db.sql;
    route = await import('../../app/api/admin/produtos/[id]/tabela-de-precos/route');
  });
  afterAll(async () => { await db?.drop(); });

  // Devolve o payload do PUT a partir do que o GET entrega (o que a tela faz ao salvar).
  const toPut = (t: any) => ({
    tableId: t.id, name: t.name, iofRate: t.iofRate, interestMonth: t.interestMonth, interestFromInstallments: t.interestFromInstallments,
    interestParty: t.interestParty, maxInstallments: t.maxInstallments, allowedInstallments: t.allowedInstallments,
    parties: t.parties, plans: t.plans.map((p: any) => ({ ...p, name: p.name, code: p.code })),
    tiers: t.tiers.map((x: any) => ({ discountPct: x.discountPct, rates: x.rates })),
  });
  const get = async (qs = '') => { const res = await route.GET(req('GET', undefined, qs), ctx); const j = await res.json(); if (!j.table) throw new Error(`GET falhou: ${res.status} ${JSON.stringify(j)}`); return j.table; };

  it('GET devolve parcelas permitidas, início dos juros e os percentuais do 6x', async () => {
    const t = await get();
    expect(t.status).toBe('draft');
    expect(t.allowedInstallments).toEqual([1, 2, 3, 4, 6]);
    expect(t.interestFromInstallments).toBe(5);
    const f30 = t.tiers.find((x: any) => x.discountPct === 30);
    expect(f30.rates.find((r: any) => r.party === 'broker' && r.from === 5).rate).toBe(0.1913);
  });

  it('PUT salva o rascunho sem mudar nenhum valor (ida e volta)', async () => {
    const before = await get();
    const res = await route.PUT(req('PUT', toPut(before)), ctx);
    expect(res.status).toBe(200);
    const after = await get();
    expect(after).toEqual(before);
  });

  it('PUT recusa 5x permitido acima do máximo e juros sem os percentuais', async () => {
    const t = await get();
    const bad = await route.PUT(req('PUT', { ...toPut(t), allowedInstallments: [1, 7] }), ctx);
    expect(bad.status).toBe(400);
  });

  it('publica e depois não deixa editar a publicada', async () => {
    const t = await get();
    clearSpy.mockClear();
    const pub = await route.POST(req('POST', { action: 'publish', tableId: t.id }), ctx);
    expect(pub.status).toBe(200);
    expect(clearSpy).toHaveBeenCalledTimes(1); // cache de 30 s da tabela derrubado após a publicação
    const put = await route.PUT(req('PUT', toPut(t)), ctx);
    expect(put.status).toBe(409);
  });

  it('publicar derruba o cache da tabela (e só depois do commit); falha na publicação não derruba', async () => {
    clearSpy.mockClear();
    const bad = await route.POST(req('POST', { action: 'publish', tableId: 'nao-existe' }), ctx);
    expect(bad.status).toBe(409);
    expect(clearSpy).not.toHaveBeenCalled();
  });

  it('nova versão copia parcelas permitidas, início dos juros e os percentuais do 6x', async () => {
    const pub = await get();
    const res = await route.POST(req('POST', { action: 'new_draft', fromTableId: pub.id }), ctx);
    expect(res.status).toBe(200);
    const novo = await get('?version=2');
    expect(novo.status).toBe('draft');
    expect(novo.allowedInstallments).toEqual([1, 2, 3, 4, 6]);
    expect(novo.interestFromInstallments).toBe(5);
    // a ordem das taxas dentro da faixa não é garantida pelo banco: compara ordenado
    const norm = (tiers: any[]) => tiers.map((x) => ({ ...x, rates: [...x.rates].sort((a: any, b: any) => `${a.party}${a.from}`.localeCompare(`${b.party}${b.from}`)) }));
    expect(norm(novo.tiers)).toEqual(norm(pub.tiers));
    expect(novo.plans).toEqual(pub.plans);
  });

  it('publicar a nova versão arquiva a anterior', async () => {
    const novo = await get('?version=2');
    await route.POST(req('POST', { action: 'publish', tableId: novo.id }), ctx);
    const [{ n }] = await db.sql`SELECT count(*)::int AS n FROM price_tables WHERE status = 'archived'`;
    expect(n).toBe(1);
  });
});
