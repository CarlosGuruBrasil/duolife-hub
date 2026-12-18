import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const state = vi.hoisted(() => ({
  calls: [] as { text: string; values: unknown[] }[],
}));

vi.mock('@/lib/pg', () => {
  const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?');
    state.calls.push({ text, values });
    if (text.includes('FROM partners')) return [{ id: 'partner_net4life_master' }];
    if (text.includes('INSERT INTO leads')) return [{ id: 'lead-1' }];
    return [];
  });
  return { sql };
});
vi.mock('@/lib/schema', () => ({ ensureSchema: vi.fn(async () => undefined) }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

import { PUT } from '../../app/api/internal/rc/leads/route';

function req(body: unknown, auth = true) {
  return new NextRequest('http://localhost/api/internal/rc/leads', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', ...(auth ? { authorization: 'Bearer tok-test' } : {}) },
    body: JSON.stringify(body),
  });
}

const inserts = () => state.calls.filter((c) => c.text.includes('INSERT INTO leads'));

beforeEach(() => {
  process.env.WORKSYSTEM_API_TOKEN = 'tok-test';
  delete process.env.WORKSYSTEM_PARTNER_ID;
  delete process.env.WORKSYSTEM_CORRETORA_ID;
  state.calls = [];
});

describe('PUT /api/internal/rc/leads', () => {
  it('duas chamadas iguais: mesmo leadId e um upsert por chamada', async () => {
    const body = { ticketId: 'T-123', phone: '(48) 99999-0000', name: 'Maria' };
    const r1 = await PUT(req(body));
    const r2 = await PUT(req(body));
    expect(r1.status).toBe(200);
    const j1 = await r1.json();
    const j2 = await r2.json();
    expect(j1).toEqual({ ok: true, leadId: 'lead-1' });
    expect(j2).toEqual(j1);

    const ins = inserts();
    expect(ins).toHaveLength(2);
    for (const c of ins) {
      expect(c.text).toContain('ON CONFLICT (source_system, external_id)');
      expect(c.text).toContain("WHERE source_system = 'whatsapp'");
      expect(c.text).toContain('DO UPDATE');
      expect(c.values).toContain('whatsapp:T-123');
      expect(c.values).toContain('whatsapp');
      expect(c.values).toContain('novo');
      expect(c.values).toContain('corretora_net4life_001');
      expect(c.values).toContain('partner_net4life_master');
    }
  });

  it('nome ausente não sobrescreve nome existente (COALESCE)', async () => {
    await PUT(req({ ticketId: 'T-1', phone: '48999990000' }));
    expect(inserts()[0].text).toMatch(/nome\s*=\s*COALESCE\(EXCLUDED\.nome, leads\.nome\)/);
  });

  it('401 sem Bearer', async () => {
    const res = await PUT(req({ ticketId: 'T', phone: '48999990000' }, false));
    expect(res.status).toBe(401);
    expect(inserts()).toHaveLength(0);
  });

  it('400 sem phone', async () => {
    expect((await PUT(req({ ticketId: 'T' }))).status).toBe(400);
  });

  it('400 com phone curto', async () => {
    expect((await PUT(req({ ticketId: 'T', phone: '12345-678' }))).status).toBe(400);
  });

  it('400 com ticketId vazio', async () => {
    expect((await PUT(req({ ticketId: '', phone: '48999990000' }))).status).toBe(400);
  });
});

describe('migração 040', () => {
  const sqlText = readFileSync(join(process.cwd(), 'db/migrations/040-whatsapp-sync-indexes.sql'), 'utf8');
  it('contém os dois índices e é aditiva', () => {
    expect(sqlText).toContain('cotacoes_whatsapp_external_ref');
    expect(sqlText).toContain('leads_whatsapp_external');
    expect(sqlText).not.toMatch(/\b(DROP|DELETE|UPDATE)\b/i);
  });
});
