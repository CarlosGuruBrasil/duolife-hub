import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({
  calls: [] as { text: string; values: unknown[] }[],
  returning: [] as { id: string }[],
}));

vi.mock('@/lib/pg', () => {
  const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?');
    state.calls.push({ text, values });
    if (text.includes('UPDATE cotacoes')) return state.returning;
    return [];
  });
  return { sql };
});
vi.mock('@/lib/schema', () => ({ ensureSchema: vi.fn(async () => undefined) }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

import { POST } from '../../app/api/internal/rc/quotes/expire-drafts/route';

function req(body?: unknown, auth = true) {
  return new NextRequest('http://localhost/api/internal/rc/quotes/expire-drafts', {
    method: 'POST',
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(auth ? { authorization: 'Bearer tok-test' } : {}) },
    ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
}

const updates = () => state.calls.filter((c) => c.text.includes('UPDATE cotacoes'));

beforeEach(() => {
  process.env.WORKSYSTEM_API_TOKEN = 'tok-test';
  delete process.env.WORKSYSTEM_CORRETORA_ID;
  state.calls = [];
  state.returning = [];
});

// O mock de SQL não avalia datas: "31 dias anonimiza / 29 dias não" é verificado no nível do
// predicado (updated_at < now() - intervalo de `days` dias, com days vinculado como parâmetro).
describe('POST /api/internal/rc/quotes/expire-drafts', () => {
  it('emite um único UPDATE com alvo, filtros e anonimização corretos', async () => {
    const res = await POST(req({}));
    expect(res.status).toBe(200);
    const ups = updates();
    expect(ups).toHaveLength(1);
    const t = ups[0].text;
    expect(t).toContain("external_ref LIKE 'whatsapp:%'");
    expect(t).toContain("status = 'rascunho'");
    expect(t).toContain("product_id = 'prod-rc-001'");
    expect(t).toContain('corretora_id =');
    expect(t).toContain('updated_at < now() - make_interval(days => ');
    expect(t).toContain("client_name = 'Cliente anonimizado'");
    expect(t).toContain("client_cpf_cnpj = 'ANON-' || id");
    expect(t).toContain('client_email = NULL');
    expect(t).toContain('client_phone = NULL');
    expect(t).toContain("client_data = '{}'::jsonb");
    expect(t).toContain('cadastral_conflict = NULL');
    expect(t).toContain('client_id = NULL');
    expect(t).toContain("status = 'expirada'");
    expect(t).toContain('RETURNING id');
    expect(t).not.toMatch(/DELETE/i);
    expect(t).not.toContain('external_ref =');
    expect(t).not.toContain('insurance_clients');
  });

  it('days padrão 30 vinculado como parâmetro; corretora vinculada', async () => {
    await POST(req({}));
    const v = updates()[0].values;
    expect(v).toContain(30);
    expect(v).toContain('corretora_net4life_001');
  });

  it('days personalizado 45', async () => {
    const res = await POST(req({ days: 45 }));
    expect(res.status).toBe(200);
    expect(updates()[0].values).toContain(45);
    expect(updates()[0].values).not.toContain(30);
  });

  it('sem corpo usa 30', async () => {
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(updates()[0].values).toContain(30);
  });

  it('JSON inválido é tratado como {} (30)', async () => {
    const res = await POST(req('{nao-json'));
    expect(res.status).toBe(200);
    expect(updates()[0].values).toContain(30);
  });

  it('days=3 -> 400 sem SQL', async () => {
    const res = await POST(req({ days: 3 }));
    expect(res.status).toBe(400);
    expect(state.calls).toHaveLength(0);
  });

  it("days='x' -> 400 sem SQL", async () => {
    const res = await POST(req({ days: 'x' }));
    expect(res.status).toBe(400);
    expect(state.calls).toHaveLength(0);
  });

  it('days acima de 365 ou não inteiro -> 400', async () => {
    expect((await POST(req({ days: 366 }))).status).toBe(400);
    expect((await POST(req({ days: 10.5 }))).status).toBe(400);
    expect(state.calls).toHaveLength(0);
  });

  it('sem Bearer -> 401 e nenhum SQL', async () => {
    const res = await POST(req({}, false));
    expect(res.status).toBe(401);
    expect(state.calls).toHaveLength(0);
  });

  it('expired = número de linhas do RETURNING (0 e 2)', async () => {
    state.returning = [];
    expect(await (await POST(req({}))).json()).toEqual({ ok: true, expired: 0 });
    state.returning = [{ id: 'a' }, { id: 'b' }];
    expect(await (await POST(req({}))).json()).toEqual({ ok: true, expired: 2 });
  });
});
