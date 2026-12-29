import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createScratchDb, TEST_DB_URL } from './_db';

// Ponta a ponta da virada da tabela de preços: banco descartável com as migrações reais (039-041), código de preço real
// (calcularPrecoServidor, leitor da tabela, rotas de publicar/promoção e a rota da grade). Só o que é externo é simulado:
// a conexão (aponta para o banco descartável), a leitura da chave em system_settings (mesma SQL, sem ensureSchema),
// o log e a autenticação das rotas.
const holder: { sql?: any } = {};
vi.mock('@/lib/pg', () => ({ sql: new Proxy(function () {} as any, {
  apply: (_t, _this, args) => holder.sql(...args),
  get: (_t, prop) => holder.sql[prop],
}) }));
vi.mock('@/lib/system-settings', () => ({
  getSystemSetting: async (key: string, fallback?: string) => {
    const rows = await holder.sql`SELECT value FROM system_settings WHERE key = ${key} LIMIT 1`;
    return rows.length && rows[0].value !== '' ? rows[0].value : fallback || '';
  },
}));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock('@/lib/auth', () => ({
  verifyAdminAuth: async () => ({ userId: 'admin-teste' }),
  isPlatformAdmin: () => true,
  verifyAuth: async () => ({ userId: 'u1', role: 'duolife_admin', partnerId: null }),
  isInternalUser: () => true,
  roleIsCorretora: () => false,
  unauthorized: () => Response.json({ error: 'unauthorized' }, { status: 401 }),
}));

const d = TEST_DB_URL ? describe : describe.skip;
const ctxOf = (id: string) => ({ params: Promise.resolve({ id }) });
const jsonReq = (url: string, method: string, body?: unknown) =>
  new NextRequest(url, { method, body: body ? JSON.stringify(body) : undefined, headers: { 'content-type': 'application/json' } });

