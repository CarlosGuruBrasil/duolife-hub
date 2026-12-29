import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import { createScratchDb, TEST_DB_URL } from './_db';

const h = vi.hoisted(() => ({ sql: null as any }));
vi.mock('@/lib/pg', () => ({
  sql: Object.assign((...a: any[]) => h.sql(...a), { begin: (fn: any) => h.sql.begin(fn) }),
}));
vi.mock('@/lib/schema', () => ({ ensureSchema: vi.fn(async () => undefined) }));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/whatsapp-events', () => ({ notifyWhatsappEvent: vi.fn() }));
vi.mock('@/lib/auth', () => ({
  verifyPartnerAuth: vi.fn(async () => ({ userId: 'u1', partnerId: 'p1', email: 'u@example.com', name: 'Usuario', role: 'admin' })),
  getPartnerAccessContext: vi.fn(async () => ({ isCorretoraUser: false, partnerId: 'p1', visibleUserIds: [] })),
  unauthorized: () => new Response(null, { status: 401 }),
}));

import { POST } from '../../app/api/portal/cotacoes/[id]/resolver-duplicidade/route';

const d = TEST_DB_URL ? describe : describe.skip;

d('resolver duplicidade cadastral no banco real', () => {
  let db: Awaited<ReturnType<typeof createScratchDb>>;
  beforeAll(async () => {
    db = await createScratchDb(['023-create-action-audit-logs.sql']);
    await db.sql`CREATE TABLE cotacoes (id TEXT PRIMARY KEY, partner_id TEXT, client_id TEXT, client_name TEXT, client_email TEXT,
      client_phone TEXT, client_data JSONB, cadastral_conflict JSONB, status TEXT, updated_at TIMESTAMPTZ)`;
    await db.sql`CREATE TABLE insurance_clients (id TEXT PRIMARY KEY, full_name TEXT, email TEXT, phone TEXT, birth_date DATE)`;
    await db.sql`INSERT INTO insurance_clients VALUES ('cli', 'Nome Original', 'o@example.com', '48999990000', NULL)`;
    await db.sql`INSERT INTO cotacoes VALUES ('q1', 'p1', 'cli', 'Nome Novo', 'n@example.com', '48988887777', '{}'::jsonb,
      ${JSON.stringify({ hasConflict: true, resolved: false })}::text::jsonb, 'duplicidade_cadastral', NOW())`;
    h.sql = db.sql;
  });
  afterAll(async () => db?.drop());

  it('resolve o conflito e registra a auditoria', async () => {
    const res = await POST(
      new NextRequest('http://x', { method: 'POST', body: JSON.stringify({ choice: 'MANTER_ORIGINAL' }) }),
      { params: Promise.resolve({ id: 'q1' }) },
    );
    expect(res.status).toBe(200);
    const [q] = await db.sql`SELECT status, client_name FROM cotacoes WHERE id = 'q1'`;
    expect(q).toMatchObject({ status: 'rascunho', client_name: 'Nome Original' });
    const audit = await db.sql`SELECT action, target_id, user_id FROM action_audit_logs`;
    expect(audit).toMatchObject([{ action: 'RESOLVER_DUPLICIDADE_CADASTRAL', target_id: 'q1', user_id: 'u1' }]);
  });
});
