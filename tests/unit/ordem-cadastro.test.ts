import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Vendas e cotações saem sempre do cadastro mais novo para o mais antigo,
// inclusive com filtro de data e no relatório exportado.
const LISTAS = [
  ['app/admin/vendas/page.tsx', 's'],
  ['app/portal/vendas/page.tsx', 's'],
  ['app/api/admin/vendas/exportar/route.ts', 's'],
  ['app/api/portal/vendas/exportar/route.ts', 's'],
  ['app/admin/cotacoes/page.tsx', 'c'],
  ['app/portal/cotacoes/page.tsx', 'c'],
] as const;

describe('ordem das listas de vendas e cotações', () => {
  it.each(LISTAS)('%s ordena pelo cadastro mais recente', (arquivo, apelido) => {
    const fonte = readFileSync(arquivo, 'utf8');
    // a consulta principal é a única cujo ORDER BY começa a linha logo após o WHERE ${where}
    const ordem = fonte.match(/WHERE \$\{where\}\s+ORDER BY ([^\r\n]+)/)?.[1];
    expect(ordem).toBe(`${apelido}.created_at DESC`);
  });
});
