import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScratchDb, TEST_DB_URL } from './_db';

// Migração 039: estrutura da tabela de preços. Roda só com TEST_DATABASE_URL (Postgres descartável).
const d = TEST_DB_URL ? describe : describe.skip;

d('migração 039 — tabelas de preço', () => {
  let db: Awaited<ReturnType<typeof createScratchDb>>;
  let n = 0;
  beforeAll(async () => { db = await createScratchDb(['039-price-tables.sql']); });
  afterAll(async () => { await db?.drop(); });

  // Monta uma tabela rascunho mínima e válida para publicar: 1 plano, 4 beneficiários, 1 faixa, 6x com juros.
  async function draft(opts: { interest?: number; interestParty?: string | null; with6x?: boolean; plans?: number; residuals?: number; ratesSum?: number; altFrom?: number } = {}) {
    const sql = db.sql;
    const id = `tbl-${++n}`;
    const o = { interest: 0.02, interestParty: 'adm', with6x: true, plans: 1, residuals: 1, ratesSum: 0.9, altFrom: 5, ...opts };
    await sql`INSERT INTO price_tables (id, product_id, version, name, interest_month, interest_from_installments, interest_party, status)
              VALUES (${id}, 'prod-rc-001', ${n}, 'teste', ${o.interest}, 5, null, 'draft')`;
    for (const [i, c] of ['kev', 'broker', 'estipulante'].entries())
      await sql`INSERT INTO price_parties (price_table_id, party_code, label, method, payee_kind, sort_order)
                VALUES (${id}, ${c}, ${c}, 'pct_of_price', 'external', ${i + 1})`;
    if (o.residuals >= 1)
      await sql`INSERT INTO price_parties (price_table_id, party_code, label, method, payee_kind, sort_order)
                VALUES (${id}, 'adm', 'ADM', 'residual', 'company', 4)`;
    for (let p = 0; p < o.plans; p++)
      await sql`INSERT INTO price_plans (id, price_table_id, plan_code, display_name, coverage, list_price, sort_order)
                VALUES (${`${id}-p${p}`}, ${id}, ${`p${p}`}, 'Plano', 300000, 1200, ${p})`;
    await sql`INSERT INTO price_tiers (id, price_table_id, discount_pct) VALUES (${`${id}-t0`}, ${id}, 0)`;
    const each = o.ratesSum / 3;
    const froms = o.with6x ? [1, o.altFrom] : [1];
    for (const from of froms) for (const c of ['kev', 'broker', 'estipulante'])
      await sql`INSERT INTO price_tier_rates (price_table_id, tier_id, party_code, from_installments, rate)
                VALUES (${id}, ${`${id}-t0`}, ${c}, ${from}, ${each})`;
    if (o.interestParty && o.residuals >= 1) await sql`UPDATE price_tables SET interest_party = ${o.interestParty} WHERE id = ${id}`;
    return id;
  }
  const publish = (id: string) => db.sql`UPDATE price_tables SET status = 'published', published_at = now() WHERE id = ${id}`;

  it('publica uma tabela válida', async () => {
    const id = await draft();
    await expect(publish(id)).resolves.toBeDefined();
  });
  it('rejeita desconto 45', async () => {
    const id = await draft();
    await expect(db.sql`INSERT INTO price_tiers (id, price_table_id, discount_pct) VALUES ('x45', ${id}, 45)`).rejects.toThrow();
  });
  it('rejeita segundo residual na mesma tabela', async () => {
    const id = await draft();
    await expect(db.sql`INSERT INTO price_parties (price_table_id, party_code, label, method, payee_kind, sort_order)
                        VALUES (${id}, 'adm2', 'ADM 2', 'residual', 'company', 9)`).rejects.toThrow();
  });
  it('rejeita publicar sem plano', async () => { await expect(publish(await draft({ plans: 0 }))).rejects.toThrow(/plano/i); });
  it('rejeita publicar sem residual', async () => { await expect(publish(await draft({ residuals: 0 }))).rejects.toThrow(/resto|residual/i); });
  it('rejeita publicar com juros > 0 sem interest_party', async () => {
    await expect(publish(await draft({ interestParty: null }))).rejects.toThrow(/juros/i);
  });
  it('rejeita publicar quando a soma das taxas de uma faixa passa de 1', async () => {
    await expect(publish(await draft({ ratesSum: 1.2 }))).rejects.toThrow(/100%|soma/i);
  });
  it('rejeita publicar com juros a partir de 5x e sem taxas de from_installments >= 5', async () => {
    await expect(publish(await draft({ with6x: false }))).rejects.toThrow(/6x|parcel/i);
  });
  it('rejeita UPDATE/DELETE em filhos de tabela publicada', async () => {
    const id = await draft(); await publish(id);
    await expect(db.sql`UPDATE price_plans SET list_price = 1 WHERE price_table_id = ${id}`).rejects.toThrow(/publicad/i);
    await expect(db.sql`DELETE FROM price_tier_rates WHERE price_table_id = ${id}`).rejects.toThrow(/publicad/i);
    await expect(db.sql`INSERT INTO price_plans (id, price_table_id, plan_code, display_name, coverage, list_price)
                        VALUES ('nv', ${id}, 'novo', 'Novo', 1, 1)`).rejects.toThrow(/publicad/i);
  });
  it('permite arquivar a publicada e nada além', async () => {
    const id = await draft(); await publish(id);
    await expect(db.sql`UPDATE price_tables SET name = 'outro' WHERE id = ${id}`).rejects.toThrow(/publicad/i);
    await expect(db.sql`UPDATE price_tables SET status = 'archived' WHERE id = ${id}`).resolves.toBeDefined();
  });
  it('FK composta: taxa não aceita party_code de outra tabela', async () => {
    const a = await draft(); const b = await draft();
    await expect(db.sql`INSERT INTO price_tier_rates (price_table_id, tier_id, party_code, from_installments, rate)
                        VALUES (${a}, ${`${a}-t0`}, 'inexistente', 1, 0.1)`).rejects.toThrow();
    await db.sql`INSERT INTO price_parties (price_table_id, party_code, label, method, payee_kind, sort_order)
                 VALUES (${b}, 'so_b', 'Só B', 'pct_of_price', 'external', 9)`;
    await expect(db.sql`INSERT INTO price_tier_rates (price_table_id, tier_id, party_code, from_installments, rate)
                        VALUES (${a}, ${`${a}-t0`}, 'so_b', 1, 0.1)`).rejects.toThrow();
  });
  it('price_audit rejeita UPDATE e DELETE', async () => {
    const [r] = await db.sql`INSERT INTO price_audit (entity, entity_id, action) VALUES ('price_table', 'x', 'save_draft') RETURNING id`;
    await expect(db.sql`UPDATE price_audit SET action = 'y' WHERE id = ${r.id}`).rejects.toThrow();
    await expect(db.sql`DELETE FROM price_audit WHERE id = ${r.id}`).rejects.toThrow();
  });
  it('guarda sem arredondar (D-B)', async () => {
    const id = await draft();
    await db.sql`UPDATE price_plans SET list_price = 516.67 WHERE price_table_id = ${id}`;
    await db.sql`UPDATE price_tier_rates SET rate = 0.123456 WHERE tier_id = ${`${id}-t0`} AND party_code = 'kev' AND from_installments = 1`;
    const [p] = await db.sql`SELECT list_price::text AS v FROM price_plans WHERE price_table_id = ${id}`;
    const [r] = await db.sql`SELECT rate::text AS v FROM price_tier_rates WHERE tier_id = ${`${id}-t0`} AND party_code = 'kev' AND from_installments = 1`;
    expect(Number(p.v)).toBe(516.67);
    expect(Number(r.v)).toBe(0.123456);
  });

  // --- achados da revisão independente ---
  it('rejeita publicar quando um parcelamento com juros usaria os percentuais do à vista', async () => {
    // juros a partir de 5x, mas o conjunto "de N em diante" só começa no 6x: o 5x permitido cairia no conjunto do à vista
    const id = await draft({ altFrom: 6 });
    await db.sql`UPDATE price_tables SET allowed_installments = '{1,5,6}' WHERE id = ${id}`;
    await expect(publish(id)).rejects.toThrow(/juros|5x/i);
  });
  it('aceita publicar quando o conjunto de percentuais começa exatamente no primeiro parcelamento com juros', async () => {
    const id = await draft({ altFrom: 5 });
    await db.sql`UPDATE price_tables SET allowed_installments = '{1,5,6}' WHERE id = ${id}`;
    await expect(publish(id)).resolves.toBeDefined();
  });
  it('não deixa mover linhas para fora de uma tabela publicada', async () => {
    const pub = await draft({ plans: 2 });
    const other = await draft();
    await publish(pub);
    await expect(db.sql`UPDATE price_plans SET price_table_id = ${other} WHERE price_table_id = ${pub}`).rejects.toThrow(/publicada/i);
  });
  it('não deixa inserir uma tabela já nascida como publicada', async () => {
    await expect(db.sql`INSERT INTO price_tables (id, product_id, version, name, status)
                        VALUES ('pub-direta', 'prod-rc-001', 9999, 'x', 'published')`).rejects.toThrow(/rascunho|publica/i);
  });
  it('não deixa esvaziar o histórico com TRUNCATE', async () => {
    await db.sql`INSERT INTO price_audit (entity, entity_id, action) VALUES ('price_table', 'x', 'teste')`;
    await expect(db.sql`TRUNCATE price_audit`).rejects.toThrow(/histórico/i);
  });
});
