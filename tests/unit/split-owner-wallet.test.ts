import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const queries = vi.hoisted(() => [] as { q: string; v: any[] }[]);
const { mockSql } = vi.hoisted(() => {
  const fn: any = vi.fn(async (strings: TemplateStringsArray, ...v: any[]) => {
    const q = strings.join('?').replace(/\s+/g, ' ').trim();
    queries.push({ q, v });
    if (/^SELECT id, metadata, address/.test(q)) return [{ id: 'c1', metadata: {}, address: {}, socios_adicionais: [] }];
    if (/^SELECT id, razao_social, nome_fantasia, person_type/.test(q))
      return [{ id: 'p1', razao_social: 'Parceiro', nome_fantasia: 'Parceiro', person_type: 'pj', cnpj: null, cpf: null, email: 'p@x.com', phone: null, status: 'active', corretora_id: 'c1', address: {} }];
    if (q.startsWith('UPDATE corretoras SET razao_social')) return [{ id: 'c1', razao_social: 'Alfa', nome_fantasia: 'Alfa', metadata: {} }];
    if (q.startsWith('UPDATE partners SET razao_social')) return [{ id: 'p1' }];
    if (q.startsWith('SELECT id, password_hash')) return [{ id: 'pu1', role: 'broker', is_active: true }];
    if (q.startsWith('UPDATE partner_users')) return [{ id: 'pu1' }];
    return [];
  });
  return { mockSql: fn };
});
const validate = vi.hoisted(() => vi.fn());
vi.mock('@/lib/auth', () => ({
  verifyAdminAuth: async () => ({ userId: 'u1', name: 'Admin', email: 'a@x', role: 'admin' }),
  unauthorized: () => Response.json({ error: 'Não autorizado' }, { status: 401 }),
  isPlatformAdmin: () => true,
}));
vi.mock('@/lib/pg', () => ({ sql: mockSql }));
vi.mock('@/lib/schema', () => ({ ensureSchema: async () => {} }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock('@/lib/action-audit', () => ({ recordActionAudit: vi.fn(), calculateObjectDiff: () => ({}) }));
vi.mock('@/lib/split/wallets', () => ({ validateAndMarkWallet: (...a: any[]) => validate(...a) }));

import { PATCH as patchCorretora } from '../../app/api/admin/corretoras/[id]/route';
import { PATCH as patchParceiro } from '../../app/api/admin/parceiros/[id]/route';
import { resolveOwnerWalletInput } from '@/lib/split/owner-wallet';

const WALLET = '11111111-aaaa-4bbb-8ccc-111111111111';
const patch = (body: unknown) =>
  new NextRequest('http://localhost/x', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const walletUpdates = () => queries.filter((x) => /^UPDATE (corretoras|partners) SET asaas_wallet_id/.test(x.q));

beforeEach(() => {
  queries.length = 0;
  validate.mockReset();
});

describe('resolveOwnerWalletInput', () => {
  it('campo ausente: não mexe na carteira', async () => {
    expect(await resolveOwnerWalletInput('corretora', 'c1', undefined)).toEqual({ ok: true, update: null });
    expect(validate).not.toHaveBeenCalled();
  });
  it('vazio ou null: limpa a carteira sem validar', async () => {
    expect(await resolveOwnerWalletInput('corretora', 'c1', '  ')).toEqual({ ok: true, update: { walletId: null, status: null } });
    expect(await resolveOwnerWalletInput('partner', 'p1', null)).toEqual({ ok: true, update: { walletId: null, status: null } });
  });
  it('valor informado: valida como o dono certo e devolve o status', async () => {
    validate.mockResolvedValue({ ok: true, status: 'subconta_verificada', note: 'ok' });
    const r = await resolveOwnerWalletInput('partner', 'p1', ` ${WALLET} `);
    expect(validate).toHaveBeenCalledWith(WALLET, { kind: 'partner', id: 'p1' });
    expect(r).toEqual({ ok: true, update: { walletId: WALLET, status: 'subconta_verificada' }, note: 'ok' });
  });
  it('inválida/repetida: devolve o erro', async () => {
    validate.mockResolvedValue({ ok: false, error: 'Esta carteira já é usada por corretora: Beta.' });
    const r = await resolveOwnerWalletInput('corretora', 'c1', WALLET);
    expect(r).toEqual({ ok: false, error: 'Esta carteira já é usada por corretora: Beta.' });
  });
});

describe('PATCH corretora com asaas_wallet_id', () => {
  it('carteira repetida ⇒ 400 e nada é gravado', async () => {
    validate.mockResolvedValue({ ok: false, error: 'Esta carteira já é usada por parceiro: X.' });
    const res = await patchCorretora(patch({ asaas_wallet_id: WALLET }), ctx('c1'));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('já é usada');
    expect(queries.some((x) => x.q.startsWith('UPDATE corretoras SET razao_social'))).toBe(false);
    expect(walletUpdates()).toHaveLength(0);
  });
  it('carteira válida ⇒ grava formato_ok junto com a atualização', async () => {
    validate.mockResolvedValue({ ok: true, status: 'formato_ok', note: 'externa' });
    const res = await patchCorretora(patch({ asaas_wallet_id: WALLET }), ctx('c1'));
    expect(res.status).toBe(200);
    const w = walletUpdates();
    expect(w).toHaveLength(1);
    expect(w[0].v).toContain(WALLET);
    expect(w[0].v).toContain('formato_ok');
    expect((await res.json()).walletNote).toBe('externa');
  });
  it('sem o campo, o PATCH segue como hoje (nenhuma consulta de carteira)', async () => {
    const res = await patchCorretora(patch({ nome_fantasia: 'Alfa Corretora' }), ctx('c1'));
    expect(res.status).toBe(200);
    expect(validate).not.toHaveBeenCalled();
    expect(walletUpdates()).toHaveLength(0);
  });
  it('string vazia limpa a carteira', async () => {
    const res = await patchCorretora(patch({ asaas_wallet_id: '' }), ctx('c1'));
    expect(res.status).toBe(200);
    expect(walletUpdates()[0].v).toEqual([null, null, null, 'c1']);
  });
});

describe('PATCH parceiro com asaas_wallet_id', () => {
  it('repetida ⇒ 400', async () => {
    validate.mockResolvedValue({ ok: false, error: 'Esta carteira já é usada por corretora: X.' });
    const res = await patchParceiro(patch({ asaas_wallet_id: WALLET }), ctx('p1'));
    expect(res.status).toBe(400);
    expect(queries.some((x) => x.q.startsWith('UPDATE partners SET razao_social'))).toBe(false);
  });
  it('válida ⇒ grava', async () => {
    validate.mockResolvedValue({ ok: true, status: 'formato_ok' });
    const res = await patchParceiro(patch({ asaas_wallet_id: WALLET }), ctx('p1'));
    expect(res.status).toBe(200);
    expect(walletUpdates()[0].q).toContain('UPDATE partners');
    expect(walletUpdates()[0].v).toContain(WALLET);
  });
});
