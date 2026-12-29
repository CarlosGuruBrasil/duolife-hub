import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({
  client: null as null | Record<string, unknown>,
  activeSale: false,
  otherQuote: false,
}));

vi.mock('@/lib/pg', () => {
  const sql = vi.fn(async (strings: TemplateStringsArray) => {
    const q = strings.join('?');
    if (q.includes('FROM insurance_clients')) return state.client ? [state.client] : [];
    if (q.includes('FROM sales')) return state.activeSale ? [{ id: 's1' }] : [];
    if (q.includes('FROM cotacoes')) return state.otherQuote ? [{ id: 'c1' }] : [];
    return [];
  });
  return { sql };
});
vi.mock('@/lib/schema', () => ({ ensureSchema: vi.fn(async () => undefined) }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

import { POST } from '../../app/api/internal/rc/clients/lookup/route';

const CPF = '12345678901';
const EMAIL = 'maria.souza@example.com';

function req(body: unknown, auth = true) {
  return new NextRequest('http://localhost/api/internal/rc/clients/lookup', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(auth ? { authorization: 'Bearer tok-test' } : {}) },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  process.env.WORKSYSTEM_API_TOKEN = 'tok-test';
  state.client = {
    id: 'cli1',
    full_name: 'Maria Souza Oliveira',
    email: EMAIL,
    phone: '(48) 99999-0000',
    birth_date: '1990-05-17',
  };
  state.activeSale = false;
  state.otherQuote = false;
});

describe('POST /api/internal/rc/clients/lookup', () => {
  it('401 sem Bearer', async () => {
    const res = await POST(req({ documentNumber: CPF, whatsappPhone: '48999990000' }, false));
    expect(res.status).toBe(401);
  });

  it('400 com body inválido', async () => {
    const res = await POST(req({ documentNumber: '1' }));
    expect(res.status).toBe(400);
  });

  it('CPF inexistente', async () => {
    state.client = null;
    const res = await POST(req({ documentNumber: CPF, whatsappPhone: '48999990000' }));
    expect(await res.json()).toEqual({ ok: true, exists: false, decision: null, masked: null });
  });

  it('telefone igual em outro formato aplica e mascara os dados', async () => {
    const res = await POST(req({ documentNumber: '123.456.789-01', whatsappPhone: '+55 48 99999-0000' }));
    const text = await res.text();
    const json = JSON.parse(text);
    expect(json.exists).toBe(true);
    expect(json.decision).toEqual({ action: 'apply' });
    expect(json.masked).toEqual({
      fullName: 'Maria S. O.',
      email: 'm***@example.com',
      phone: '(48) *****-0000',
      birthDate: '1990-**-**',
    });
    expect(text).not.toContain(EMAIL);
    expect(text).not.toContain(CPF);
    expect(text).not.toContain('99999-0000');
  });

  it('apólice ativa gera conflito ACTIVE_POLICY sem vazar dados', async () => {
    state.activeSale = true;
    const res = await POST(req({ documentNumber: CPF, whatsappPhone: '48999990000' }));
    const text = await res.text();
    expect(JSON.parse(text).decision).toEqual({ action: 'conflict', reason: 'ACTIVE_POLICY' });
    expect(text).not.toContain(EMAIL);
    expect(text).not.toContain(CPF);
  });

  it('vínculo com outra corretora gera OTHER_BROKER', async () => {
    state.otherQuote = true;
    const res = await POST(req({ documentNumber: CPF, whatsappPhone: '48999990000' }));
    expect((await res.json()).decision).toEqual({ action: 'conflict', reason: 'OTHER_BROKER' });
  });

  it('telefone diferente gera PHONE_MISMATCH', async () => {
    const res = await POST(req({ documentNumber: CPF, whatsappPhone: '11988887777' }));
    expect((await res.json()).decision).toEqual({ action: 'conflict', reason: 'PHONE_MISMATCH' });
  });
});
