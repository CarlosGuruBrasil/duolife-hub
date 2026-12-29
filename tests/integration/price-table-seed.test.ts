import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computePrice } from '@/lib/price-engine';
import fixture from '../fixtures/rc-adv-planilha-oficial.json';
import { createScratchDb, TEST_DB_URL } from './_db';

// Migração 040: a carga da planilha oficial, lida de volta do banco, tem de reproduzir a planilha célula a célula.
const d = TEST_DB_URL ? describe : describe.skip;

d('migração 040 — carga da planilha oficial', () => {
  let db: Awaited<ReturnType<typeof createScratchDb>>;
  let tableId: string;
  beforeAll(async () => {
    db = await createScratchDb(['039-price-tables.sql', '040-seed-rc-advogados-price-table.sql']);
    [{ id: tableId }] = await db.sql`SELECT id FROM price_tables WHERE product_id = 'prod-rc-001'`;
  });
  afterAll(async () => { await db?.drop(); });

  it('carrega 7 planos, 4 beneficiários, 5 faixas e 30 taxas, em rascunho', async () => {
    const [t] = await db.sql`SELECT status, source_type, allowed_installments, interest_from_installments, interest_party FROM price_tables WHERE id = ${tableId}`;
    expect(t.status).toBe('draft');
    expect(t.source_type).toBe('spreadsheet');
    expect(t.allowed_installments).toEqual([1, 2, 3, 4, 6]);
    expect(t.interest_from_installments).toBe(5);
    expect(t.interest_party).toBe('adm');
    const [c] = await db.sql`SELECT
      (SELECT count(*) FROM price_plans WHERE price_table_id = ${tableId})::int AS plans,
      (SELECT count(*) FROM price_parties WHERE price_table_id = ${tableId})::int AS parties,
      (SELECT count(*) FROM price_tiers WHERE price_table_id = ${tableId})::int AS tiers,
      (SELECT count(*) FROM price_tier_rates WHERE price_table_id = ${tableId})::int AS rates`;
    expect(c).toEqual({ plans: 7, parties: 4, tiers: 5, rates: 30 });
  });

  it('é idempotente: aplicar a 040 de novo não duplica', async () => {
    const text = await readFile(join(process.cwd(), 'db', 'migrations', '040-seed-rc-advogados-price-table.sql'), 'utf8');
    await db.sql.unsafe(text);
    const [{ n }] = await db.sql`SELECT count(*)::int AS n FROM price_tables WHERE product_id = 'prod-rc-001'`;
    expect(n).toBe(1);
  });

  it('o 100k só aceita à vista (max_installments 1)', async () => {
    const [p] = await db.sql`SELECT max_installments FROM price_plans WHERE price_table_id = ${tableId} AND plan_code = '100k'`;
    expect(p.max_installments).toBe(1);
  });

  it('lido do banco e calculado pelo motor, bate com a planilha (faixa x plano x parcelas)', async () => {
    const [t] = await db.sql`SELECT iof_rate, interest_month, interest_from_installments, max_installments, allowed_installments FROM price_tables WHERE id = ${tableId}`;
    const parties = await db.sql`SELECT party_code AS code, method FROM price_parties WHERE price_table_id = ${tableId} ORDER BY sort_order`;
    const plans = await db.sql`SELECT plan_code, list_price, max_installments FROM price_plans WHERE price_table_id = ${tableId}`;
    const tiers = await db.sql`SELECT id, discount_pct FROM price_tiers WHERE price_table_id = ${tableId}`;
    const rateRows = await db.sql`SELECT tier_id, party_code, from_installments, rate FROM price_tier_rates WHERE price_table_id = ${tableId}`;
    let compared = 0;
    for (const c of fixture.cases) {
      const plan = plans.find((p) => p.plan_code === c.plan)!;
      const tier = tiers.find((x) => Number(x.discount_pct) === c.discount)!;
      const r = computePrice({
        listPrice: Number(plan.list_price), discountPct: c.discount, installments: c.n,
        iofRate: Number(t.iof_rate), interestMonth: Number(t.interest_month), interestFromInstallments: t.interest_from_installments,
        maxInstallments: plan.max_installments ?? t.max_installments, allowedInstallments: t.allowed_installments,
        parties: parties.map((p) => ({ code: p.code, method: p.method })),
        rates: rateRows.filter((x) => x.tier_id === tier.id).map((x) => ({ party: x.party_code, fromInstallments: x.from_installments, rate: Number(x.rate) })),
      });
      const dividido = c.n >= 2 && c.n <= 4;
      expect(r.price, `${c.discount}% ${c.plan}`).toBe(c.price);
      expect(Math.abs(r.installmentValue - c.installment)).toBeLessThanOrEqual(dividido ? 0.005 + 1e-9 : 1e-9);
      for (const k of ['kev', 'broker', 'estipulante', 'adm'] as const)
        expect(Math.abs(r.distributionPerInstallment[k] - c[k]), `${c.discount}% ${c.plan} ${c.n}x ${k}`).toBeLessThanOrEqual(dividido ? 0.005 : 1e-6);
      compared++;
    }
    expect(compared).toBe(155);
  });

  it('a carga passa na validação de publicação', async () => {
    await expect(db.sql`UPDATE price_tables SET status = 'published', published_at = now() WHERE id = ${tableId}`).resolves.toBeDefined();
  });

  it('não faz nada se o produto não existir', async () => {
    const other = await createScratchDb(['039-price-tables.sql']);
    await other.sql`DELETE FROM products WHERE id = 'prod-rc-001'`;
    const text = await readFile(join(process.cwd(), 'db', 'migrations', '040-seed-rc-advogados-price-table.sql'), 'utf8');
    await other.sql.unsafe(text);
    const [{ n }] = await other.sql`SELECT count(*)::int AS n FROM price_tables`;
    expect(n).toBe(0);
    await other.drop();
  });
});
