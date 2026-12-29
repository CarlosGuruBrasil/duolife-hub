import { describe, it, expect, beforeEach, vi } from 'vitest';

type Row = Record<string, any>;
const db = vi.hoisted(() => ({
  splitWallets: [] as Row[],
  corretoras: [] as Row[],
  partners: [] as Row[],
  routes: [] as Row[],
}));

// Banco em memória: reconhece só as consultas que wallets.ts faz.
const { mockSql } = vi.hoisted(() => {
  const fn: any = vi.fn(async (strings: TemplateStringsArray, ...v: any[]) => {
    const q = strings.join('?').replace(/\s+/g, ' ').trim().toLowerCase();
    if (q.includes('union all')) {
      const w = v[0];
      return [
        ...db.splitWallets.filter((r) => r.wallet_id === w).map((r) => ({ kind: 'split_wallet', id: r.id, label: r.label })),
        ...db.corretoras.filter((r) => r.asaas_wallet_id === w).map((r) => ({ kind: 'corretora', id: r.id, label: r.nome_fantasia })),
        ...db.partners.filter((r) => r.asaas_wallet_id === w).map((r) => ({ kind: 'partner', id: r.id, label: r.nome_fantasia })),
      ];
    }
    if (q.startsWith('insert into split_wallets')) {
      const row = { id: `sw-${db.splitWallets.length + 1}`, label: v[0], wallet_id: v[1], status: v[2], active: true, created_by: v[3] };
      db.splitWallets.push(row);
      return [{ id: row.id }];
    }
    if (q.includes('from split_party_routes')) return db.routes.filter((r) => r.split_wallet_id === v[0]).slice(0, 1);
    if (q.startsWith('update split_wallets set active')) {
      const r = db.splitWallets.find((x) => x.id === v[1]); if (r) r.active = v[0]; return [];
    }
    if (q.startsWith('update split_wallets set label')) {
      const r = db.splitWallets.find((x) => x.id === v[1]); if (r) r.label = v[0]; return [];
    }
    if (q.startsWith('select') && q.includes('from split_wallets')) return db.splitWallets;
    const confirm = (rows: Row[], col: string, w: string) => rows.forEach((r) => {
      if (r[col] === w && (r.status === 'formato_ok' || r.status === 'subconta_verificada' || r.asaas_wallet_status === 'formato_ok' || r.asaas_wallet_status === 'subconta_verificada')) {
        if ('status' in r) r.status = 'confirmada'; else r.asaas_wallet_status = 'confirmada';
      }
    });
    if (q.startsWith('update split_wallets set status')) { confirm(db.splitWallets, 'wallet_id', v[0]); return []; }
    if (q.startsWith('update corretoras set asaas_wallet_status')) { confirm(db.corretoras, 'asaas_wallet_id', v[0]); return []; }
    if (q.startsWith('update partners set asaas_wallet_status')) { confirm(db.partners, 'asaas_wallet_id', v[0]); return []; }
    throw new Error('consulta não prevista no teste: ' + q);
  });
  return { mockSql: fn };
});

