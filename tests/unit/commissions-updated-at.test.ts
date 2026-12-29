import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = join(process.cwd(), 'db/migrations');
const all = readdirSync(DIR).filter((f) => f.endsWith('.sql')).map((f) => readFileSync(join(DIR, f), 'utf8'));
const schemaTs = readFileSync(join(process.cwd(), 'src/lib/schema.ts'), 'utf8');

describe('commissions.updated_at', () => {
  it('uma migração cria a coluna (o estorno por reembolso/BR-031 grava updated_at)', () => {
    expect(all.some((s) => /ALTER TABLE commissions ADD COLUMN IF NOT EXISTS updated_at/i.test(s))).toBe(true);
  });
  it('o schema em runtime também garante a coluna', () => {
    expect(schemaTs).toMatch(/ALTER TABLE commissions ADD COLUMN IF NOT EXISTS updated_at/);
  });
});
