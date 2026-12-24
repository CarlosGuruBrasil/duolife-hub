import { describe, it, expect, vi, beforeEach } from 'vitest';

const settings = vi.hoisted(() => ({} as Record<string, string>));
const table = vi.hoisted(() => ({ value: null as any }));
const rows = vi.hoisted(() => ({ fn: (_q: string, _v: any[]): any[] => [] }));
const { mockSql } = vi.hoisted(() => {
  const fn: any = vi.fn(async (strings: TemplateStringsArray, ...v: any[]) => rows.fn(strings.join('?').replace(/\s+/g, ' ').trim(), v));
  return { mockSql: fn };
});
vi.mock('@/lib/pg', () => ({ sql: mockSql }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock('@/lib/system-settings', () => ({ getSystemSetting: async (k: string, f?: string) => settings[k] ?? f ?? '' }));
vi.mock('@/lib/price-table-runtime', () => ({ loadPublishedPriceTable: async () => table.value }));

import { assertVendaApta } from '@/lib/split/gate';

const MSG_COR = 'Esta corretora ainda não tem a carteira Asaas cadastrada e não pode comercializar. Cadastre o walletId no cadastro da corretora.';
const MSG_PAR = 'Este parceiro ainda não tem a carteira Asaas cadastrada e não pode comercializar. Cadastre o walletId no cadastro do parceiro.';

/** Monta o "banco": quais rotas a tabela tem e quais carteiras existem. */
function world(o: { enabled?: boolean; kinds?: string[]; corretoraWallet?: string | null; partnerWallet?: string | null; partnerCorretora?: string | null }) {
  rows.fn = (q) => {
    if (q.includes('FROM split_table_config')) return [{ enabled: o.enabled ?? true }];
    if (q.includes('FROM split_party_routes')) return (o.kinds ?? []).map((k) => ({ destination_kind: k }));
    if (q.includes('FROM corretoras')) return [{ asaas_wallet_id: o.corretoraWallet ?? null }];
    if (q.includes('FROM partners')) return [{ asaas_wallet_id: o.partnerWallet ?? null, corretora_id: o.partnerCorretora ?? null }];
    return [];
  };
}

beforeEach(() => {
  for (const k of Object.keys(settings)) delete settings[k];
  table.value = { id: 'pt-1' };
  mockSql.mockClear();
  rows.fn = () => [];
});

describe('assertVendaApta', () => {
  it('"exigir carteira" desligado ⇒ ok sem consultar o banco', async () => {
    const r = await assertVendaApta({ productId: 'p', corretoraId: 'c1', partnerId: null });
    expect(r).toEqual({ ok: true });
    expect(mockSql).not.toHaveBeenCalled();
  });

  it('ligado, mas produto sem tabela publicada ⇒ ok', async () => {
    settings.split_obrigatorio = 'true';
    table.value = null;
    expect(await assertVendaApta({ productId: 'p', corretoraId: 'c1', partnerId: null })).toEqual({ ok: true });
  });

  it('ligado, tabela com split desligado ⇒ ok', async () => {
    settings.split_obrigatorio = 'true';
    world({ enabled: false, kinds: ['sale_corretora'] });
    expect(await assertVendaApta({ productId: 'p', corretoraId: 'c1', partnerId: null })).toEqual({ ok: true });
  });

  it('ligado, tabela ligada mas sem rota da venda (só carteiras fixas) ⇒ ok mesmo sem carteira', async () => {
    settings.split_obrigatorio = 'true';
    world({ kinds: ['issuer', 'wallet'], corretoraWallet: null });
    expect(await assertVendaApta({ productId: 'p', corretoraId: 'c1', partnerId: null })).toEqual({ ok: true });
  });

  it('tabela com sale_corretora + corretora sem carteira ⇒ erro; com carteira ⇒ ok', async () => {
    settings.split_obrigatorio = 'true';
    world({ kinds: ['sale_corretora'], corretoraWallet: null });
    expect(await assertVendaApta({ productId: 'p', corretoraId: 'c1', partnerId: null })).toEqual({ ok: false, error: MSG_COR });
    world({ kinds: ['sale_corretora'], corretoraWallet: 'W-1' });
    expect(await assertVendaApta({ productId: 'p', corretoraId: 'c1', partnerId: null })).toEqual({ ok: true });
  });

  it('o mesmo caso sem carteira segue ok em outro produto cuja tabela não tem split', async () => {
    settings.split_obrigatorio = 'true';
    world({ kinds: ['sale_corretora'], corretoraWallet: null });
    expect((await assertVendaApta({ productId: 'a', corretoraId: 'c1', partnerId: null })).ok).toBe(false);
    world({ enabled: false, kinds: [], corretoraWallet: null });
    expect((await assertVendaApta({ productId: 'b', corretoraId: 'c1', partnerId: null })).ok).toBe(true);
  });

  it('sale_partner + parceiro sem carteira ⇒ erro do parceiro', async () => {
    settings.split_obrigatorio = 'true';
    world({ kinds: ['sale_partner'], partnerWallet: null });
    expect(await assertVendaApta({ productId: 'p', corretoraId: null, partnerId: 'pa1' })).toEqual({ ok: false, error: MSG_PAR });
  });

  it('corretora resolvida pelo parceiro quando a venda não traz corretora', async () => {
    settings.split_obrigatorio = 'true';
    world({ kinds: ['sale_corretora'], corretoraWallet: null, partnerCorretora: 'c9' });
    expect(await assertVendaApta({ productId: 'p', corretoraId: null, partnerId: 'pa1' })).toEqual({ ok: false, error: MSG_COR });
  });

  it('sem corretora e sem parceiro ⇒ ok', async () => {
    settings.split_obrigatorio = 'true';
    world({ kinds: ['sale_corretora', 'sale_partner'] });
    expect(await assertVendaApta({ productId: 'p', corretoraId: null, partnerId: null })).toEqual({ ok: true });
  });

  it('falha ao consultar o banco não derruba a venda (ok)', async () => {
    settings.split_obrigatorio = 'true';
    rows.fn = () => { throw new Error('db off'); };
    expect(await assertVendaApta({ productId: 'p', corretoraId: 'c1', partnerId: null })).toEqual({ ok: true });
  });
});
