import { describe, it, expect, beforeEach, vi } from 'vitest';

type Row = Record<string, any>;
const db = vi.hoisted(() => ({
  wallets: [] as Row[],
  partners: [] as Row[],
  corretoras: [] as Row[],
  sqlCalls: 0,
}));
const { mockSql } = vi.hoisted(() => {
  const fn: any = vi.fn(async (strings: TemplateStringsArray, ...v: any[]) => {
    db.sqlCalls++;
    const q = strings.join('?').replace(/\s+/g, ' ').trim().toLowerCase();
    if (q.includes('from split_wallets')) return db.wallets;
    if (q.includes('from partners')) return db.partners.filter((p) => p.id === v[0]);
    if (q.includes('from corretoras')) return db.corretoras.filter((c) => c.id === v[0]);
    throw new Error('consulta não prevista no teste: ' + q);
  });
  return { mockSql: fn };
});

const settings = vi.hoisted(() => ({} as Record<string, string>));
const asaasCfg = vi.hoisted(() => ({ isSandbox: false }));
const tableCfg = vi.hoisted(() => ({ value: { enabled: true, routes: [] as any[] } }));
const priceFn = vi.hoisted(() => vi.fn());
const loadTable = vi.hoisted(() => vi.fn());

vi.mock('@/lib/pg', () => ({ sql: mockSql }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock('@/lib/system-settings', () => ({
  getSystemSetting: vi.fn(async (k: string, f?: string) => settings[k] ?? f ?? ''),
  updateSystemSettings: vi.fn(),
  getAsaasConfig: vi.fn(async () => ({ isSandbox: asaasCfg.isSandbox })),
}));
vi.mock('@/lib/split/routes', () => ({ getTableSplitConfig: vi.fn(async () => tableCfg.value) }));
vi.mock('@/lib/price-table-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/price-table-runtime')>();
  return { ...actual, loadPriceTableById: (...a: any[]) => loadTable(...a), priceFromTable: (...a: any[]) => priceFn(...a) };
});

import { buildSplitForCharge, previewSplit } from '@/lib/split/builder';

const DIST = { kev: 496.68, broker: 368.76, estipulante: 156.48, adm: 178.08 };
const ROUTES = [
  { partyCode: 'kev', kind: 'wallet', splitWalletId: 'sw-kev' },
  { partyCode: 'broker', kind: 'sale_corretora', splitWalletId: null },
  { partyCode: 'estipulante', kind: 'issuer', splitWalletId: null },
  { partyCode: 'adm', kind: 'wallet', splitWalletId: 'sw-adm' },
];
const CLIENT_DATA = { priceTableId: 'tA', priceTableVersion: 2, precoDescontoPercentual: 0, semJuros: false };
const input = (over: Record<string, any> = {}) => ({
  cotacao: { id: 'q1', product_id: 'p1', corretora_id: 'c1', partner_id: 'pa1' },
  clientData: CLIENT_DATA,
  planCode: '300k',
  installments: 1,
  chargeAmount: 1200,
  billingType: 'BOLETO',
  ...over,
});

beforeEach(() => {
  for (const k of Object.keys(settings)) delete settings[k];
  settings.split_enabled = 'true';
  asaasCfg.isSandbox = false;
  db.sqlCalls = 0;
  db.wallets = [
    { id: 'sw-kev', wallet_id: 'W-KEV', active: true, label: 'KEV (subconta)' },
    { id: 'sw-adm', wallet_id: 'W-ADM', active: true, label: 'Net4Life Adm' },
  ];
  db.partners = [{ id: 'pa1', corretora_id: 'c1', asaas_wallet_id: null }];
  db.corretoras = [{ id: 'c1', asaas_wallet_id: 'W-COR' }];
  tableCfg.value = { enabled: true, routes: ROUTES };
  loadTable.mockReset().mockResolvedValue({ id: 'tA', parties: [] });
  priceFn.mockReset().mockReturnValue({ installmentValue: 1200, total: 1200, distributionPerInstallment: DIST });
});

