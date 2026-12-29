import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';

// Banco descartável para testes de integração. Só existe com TEST_DATABASE_URL; sem ela, as suítes são ignoradas.
export const TEST_DB_URL = process.env.TEST_DATABASE_URL;

export async function createScratchDb(migrations: string[]) {
  const schema = `t_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const admin = postgres(TEST_DB_URL!, { max: 1, onnotice: () => {} });
  await admin.unsafe(`CREATE SCHEMA ${schema}`);
  const sql = postgres(TEST_DB_URL!, { max: 1, onnotice: () => {}, connection: { search_path: schema } });
  await sql.unsafe(`CREATE TABLE products (id TEXT PRIMARY KEY, name TEXT, code TEXT)`);
  await sql`INSERT INTO products (id, name, code) VALUES ('prod-rc-001', 'RC Advogados', 'RC-ADV-001'), ('prod-x', 'Outro', 'X-001')`;
  for (const file of migrations) {
    const text = (await readFile(join(process.cwd(), 'db', 'migrations', file), 'utf8')).replace(/^\uFEFF/, '');
    await sql.begin((tx) => tx.unsafe(text));
  }
  return {
    sql,
    async drop() {
      await sql.end({ timeout: 5 });
      await admin.unsafe(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end({ timeout: 5 });
    },
  };
}
