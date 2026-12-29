import { describe, it, expect, beforeEach, vi } from 'vitest';

type Row = Record<string, any>;
const db = vi.hoisted(() => ({
  products: [] as Row[],
  tables: [] as Row[],
  parties: [] as Row[],
  wallets: [] as Row[],
  routes: [] as Row[],
  config: [] as Row[],
  plans: [] as Row[],
}));

const { mockSql } = vi.hoisted(() => {
  const fn: any = vi.fn(async (strings: TemplateStringsArray, ...v: any[]) => {
    const q = strings.join('?').replace(/\s+/g, ' ').trim().toLowerCase();
    if (q.includes('join products')) {
      return db.tables.map((t) => ({
        product_id: t.product_id,
        product_name: db.products.find((p) => p.id === t.product_id)?.name,
        price_table_id: t.id,
        version: t.version,
        status: t.status,
        enabled: db.config.find((c) => c.price_table_id === t.id)?.enabled ?? false,
      }));
    }
    if (q.startsWith('select') && q.includes('from price_plans')) return db.plans.filter((p) => p.price_table_id === v[0]);
    if (q.startsWith('select') && q.includes('from price_tables')) return db.tables.filter((t) => t.id === v[0]);
    if (q.startsWith('select') && q.includes('from price_parties')) return db.parties.filter((p) => p.price_table_id === v[0]);
    if (q.startsWith('select') && q.includes('from split_table_config')) return db.config.filter((c) => c.price_table_id === v[0]);
    if (q.startsWith('select') && q.includes('from split_party_routes')) return db.routes.filter((r) => r.price_table_id === v[0]);
    if (q.startsWith('select') && q.includes('from split_wallets')) return db.wallets;
    if (q.startsWith('delete from split_party_routes')) {
      db.routes = db.routes.filter((r) => r.price_table_id !== v[0]);
      return [];
    }
    if (q.startsWith('insert into split_party_routes')) {
      db.routes.push({ price_table_id: v[0], party_code: v[1], destination_kind: v[2], split_wallet_id: v[3] });
      return [];
    }
    if (q.startsWith('insert into split_table_config')) {
      const row = db.config.find((c) => c.price_table_id === v[0]);
      if (row) { row.enabled = v[1]; row.updated_by = v[2]; } else db.config.push({ price_table_id: v[0], enabled: v[1], updated_by: v[2] });
      return [];
    }
    throw new Error('consulta não prevista no teste: ' + q);
  });
  fn.begin = vi.fn(async (cb: (tx: any) => Promise<any>) => cb(fn));
  return { mockSql: fn };
});
vi.mock('@/lib/pg', () => ({ sql: mockSql }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

import {
  getTableSplitConfig,
  saveTableSplitRoutes,
  checkSplitReadiness,
  setTableSplitEnabled,
  copySplitConfig,
  listProductsWithTables,
} from '@/lib/split/routes';

const PARTIES = ['kev', 'broker', 'estipulante', 'adm'];
const seedParties = (tableId: string) =>
  PARTIES.forEach((code) =>
    db.parties.push({ price_table_id: tableId, party_code: code, label: code.toUpperCase(), method: 'pct_of_price' })
  );
const fullRoutes = [
  { partyCode: 'kev', kind: 'wallet' as const, splitWalletId: 'w-kev' },
  { partyCode: 'broker', kind: 'sale_corretora' as const, splitWalletId: null },
  { partyCode: 'estipulante', kind: 'issuer' as const, splitWalletId: null },
  { partyCode: 'adm', kind: 'wallet' as const, splitWalletId: 'w-adm' },
];

beforeEach(() => {
  db.products = [{ id: 'p1', name: 'RC Advogados' }, { id: 'p2', name: 'Outro Produto' }];
  db.tables = [
    { id: 'tA', product_id: 'p1', version: 2, status: 'published' },
    { id: 'tA1', product_id: 'p1', version: 1, status: 'archived' },
    { id: 'tB', product_id: 'p2', version: 1, status: 'published' },
  ];
  db.parties = [];
  ['tA', 'tA1', 'tB'].forEach(seedParties);
  db.wallets = [
    { id: 'w-kev', active: true },
    { id: 'w-adm', active: true },
    { id: 'w-off', active: false },
  ];
  db.routes = [];
  db.config = [];
  db.plans = [];
});

describe('checkSplitReadiness', () => {
  it('beneficiário sem rota ⇒ não pronta, citando o rótulo', async () => {
    const r = await checkSplitReadiness('tA');
    expect(r.ready).toBe(false);
    expect(r.issues.join(' ')).toContain('KEV');
    expect(r.parties.map((p) => p.code)).toEqual(PARTIES);
  });
  it('rota wallet com carteira inativa ⇒ não pronta', async () => {
    db.routes = [
      ...fullRoutes.map((x) => ({ price_table_id: 'tA', party_code: x.partyCode, destination_kind: x.kind, split_wallet_id: x.splitWalletId })),
    ].map((x) => (x.party_code === 'kev' ? { ...x, split_wallet_id: 'w-off' } : x));
    const r = await checkSplitReadiness('tA');
    expect(r.ready).toBe(false);
    expect(r.issues.join(' ')).toMatch(/inativa|não existe/);
  });
  it('tabela inexistente ⇒ não pronta', async () => {
    expect((await checkSplitReadiness('nada')).ready).toBe(false);
  });
});

describe('saveTableSplitRoutes e liga/desliga', () => {
  it('rota wallet sem splitWalletId ⇒ erro', async () => {
    const r = await saveTableSplitRoutes('tA', [{ partyCode: 'kev', kind: 'wallet', splitWalletId: null }], 'admin');
    expect(r.ok).toBe(false);
  });
  it('beneficiário que não pertence à tabela ⇒ erro', async () => {
    const r = await saveTableSplitRoutes('tA', [{ partyCode: 'fantasma', kind: 'issuer', splitWalletId: null }], 'admin');
    expect(r.ok).toBe(false);
  });
  it('tabela pronta liga; com issue não liga', async () => {
    expect((await setTableSplitEnabled('tA', true, 'admin')).ok).toBe(false);
    expect((await saveTableSplitRoutes('tA', fullRoutes, 'admin')).ok).toBe(true);
    expect((await setTableSplitEnabled('tA', true, 'admin')).ok).toBe(true);
    expect((await getTableSplitConfig('tA')).enabled).toBe(true);
  });
  it('remover rota de tabela ligada ⇒ erro e nada muda', async () => {
    await saveTableSplitRoutes('tA', fullRoutes, 'admin');
    await setTableSplitEnabled('tA', true, 'admin');
    const r = await saveTableSplitRoutes('tA', fullRoutes.slice(1), 'admin');
    expect(r.ok).toBe(false);
    expect(db.routes.filter((x) => x.price_table_id === 'tA')).toHaveLength(4);
  });
  it('desligar é sempre permitido', async () => {
    await saveTableSplitRoutes('tA', fullRoutes, 'admin');
    await setTableSplitEnabled('tA', true, 'admin');
    expect((await setTableSplitEnabled('tA', false, 'admin')).ok).toBe(true);
    expect((await getTableSplitConfig('tA')).enabled).toBe(false);
  });
  it('INDEPENDÊNCIA: ligar a tabela A não muda outro produto nem outra versão do mesmo produto', async () => {
    await saveTableSplitRoutes('tA', fullRoutes, 'admin');
    await saveTableSplitRoutes('tB', fullRoutes, 'admin');
    await setTableSplitEnabled('tA', true, 'admin');
    expect((await getTableSplitConfig('tB')).enabled).toBe(false);
    expect((await getTableSplitConfig('tA1')).enabled).toBe(false);
    expect((await getTableSplitConfig('tA1')).routes).toEqual([]);
    await setTableSplitEnabled('tB', true, 'admin');
    await setTableSplitEnabled('tA', false, 'admin');
    expect((await getTableSplitConfig('tB')).enabled).toBe(true);
    // editar as rotas de B não toca nas de A
    const antes = db.routes.filter((r) => r.price_table_id === 'tA').length;
    await saveTableSplitRoutes('tB', fullRoutes.map((r) => (r.partyCode === 'adm' ? { ...r, kind: 'issuer' as const, splitWalletId: null } : r)), 'admin');
    expect(db.routes.filter((r) => r.price_table_id === 'tA')).toHaveLength(antes);
  });
  it('tabela arquivada recusa edição de rotas mas aceita desligar', async () => {
    expect((await saveTableSplitRoutes('tA1', fullRoutes, 'admin')).ok).toBe(false);
    db.config.push({ price_table_id: 'tA1', enabled: true });
    expect((await setTableSplitEnabled('tA1', false, 'admin')).ok).toBe(true);
  });
});

describe('copySplitConfig', () => {
  it('copia as rotas da versão anterior sem ligar', async () => {
    db.tables.push({ id: 'tA3', product_id: 'p1', version: 3, status: 'draft' });
    seedParties('tA3');
    await saveTableSplitRoutes('tA', fullRoutes, 'admin');
    await setTableSplitEnabled('tA', true, 'admin');
    const r = await copySplitConfig('tA', 'tA3', 'admin');
    expect(r).toEqual({ ok: true, copied: 4 });
    expect((await getTableSplitConfig('tA3')).enabled).toBe(false);
    expect((await getTableSplitConfig('tA3')).routes).toHaveLength(4);
  });
  it('recusa copiar entre produtos diferentes', async () => {
    const r = await copySplitConfig('tA', 'tB', 'admin');
    expect(r.ok).toBe(false);
  });
});

describe('listProductsWithTables', () => {
  it('agrupa por produto com enabled e ready de cada versão', async () => {
    db.plans.push({ price_table_id: 'tA', plan_code: 'P1', display_name: 'Plano 1' });
    await saveTableSplitRoutes('tA', fullRoutes, 'admin');
    await setTableSplitEnabled('tA', true, 'admin');
    const list = await listProductsWithTables();
    const p1 = list.find((p) => p.productId === 'p1')!;
    expect(p1.productName).toBe('RC Advogados');
    expect(p1.tables.find((t) => t.priceTableId === 'tA')).toMatchObject({ enabled: true, ready: true, version: 2 });
    expect(p1.tables.find((t) => t.priceTableId === 'tA1')).toMatchObject({ enabled: false, ready: false });
    expect(p1.tables.find((t) => t.priceTableId === 'tA')!.plans).toEqual([{ planCode: 'P1', displayName: 'Plano 1' }]);
    expect(list.find((p) => p.productId === 'p2')!.tables[0].enabled).toBe(false);
  });
});
