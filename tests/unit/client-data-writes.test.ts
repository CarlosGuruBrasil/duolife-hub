import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// postgres.js já serializa o parâmetro de colunas jsonb: `${JSON.stringify(x)}::jsonb` grava
// uma STRING dentro do jsonb (e `col || ...` vira array). Forma correta: `::text::jsonb` ou sql.json().
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

describe('gravação de cotacoes.client_data', () => {
  it('nenhuma atribuição usa JSON.stringify(...)::jsonb direto', () => {
    const root = join(import.meta.dirname, '..', '..');
    const ruins: string[] = [];
    for (const file of [...walk(join(root, 'app')), ...walk(join(root, 'src'))]) {
      readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (/client_data\s*=.*JSON\.stringify.*\}::jsonb/.test(line) && !line.includes('::text::jsonb')) {
          ruins.push(`${file.replace(root + '/', '')}:${i + 1}`);
        }
      });
    }
    expect(ruins).toEqual([]);
  });
});
