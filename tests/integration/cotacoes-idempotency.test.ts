import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScratchDb, TEST_DB_URL } from './_db';
import postgres from 'postgres';

// Migração 046: chave de idempotência da cotação. Roda só com TEST_DATABASE_URL (Postgres descartável).
const d = TEST_DB_URL ? describe : describe.skip;

d('migração 046 — chave de idempotência em cotacoes', () => {
  let db: Awaited<ReturnType<typeof createScratchDb>>;
  let pool: postgres.Sql;
  beforeAll(async () => {
    db = await createScratchDb([]);
    await db.sql.unsafe(`CREATE TABLE cotacoes (id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text, flow_type TEXT, client_name TEXT)`);
    const texto = (await import('node:fs')).readFileSync('db/migrations/046-cotacoes-idempotency-key.sql', 'utf8');
    await db.sql.unsafe(texto);
    // Conexões separadas, para a corrida ser de verdade.
    const schema = (await db.sql<{ s: string }[]>`SELECT current_schema() AS s`)[0].s;
    pool = postgres(TEST_DB_URL!, { max: 8, onnotice: () => {}, connection: { search_path: schema } });
  });
  afterAll(async () => {
    await pool?.end({ timeout: 5 });
    await db?.drop();
  });

  // Mesmo trecho que a rota usa.
  const criar = (chave: string | null, nome: string) => pool`
    INSERT INTO cotacoes (flow_type, client_name, idempotency_key)
    VALUES ('worksystem', ${nome}, ${chave})
    ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
    RETURNING id
  `;

  it('a mesma chave nunca gera duas cotações, mesmo com 8 chamadas ao mesmo tempo', async () => {
    const resultados = await Promise.all(Array.from({ length: 8 }, (_, i) => criar('proposta-corrida-1', `tentativa ${i}`)));

    expect(resultados.filter((r) => r.length === 1)).toHaveLength(1);
    const [{ total }] = await db.sql<{ total: string }[]>`SELECT COUNT(*)::text AS total FROM cotacoes WHERE idempotency_key = 'proposta-corrida-1'`;
    expect(total).toBe('1');
  });

  it('cotações sem chave continuam livres (várias com NULL)', async () => {
    await criar(null, 'sem chave 1');
    await criar(null, 'sem chave 2');
    const [{ total }] = await db.sql<{ total: string }[]>`SELECT COUNT(*)::text AS total FROM cotacoes WHERE idempotency_key IS NULL`;
    expect(Number(total)).toBeGreaterThanOrEqual(2);
  });

  it('chaves diferentes criam cotações diferentes', async () => {
    const a = await criar('proposta-A-12345', 'A');
    const b = await criar('proposta-B-12345', 'B');
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
  });

  it('a migração é idempotente', async () => {
    const texto = (await import('node:fs')).readFileSync('db/migrations/046-cotacoes-idempotency-key.sql', 'utf8');
    await expect(db.sql.unsafe(texto)).resolves.toBeDefined();
  });
});
