import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fixture from '../fixtures/rc-adv-planilha-oficial.json';
import { createScratchDb, TEST_DB_URL } from './_db';

const holder: { sql?: any } = {};
vi.mock('@/lib/pg', () => ({ sql: new Proxy(function () {} as any, {
  apply: (_t, _this, args) => holder.sql(...args),
  get: (_t, prop) => holder.sql[prop],
}) }));

const d = TEST_DB_URL ? describe : describe.skip;

d('leitor da tabela publicada e promoções', () => {
  let db: Awaited<ReturnType<typeof createScratchDb>>;
  let rt: typeof import('@/lib/price-table-runtime');
  let PrecoRegraError: typeof import('@/lib/price-discount-rules').PrecoRegraError;
  beforeAll(async () => {
    db = await createScratchDb(['039-price-tables.sql', '040-seed-rc-advogados-price-table.sql', '041-price-promotions.sql']);
    holder.sql = db.sql;
    rt = await import('@/lib/price-table-runtime');
    ({ PrecoRegraError } = await import('@/lib/price-discount-rules'));
  });
  afterAll(async () => { await db?.drop(); });
  beforeEach(() => rt.clearPriceTableCache());

  it('sem tabela publicada devolve null', async () => {
    expect(await rt.loadPublishedPriceTable('prod-rc-001')).toBeNull();
  });

  describe('com a tabela publicada', () => {
    let table: NonNullable<Awaited<ReturnType<typeof rt.loadPublishedPriceTable>>>;
    beforeAll(async () => {
      await db.sql`UPDATE price_tables SET status = 'published', published_at = now() WHERE product_id = 'prod-rc-001'`;
      rt.clearPriceTableCache();
      table = (await rt.loadPublishedPriceTable('prod-rc-001'))!;
    });

    it('carrega 7 planos, 5 faixas e parcelamentos 1,2,3,4,6', () => {
      expect(table.plans).toHaveLength(7);
      expect(table.tiers).toHaveLength(5);
      expect(table.allowedInstallments).toEqual([1, 2, 3, 4, 6]);
      expect(table.productId).toBe('prod-rc-001');
    });

    it('loadPriceTableById ignora status e devolve a mesma tabela', async () => {
      const t2 = await rt.loadPriceTableById(table.id);
      expect(t2?.id).toBe(table.id);
      expect(await rt.loadPriceTableById('nao-existe')).toBeNull();
    });

    it('bate com os 155 casos da planilha oficial', () => {
      let n = 0;
      for (const c of fixture.cases) {
        const r = rt.priceFromTable(table, { planCode: c.plan, installments: c.n, discountPct: c.discount, semJuros: false });
        const dividido = c.n >= 2 && c.n <= 4;
        expect(r.price, `${c.discount}% ${c.plan}`).toBe(c.price);
        expect(Math.abs(r.installmentValue - c.installment)).toBeLessThanOrEqual(dividido ? 0.005 + 1e-9 : 1e-9);
        n++;
      }
      expect(n).toBe(155);
    });

    it('valores fixos do 300k', () => {
      const p = (discountPct: number, installments: number, semJuros = false) =>
        rt.priceFromTable(table, { planCode: '300k', installments, discountPct, semJuros });
      expect(p(0, 6).installmentValue).toBe(214.23);
      expect(p(0, 6).total).toBe(1285.38);
      expect(p(40, 6).installmentValue).toBe(128.54);
      expect(p(40, 2).installmentValue).toBe(360);
      expect(p(40, 6, true).installmentValue).toBe(120);
      expect(p(40, 6, true).total).toBe(720);
      expect(p(40, 6).listPrice).toBe(1200);
    });

    it('plano comparado sem diferenciar maiúsculas e com espaços', () => {
      expect(rt.priceFromTable(table, { planCode: ' 1.5MI ', installments: 1, discountPct: 0, semJuros: false }).listPrice).toBe(2660);
    });

    it('plano desconhecido lança erro', () => {
      expect(() => rt.priceFromTable(table, { planCode: 'xx', installments: 1, discountPct: 0, semJuros: false })).toThrow('plano não encontrado');
    });

    it('parcelamento não permitido lança PrecoRegraError', () => {
      const bad = (planCode: string, installments: number) => () =>
        rt.priceFromTable(table, { planCode, installments, discountPct: 0, semJuros: false });
      expect(bad('100k', 2)).toThrow(PrecoRegraError);
      expect(bad('300k', 5)).toThrow(PrecoRegraError);
      try { bad('300k', 5)(); } catch (e: any) { expect(e.code).toBe('parcelamento_nao_permitido'); }
    });

    it('erro de parcelamento do próprio motor (teto do plano) vira PrecoRegraError', () => {
      const t = { ...table, plans: table.plans.map((p) => (p.planCode === '300k' ? { ...p, maxInstallments: 2 } : p)) };
      expect(t.allowedInstallments).toContain(3);
      let err: any;
      try { rt.priceFromTable(t, { planCode: '300k', installments: 3, discountPct: 0, semJuros: false }); } catch (e) { err = e; }
      expect(err).toBeInstanceOf(PrecoRegraError);
      expect(err.code).toBe('parcelamento_nao_permitido');
      expect(err.message).toBe('Parcelamento em 3x não está disponível para este plano.');
    });

    it('buildPriceGrid', () => {
      const g = rt.buildPriceGrid(table, { semJuros: false });
      expect(g['300k']['40']['6']).toEqual({ parcela: 128.54, total: 771.24 });
      expect(g['100k']['0']['1']).toBeDefined();
      expect(g['100k']['0']['5']).toBeUndefined();
      expect(g['100k']['0']['2']).toBeUndefined();
      expect(g['300k']['40']['5']).toBeUndefined();
      expect(rt.buildPriceGrid(table, { semJuros: true })['300k']['40']['6']).toEqual({ parcela: 120, total: 720 });
    });
  });

  describe('promoções', () => {
    const now = new Date('2026-12-18T12:00:00Z');
    beforeEach(async () => { await db.sql`DELETE FROM price_promotions`; });
    const ins = (active: boolean, starts: string | null, ends: string | null) =>
      db.sql`INSERT INTO price_promotions (product_id, kind, installments, name, starts_at, ends_at, active)
             VALUES ('prod-rc-001', 'no_interest', '{6}', 'Promo 6x', ${starts}, ${ends}, ${active})`;

    it('sem registro: null', async () => { expect(await rt.getActivePromotion('prod-rc-001', now)).toBeNull(); });
    it('ativa sem datas', async () => {
      await ins(true, null, null);
      const p = await rt.getActivePromotion('prod-rc-001', now);
      expect(p).toMatchObject({ kind: 'no_interest', installments: [6] });
      expect(typeof p!.id).toBe('string');
    });
    it('início no futuro: null', async () => { await ins(true, '2027-01-01T00:00:00Z', null); expect(await rt.getActivePromotion('prod-rc-001', now)).toBeNull(); });
    it('fim no passado: null', async () => { await ins(true, null, '2026-12-01T00:00:00Z'); expect(await rt.getActivePromotion('prod-rc-001', now)).toBeNull(); });
    it('dentro da janela: ativa', async () => { await ins(true, '2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z'); expect(await rt.getActivePromotion('prod-rc-001', now)).not.toBeNull(); });
    it('inativa: null', async () => { await ins(false, null, null); expect(await rt.getActivePromotion('prod-rc-001', now)).toBeNull(); });
  });
});