describe('buildSplitForCharge', () => {
  it('chave geral desligada ⇒ desligado, sem consultar o banco', async () => {
    settings.split_enabled = 'false';
    expect(await buildSplitForCharge(input())).toEqual({ apply: false, reason: 'desligado' });
    expect(db.sqlCalls).toBe(0);
  });
  it('carteiras de produção com Asaas em sandbox ⇒ ambiente_diferente', async () => {
    settings.split_wallets_environment = 'production';
    asaasCfg.isSandbox = true;
    expect(await buildSplitForCharge(input())).toEqual({ apply: false, reason: 'ambiente_diferente' });
  });
  it('valor manual ⇒ valor_manual', async () => {
    expect(await buildSplitForCharge(input({ manualValue: true }))).toEqual({ apply: false, reason: 'valor_manual' });
  });
  it('cotação sem snapshot ⇒ sem_snapshot', async () => {
    expect(await buildSplitForCharge(input({ clientData: {} }))).toEqual({ apply: false, reason: 'sem_snapshot' });
  });
  it('tabela do snapshot sem split ligado ⇒ tabela_sem_split (outra versão ligada não vale)', async () => {
    tableCfg.value = { enabled: false, routes: ROUTES };
    expect(await buildSplitForCharge(input())).toEqual({ apply: false, reason: 'tabela_sem_split' });
  });
  it('caminho feliz ⇒ 3 entradas e o resto na conta emissora', async () => {
    expect(await buildSplitForCharge(input())).toEqual({
      apply: true,
      split: [
        { walletId: 'W-KEV', fixedValue: 496.68 },
        { walletId: 'W-COR', fixedValue: 368.76 },
        { walletId: 'W-ADM', fixedValue: 178.08 },
      ],
      remainder: 156.48,
    });
  });
  it('corretora da venda vem da corretora do parceiro quando a cotação não tem corretora_id', async () => {
    const r = await buildSplitForCharge(input({ cotacao: { id: 'q1', product_id: 'p1', corretora_id: null, partner_id: 'pa1' } }));
    expect(r.apply).toBe(true);
  });
  it('corretora sem carteira ⇒ sem_carteira (sem split parcial)', async () => {
    db.corretoras = [{ id: 'c1', asaas_wallet_id: null }];
    expect(await buildSplitForCharge(input())).toEqual({ apply: false, reason: 'sem_carteira' });
  });
  it('sale_partner usa a carteira do parceiro da venda', async () => {
    tableCfg.value = { enabled: true, routes: ROUTES.map((r) => (r.partyCode === 'broker' ? { ...r, kind: 'sale_partner' } : r)) };
    db.partners = [{ id: 'pa1', corretora_id: 'c1', asaas_wallet_id: 'W-PARC' }];
    const r = await buildSplitForCharge(input());
    expect(r.apply && r.split.map((s) => s.walletId)).toContain('W-PARC');
  });
  it('priceFromTable lançando ⇒ tabela_indisponivel', async () => {
    priceFn.mockImplementation(() => { throw new Error('boom'); });
    expect(await buildSplitForCharge(input())).toEqual({ apply: false, reason: 'tabela_indisponivel' });
  });
  it('tabela não encontrada ⇒ tabela_indisponivel', async () => {
    loadTable.mockResolvedValue(null);
    expect(await buildSplitForCharge(input())).toEqual({ apply: false, reason: 'tabela_indisponivel' });
  });
  it('nunca lança: erro de banco ⇒ erro_interno', async () => {
    mockSql.mockRejectedValueOnce(new Error('db caiu'));
    expect(await buildSplitForCharge(input())).toEqual({ apply: false, reason: 'erro_interno' });
  });
});

describe('previewSplit', () => {
  it('devolve uma linha por beneficiário, com a corretora da venda rotulada, somando o preço', async () => {
    loadTable.mockResolvedValue({
      id: 'tA',
      parties: [
        { party_code: 'kev', label: 'KEV' }, { party_code: 'broker', label: 'Corretora' },
        { party_code: 'estipulante', label: 'Estipulante' }, { party_code: 'adm', label: 'ADM' },
      ],
    });
    const r = await previewSplit({ priceTableId: 'tA', planCode: '300k', discountPct: 0, installments: 1, semJuros: false, billingType: 'BOLETO' });
    expect(r.decision.apply).toBe(true);
    expect(r.lines.map((l) => l.partyCode)).toEqual(['kev', 'broker', 'estipulante', 'adm']);
    expect(r.lines.find((l) => l.partyCode === 'broker')!.destination).toContain('Corretora da venda');
    expect(r.lines.reduce((s, l) => s + l.amount, 0)).toBeCloseTo(1200, 2);
  });
});