d('virada da tabela de preços, ponta a ponta com banco real', () => {
  let db: Awaited<ReturnType<typeof createScratchDb>>;
  let pricing: typeof import('@/lib/pricing');
  let runtime: typeof import('@/lib/price-table-runtime');
  let rules: typeof import('@/lib/price-discount-rules');
  let tabelaRoute: typeof import('../../app/api/admin/produtos/[id]/tabela-de-precos/route');
  let promoRoute: typeof import('../../app/api/admin/produtos/[id]/promocoes/route');
  let planosRoute: typeof import('../../app/api/portal/planos/route');

  const setSwitch = async (key: string, value: string) => {
    await db.sql`INSERT INTO system_settings (key, value) VALUES (${key}, ${value})
                 ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    runtime.clearPriceTableCache();
  };
  const calc = (over: Record<string, unknown> = {}) =>
    pricing.calcularPrecoServidor({
      tipoDePlano: '300k', qtdParcelasSolicitada: 6, descontoManualPercent: 40, productId: 'prod-rc-001', origem: 'duolife', ...over,
    } as any);
  const snapshotOf = (p: any) => pricing.snapshotFromClientData(pricing.snapshotFields(p, 'duolife') as any);
  const publishNewVersion = async (listPrice300k: number) => {
    const [{ id: fromId }] = await db.sql`SELECT id FROM price_tables WHERE product_id = 'prod-rc-001' AND status = 'published'`;
    const url = 'http://localhost/api/admin/produtos/prod-rc-001/tabela-de-precos';
    const created = await (await tabelaRoute.POST(jsonReq(url, 'POST', { action: 'new_draft', fromTableId: fromId }), ctxOf('prod-rc-001'))).json();
    expect(created.ok).toBe(true);
    // o rascunho é editável; a rota publica como o administrador faria
    await db.sql`UPDATE price_plans SET list_price = ${listPrice300k} WHERE price_table_id = ${created.id} AND plan_code = '300k'`;
    const pub = await tabelaRoute.POST(jsonReq(url, 'POST', { action: 'publish', tableId: created.id }), ctxOf('prod-rc-001'));
    expect((await pub.json()).ok).toBe(true);
    runtime.clearPriceTableCache();
    return created as { id: string; version: number };
  };
  const setPromotion = async (active: boolean) => {
    const base = 'http://localhost/api/admin/produtos/prod-rc-001/promocoes';
    let [row] = await db.sql`SELECT id FROM price_promotions WHERE product_id = 'prod-rc-001' ORDER BY created_at LIMIT 1`;
    if (!row) row = await (await promoRoute.POST(jsonReq(base, 'POST', { name: '6x sem juros' }), ctxOf('prod-rc-001'))).json();
    const res = await promoRoute.PATCH(jsonReq(base, 'PATCH', { id: row.id, active }), ctxOf('prod-rc-001'));
    expect(res.status).toBe(200);
    runtime.clearPriceTableCache();
  };

  beforeAll(async () => {
    db = await createScratchDb(['039-price-tables.sql', '040-seed-rc-advogados-price-table.sql', '041-price-promotions.sql']);
    holder.sql = db.sql;
    // tabelas externas ao módulo de preços que o cálculo consulta (vazias: espelho do Wix sem planos nem cupons)
    await db.sql`CREATE TABLE system_settings (key TEXT PRIMARY KEY, value TEXT)`;
    await db.sql`CREATE TABLE wix_collections (id TEXT PRIMARY KEY, collection_id TEXT, collection_name TEXT)`;
    await db.sql`CREATE TABLE wix_items (id TEXT PRIMARY KEY, wix_collection_id TEXT, payload JSONB, is_active BOOLEAN DEFAULT true, created_at TIMESTAMPTZ DEFAULT now())`;
    await db.sql`UPDATE products SET flow_key = 'rc_advogados_v1' WHERE id = 'prod-rc-001'`.catch(() => {});
    pricing = await import('@/lib/pricing');
    runtime = await import('@/lib/price-table-runtime');
    rules = await import('@/lib/price-discount-rules');
    tabelaRoute = await import('../../app/api/admin/produtos/[id]/tabela-de-precos/route');
    promoRoute = await import('../../app/api/admin/produtos/[id]/promocoes/route');
    planosRoute = await import('../../app/api/portal/planos/route');

    // o administrador publica o rascunho criado pela migração 040
    const [draft] = await db.sql`SELECT id FROM price_tables WHERE product_id = 'prod-rc-001' AND status = 'draft'`;
    expect(draft).toBeDefined();
    const pub = await tabelaRoute.POST(
      jsonReq('http://localhost/api/admin/produtos/prod-rc-001/tabela-de-precos', 'POST', { action: 'publish', tableId: draft.id }),
      ctxOf('prod-rc-001')
    );
    expect((await pub.json()).ok).toBe(true);
  });
  afterAll(async () => { await db?.drop(); });
  beforeEach(() => runtime.clearPriceTableCache());

  // Estado compartilhado, em ordem: a), b), c) contam a história de uma cotação.
  let cotacaoA: any;
  let snapA: any;

  it('a) chave ligada, 300k, desconto 40, 6x, duolife: 771,24 em 6x de 128,54 pela tabela, com snapshot', async () => {
    await setSwitch('price_table_enabled', 'true');
    cotacaoA = await calc();
    expect(cotacaoA).toMatchObject({ fonte: 'tabela', valorTotal: 771.24, valorParcela: 128.54, qtdParcelas: 6, valorOriginal: 1200, descontoPercentual: 40, semJuros: false });
    const campos = pricing.snapshotFields(cotacaoA, 'duolife') as any;
    expect(campos.priceTableId).toBe(cotacaoA.priceTableId);
    expect(campos.priceTableVersion).toBe(1);
    expect(campos.priceTableId).toBeTruthy();
    snapA = snapshotOf(cotacaoA);
    expect(snapA).toMatchObject({ priceTableVersion: 1, descontoPercentual: 40, semJuros: false, descontoOrigem: 'vendedor' });
  });

  it('b) nova versão com 300k mais caro: com o snapshot continua 771,24; sem snapshot usa o preço novo', async () => {
    const v2 = await publishNewVersion(1500);
    expect(v2.version).toBe(2);
    const comSnapshot = await calc({ snapshot: snapA });
    expect(comSnapshot).toMatchObject({ valorTotal: 771.24, valorParcela: 128.54, priceTableVersion: 1, fonte: 'tabela' });
    const semSnapshot = await calc();
    expect(semSnapshot!.priceTableVersion).toBe(2);
    expect(semSnapshot!.valorOriginal).toBe(1500);
    expect(semSnapshot!.valorTotal).toBeGreaterThan(771.24);
    // preço novo = tabela v2 pelo mesmo motor (1500 * 0,6 = 900 de base; 6x com juros)
    const t2 = await runtime.loadPublishedPriceTable('prod-rc-001');
    const esperado = runtime.priceFromTable(t2!, { planCode: '300k', installments: 6, discountPct: 40, semJuros: false });
    expect(semSnapshot!.valorTotal).toBe(esperado.total);
    expect(semSnapshot!.valorParcela).toBe(esperado.installmentValue);
  });

  it('c) promoção 6x sem juros: cotação nova sai 6x de 120,00 (total 720); a antiga não muda; snapshot com promoção sobrevive ao fim dela', async () => {
    await setPromotion(true);
    // volta ao preço da v1 para os números ficarem os da planilha: usa o snapshot da v1 só para a cotação antiga
    const nova = await calc();
    // a v2 tem 300k a 1500: a promoção deve valer sobre a tabela publicada (v2)
    expect(nova).toMatchObject({ fonte: 'tabela', semJuros: true, qtdParcelas: 6, priceTableVersion: 2 });
    const t2 = await runtime.loadPublishedPriceTable('prod-rc-001');
    const semJuros = runtime.priceFromTable(t2!, { planCode: '300k', installments: 6, discountPct: 40, semJuros: true });
    expect(nova!.valorTotal).toBe(semJuros.total);
    expect(nova!.valorParcela).toBe(semJuros.installmentValue);

    // a cotação antiga (snapshot da v1, sem promoção) não muda
    expect(await calc({ snapshot: snapA })).toMatchObject({ valorTotal: 771.24, valorParcela: 128.54, semJuros: false });

    // número da planilha: v1 com promoção = 6x de 120,00 / 720,00 (cotação nova na v1, via snapshot da v1 com a lista
    // de parcelas sem juros da promoção; R14: a lista prevalece sobre o boolean antigo)
    const v1Promo = await calc({ snapshot: { ...snapA, semJurosParcelas: [6] } });
    expect(v1Promo).toMatchObject({ valorParcela: 120, valorTotal: 720, semJuros: true, priceTableVersion: 1 });

    // snapshot tirado com a promoção ativa continua em 120,00 depois que ela é desligada
    const snapPromo = snapshotOf(nova);
    expect(snapPromo!.semJuros).toBe(true);
    expect(snapPromo!.semJurosParcelas).toEqual([6]);
    await setPromotion(false);
    const depois = await calc({ snapshot: snapPromo });
    expect(depois).toMatchObject({ semJuros: true, valorParcela: nova!.valorParcela, valorTotal: nova!.valorTotal });
    // e uma cotação nova, sem promoção, volta a ter juros
    expect((await calc())!.semJuros).toBe(false);
  });

  it('c2) com a v1 publicada de novo no mundo real (300k a 1200), a promoção dá exatamente 120,00 x 6 = 720,00', async () => {
    // mundo paralelo no mesmo banco: arquiva a v2 e republica a cópia da v1 por nova versão com o preço oficial
    await publishNewVersion(1200);
    await setPromotion(true);
    const nova = await calc();
    expect(nova).toMatchObject({ fonte: 'tabela', valorOriginal: 1200, semJuros: true, qtdParcelas: 6, valorParcela: 120, valorTotal: 720 });
    await setPromotion(false);
    expect(await calc()).toMatchObject({ valorParcela: 128.54, valorTotal: 771.24, semJuros: false });
  });

  it('d) chave desligada, sem snapshot: cálculo antigo; origem wix; plano fora da tabela; parcelamento; cupom com desconto do vendedor', async () => {
    await setSwitch('price_table_enabled', 'false');
    expect((await calc())!.fonte).toBe('legado');

    await setSwitch('price_table_enabled', 'true');
    expect((await calc({ origem: 'wix' }))!.fonte).toBe('legado');
    expect(await calc({ tipoDePlano: '200k' })).toBeNull();

    const erro = async (over: Record<string, unknown>) => {
      try { await calc(over); } catch (e) { return e; }
      return null;
    };
    const e5 = (await erro({ qtdParcelasSolicitada: 5 })) as any;
    expect(e5).toBeInstanceOf(rules.PrecoRegraError);
    expect(e5.code).toBe('parcelamento_nao_permitido');
    const eCupom = (await erro({ cupomCodigo: 'QUALQUER', descontoManualPercent: 10 })) as any;
    expect(eCupom).toBeInstanceOf(rules.PrecoRegraError);
    expect(eCupom.code).toBe('cupom_com_desconto_vendedor');
  });

  describe('e) paridade da grade (rota /api/portal/planos real) com calcularPrecoServidor', () => {
    const buscarGrade = async () => {
      const res = await planosRoute.GET(new Request('http://localhost/api/portal/planos?productId=prod-rc-001'));
      expect(res.status).toBe(200);
      return res.json();
    };

    for (const comPromocao of [false, true]) {
      it(`todos os planos, faixas e parcelas ${comPromocao ? 'com' : 'sem'} promoção ativa`, async () => {
        await setSwitch('price_table_enabled', 'true');
        await setPromotion(comPromocao);
        const body = await buscarGrade();
        expect(body.fontePreco).toBe('tabela');
        expect(body.promocaoSemJuros).toBe(comPromocao);

        const tabela = (await runtime.loadPublishedPriceTable('prod-rc-001'))!;
        const porCodigo = new Map<string, any>(body.planos.map((p: any) => [String(p.tipoDePlano).trim().toLowerCase(), p]));
        let comparados = 0;
        for (const plano of tabela.plans) {
          const p = porCodigo.get(plano.planCode.trim().toLowerCase());
          expect(p?.precos, `plano ${plano.planCode} sem grade na rota`).toBeDefined();
          for (const tier of tabela.tiers) {
            const celulas = p.precos[String(tier.discountPct)] ?? {};
            const esperadas = tabela.allowedInstallments.filter((n) => n <= (plano.maxInstallments ?? tabela.maxInstallments));
            expect(Object.keys(celulas).map(Number).sort((a, b) => a - b), `${plano.planCode}/${tier.discountPct}`).toEqual(esperadas);
            for (const n of esperadas) {
              const r = await calc({ tipoDePlano: plano.planCode, qtdParcelasSolicitada: n, descontoManualPercent: tier.discountPct });
              const c = celulas[String(n)];
              expect(r!.fonte).toBe('tabela');
              expect(c.parcela, `${plano.planCode} ${tier.discountPct}% ${n}x parcela`).toBe(r!.valorParcela);
              expect(c.total, `${plano.planCode} ${tier.discountPct}% ${n}x total`).toBe(r!.valorTotal);
              comparados++;
            }
          }
        }
        expect(comparados).toBeGreaterThan(100);
        await setPromotion(false);
      }, 60_000);
    }
  });
});
