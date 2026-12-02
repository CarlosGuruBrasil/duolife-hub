import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Guarda arquitetural: todo e-mail de negócio deve sair pelo motor de Gatilhos & Fluxos
 * (src/lib/triggers/dispatcher.ts). Só a camada de envio e o botão de teste do admin
 * podem chamar sendMail / sendEmail / sendTemplatedEmail diretamente.
 */
const ALLOWED = new Set(
  [
    'src/lib/mailer.ts',
    'src/lib/email-service.ts',
    'src/lib/triggers/dispatcher.ts',
    'app/api/admin/emails/test/route.ts',
  ].map((p) => path.normalize(p))
);

const ROOT = path.resolve(__dirname, '../..');
const DIRECT_SEND = /\b(sendMail|sendEmail|sendTemplatedEmail|sendEmailViaNet4Life)\s*\(/;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe('E-mails somente via Gatilhos & Fluxos', () => {
  it('nenhum módulo de app/ ou src/ envia e-mail diretamente fora da camada permitida', () => {
    const offenders = [...walk(path.join(ROOT, 'app')), ...walk(path.join(ROOT, 'src'))]
      .map((f) => path.relative(ROOT, f))
      .filter((rel) => !ALLOWED.has(path.normalize(rel)))
      .filter((rel) => rel !== path.normalize('src/lib/net4life-service.ts'))
      .filter((rel) => DIRECT_SEND.test(fs.readFileSync(path.join(ROOT, rel), 'utf8')));

    expect(offenders).toEqual([]);
  });
});