const asaasRequest = vi.hoisted(() => vi.fn());
const setEnv = vi.hoisted(() => vi.fn());
vi.mock('@/lib/pg', () => ({ sql: mockSql }));
vi.mock('@/lib/asaas-client', () => ({ asaasRequest: (...a: any[]) => asaasRequest(...a) }));
vi.mock('@/lib/system-settings', () => ({ getAsaasConfig: vi.fn(async () => ({ isSandbox: true })) }));
vi.mock('@/lib/split/config', () => ({ setSplitWalletsEnvironmentIfEmpty: (...a: any[]) => setEnv(...a) }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

import {
  validateWalletId,
  createSplitWallet,
  updateSplitWallet,
  deactivateSplitWallet,
  listSplitWallets,
  verifySubaccountWallet,
  validateAndMarkWallet,
  markWalletsConfirmed,
} from '@/lib/split/wallets';

const W1 = '11111111-aaaa-4bbb-8ccc-111111111111';
const W2 = '22222222-aaaa-4bbb-8ccc-222222222222';
const owner = { kind: 'corretora' as const, id: 'c1' };

beforeEach(() => {
  db.splitWallets.length = 0; db.corretoras.length = 0; db.partners.length = 0; db.routes.length = 0;
  asaasRequest.mockReset(); setEnv.mockReset();
});

describe('verifySubaccountWallet', () => {
  it('encontrada: devolve nome e status', async () => {
    asaasRequest.mockResolvedValue({ data: [{ walletId: W1, name: 'KEV Subconta', status: 'APPROVED' }] });
    expect(await verifySubaccountWallet(W1)).toEqual({ found: true, name: 'KEV Subconta', status: 'APPROVED' });
    expect(asaasRequest).toHaveBeenCalledWith(`/accounts?walletId=${W1}`);
  });
  it('lista vazia: found false', async () => {
    asaasRequest.mockResolvedValue({ data: [] });
    expect(await verifySubaccountWallet(W1)).toEqual({ found: false });
  });
  it('se a API ignorar o filtro e devolver outra carteira, não dá como encontrada', async () => {
    asaasRequest.mockResolvedValue({ data: [{ walletId: W2, name: 'Outra' }] });
    expect(await verifySubaccountWallet(W1)).toEqual({ found: false });
  });
  it('erro de rede devolve { error }', async () => {
    asaasRequest.mockRejectedValue(new Error('timeout'));
    expect(await verifySubaccountWallet(W1)).toEqual({ error: 'timeout' });
  });
});

describe('validateWalletId', () => {
  it('formato inválido é recusado', async () => {
    const r = await validateWalletId('abc', owner);
    expect(r.ok).toBe(false);
  });
  it('carteira livre é aceita', async () => {
    expect(await validateWalletId(W1, owner)).toEqual({ ok: true });
  });
  it('carteira já usada por OUTRA corretora é recusada citando quem usa', async () => {
    db.corretoras.push({ id: 'c2', nome_fantasia: 'Corretora Beta', asaas_wallet_id: W1 });
    const r = await validateWalletId(W1, owner);
    expect(r.ok).toBe(false);
    expect((r as any).error).toContain('Corretora Beta');
  });
  it('o mesmo dono mantendo o valor é aceito', async () => {
    db.corretoras.push({ id: 'c1', nome_fantasia: 'Alfa', asaas_wallet_id: W1 });
    expect(await validateWalletId(W1, owner)).toEqual({ ok: true });
  });
  it('corretora pode usar a mesma carteira de uma entrada de split_wallets (mesma conta)', async () => {
    db.splitWallets.push({ id: 'sw-1', label: 'Net4Life', wallet_id: W1 });
    expect(await validateWalletId(W1, owner)).toEqual({ ok: true });
  });
  it('carteira igual a uma de split_wallets é recusada para parceiro', async () => {
    db.splitWallets.push({ id: 'sw-1', label: 'KEV', wallet_id: W1 });
    const r = await validateWalletId(W1, { kind: 'partner', id: 'p1' });
    expect(r.ok).toBe(false);
    expect((r as any).error).toContain('KEV');
  });
});

describe('validateAndMarkWallet', () => {
  it('subconta da Duolife ⇒ subconta_verificada com o nome na nota', async () => {
    asaasRequest.mockResolvedValue({ data: [{ walletId: W1, name: 'KEV Subconta' }] });
    const r = await validateAndMarkWallet(W1, owner);
    expect(r).toMatchObject({ ok: true, status: 'subconta_verificada' });
    expect((r as any).note).toContain('KEV Subconta');
  });
  it('conta externa ⇒ formato_ok com a nota de que será confirmada na primeira cobrança', async () => {
    asaasRequest.mockResolvedValue({ data: [] });
    const r = await validateAndMarkWallet(W1, owner);
    expect(r).toMatchObject({ ok: true, status: 'formato_ok' });
    expect((r as any).note).toContain('primeira cobrança');
  });
  it('erro de rede na verificação nunca bloqueia o cadastro', async () => {
    asaasRequest.mockRejectedValue(new Error('fora do ar'));
    expect(await validateAndMarkWallet(W1, owner)).toMatchObject({ ok: true, status: 'formato_ok' });
  });
  it('formato inválido ⇒ erro, sem consultar o Asaas', async () => {
    const r = await validateAndMarkWallet('xyz', owner);
    expect(r.ok).toBe(false);
    expect(asaasRequest).not.toHaveBeenCalled();
  });
});

describe('cadastro de carteiras', () => {
  it('cria, lista e grava o ambiente na primeira carteira', async () => {
    const r = await createSplitWallet({ label: 'KEV', walletId: W1, createdBy: 'admin' });
    expect(r).toMatchObject({ ok: true, id: 'sw-1', status: 'formato_ok' });
    expect(setEnv).toHaveBeenCalledWith('sandbox');
    expect((await listSplitWallets())).toHaveLength(1);
  });
  it('recusa carteira repetida', async () => {
    db.splitWallets.push({ id: 'sw-0', label: 'Antiga', wallet_id: W1 });
    const r = await createSplitWallet({ label: 'KEV', walletId: W1, createdBy: 'admin' });
    expect(r.ok).toBe(false);
  });
  it('desativar com rota ativa é recusado; sem rota, desativa', async () => {
    db.splitWallets.push({ id: 'sw-1', label: 'KEV', wallet_id: W1, active: true });
    db.routes.push({ price_table_id: 't1', party_code: 'kev', split_wallet_id: 'sw-1' });
    expect((await deactivateSplitWallet('sw-1')).ok).toBe(false);
    expect(db.splitWallets[0].active).toBe(true);
    db.routes.length = 0;
    expect((await updateSplitWallet('sw-1', { active: false })).ok).toBe(true);
    expect(db.splitWallets[0].active).toBe(false);
  });
});

describe('markWalletsConfirmed', () => {
  it('confirma formato_ok e subconta_verificada e não toca em confirmada', async () => {
    db.splitWallets.push({ id: 'a', wallet_id: W1, status: 'formato_ok' });
    db.corretoras.push({ id: 'c1', asaas_wallet_id: W2, asaas_wallet_status: 'subconta_verificada' });
    await markWalletsConfirmed([W1, W2]);
    expect(db.splitWallets[0].status).toBe('confirmada');
    expect(db.corretoras[0].asaas_wallet_status).toBe('confirmada');
  });
});
