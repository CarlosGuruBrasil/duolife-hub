import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const auth = vi.hoisted(() => ({ admin: { userId: 'u1', name: 'Admin', email: 'a@x', role: 'admin' } as any, platform: true }));
const queries = vi.hoisted(() => [] as { q: string; v: any[] }[]);
const rowsFor = vi.hoisted(() => ({ fn: (_q: string, _v: any[]): any[] => [] }));
const { mockSql } = vi.hoisted(() => {
  const fn: any = vi.fn(async (strings: TemplateStringsArray, ...v: any[]) => {
    const q = strings.join('?').replace(/\s+/g, ' ').trim();
    queries.push({ q, v });
    return rowsFor.fn(q, v);
  });
  return { mockSql: fn };
});
const lib = vi.hoisted(() => ({
  listSplitWallets: vi.fn(), createSplitWallet: vi.fn(), updateSplitWallet: vi.fn(),
  validateAndMarkWallet: vi.fn(),
  listProductsWithTables: vi.fn(), getTableSplitConfig: vi.fn(), checkSplitReadiness: vi.fn(),
  saveTableSplitRoutes: vi.fn(), setTableSplitEnabled: vi.fn(), copySplitConfig: vi.fn(),
  previewSplit: vi.fn(), updateSystemSettings: vi.fn(),
}));
const settings = vi.hoisted(() => ({} as Record<string, string>));

vi.mock('@/lib/auth', () => ({
  verifyAdminAuth: async () => auth.admin,
  unauthorized: () => Response.json({ error: 'Não autorizado' }, { status: 401 }),
  isPlatformAdmin: () => auth.platform,
}));
vi.mock('@/lib/pg', () => ({ sql: mockSql }));
vi.mock('@/lib/schema', () => ({ ensureSchema: async () => {} }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock('@/lib/system-settings', () => ({
  getSystemSetting: async (k: string, f?: string) => settings[k] ?? f ?? '',
  updateSystemSettings: (...a: any[]) => lib.updateSystemSettings(...a),
  getAsaasConfig: async () => ({ isSandbox: false }),
}));
vi.mock('@/lib/split/wallets', () => ({
  listSplitWallets: (...a: any[]) => lib.listSplitWallets(...a),
  createSplitWallet: (...a: any[]) => lib.createSplitWallet(...a),
  updateSplitWallet: (...a: any[]) => lib.updateSplitWallet(...a),
  validateAndMarkWallet: (...a: any[]) => lib.validateAndMarkWallet(...a),
}));
vi.mock('@/lib/split/routes', () => ({
  listProductsWithTables: (...a: any[]) => lib.listProductsWithTables(...a),
  getTableSplitConfig: (...a: any[]) => lib.getTableSplitConfig(...a),
  checkSplitReadiness: (...a: any[]) => lib.checkSplitReadiness(...a),
  saveTableSplitRoutes: (...a: any[]) => lib.saveTableSplitRoutes(...a),
  setTableSplitEnabled: (...a: any[]) => lib.setTableSplitEnabled(...a),
  copySplitConfig: (...a: any[]) => lib.copySplitConfig(...a),
}));
vi.mock('@/lib/split/builder', () => ({ previewSplit: (...a: any[]) => lib.previewSplit(...a) }));

import * as walletsRoute from '../../app/api/admin/split/wallets/route';
import * as walletRoute from '../../app/api/admin/split/wallets/[id]/route';
import * as produtosRoute from '../../app/api/admin/split/produtos/route';
import * as tabelaRoute from '../../app/api/admin/split/tabelas/[id]/route';
import * as configRoute from '../../app/api/admin/split/config/route';
import * as simularRoute from '../../app/api/admin/split/simular/route';
import * as revisaoRoute from '../../app/api/admin/split/revisao/route';
import * as semCarteiraRoute from '../../app/api/admin/split/sem-carteira/route';

const req = (method: string, body?: unknown) =>
  new NextRequest('http://localhost/api/admin/split/x', {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const ctx = (id = 't1') => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  auth.admin = { userId: 'u1', name: 'Admin', email: 'a@x', role: 'admin' };
  auth.platform = true;
  queries.length = 0;
  rowsFor.fn = () => [];
  for (const k of Object.keys(settings)) delete settings[k];
  Object.values(lib).forEach((m) => m.mockReset());
});

describe('autorização', () => {
  it('sem admin: 401 em todas as rotas', async () => {
    auth.admin = null;
    const calls = [
      () => walletsRoute.GET(req('GET')),
      () => walletsRoute.POST(req('POST', {})),
      () => walletRoute.PATCH(req('PATCH', {}), ctx()),
      () => produtosRoute.GET(req('GET')),
      () => tabelaRoute.GET(req('GET'), ctx()),
      () => tabelaRoute.PUT(req('PUT', {}), ctx()),
      () => tabelaRoute.POST(req('POST', {}), ctx()),
      () => configRoute.GET(req('GET')),
      () => configRoute.PUT(req('PUT', {})),
      () => simularRoute.POST(req('POST', {})),
      () => revisaoRoute.GET(req('GET')),
      () => revisaoRoute.POST(req('POST', {})),
      () => semCarteiraRoute.GET(req('GET')),
    ];
    for (const call of calls) expect((await call()).status).toBe(401);
  });

  it('alterações exigem administrador da plataforma (403)', async () => {
    auth.platform = false;
    expect((await walletsRoute.POST(req('POST', { label: 'x', walletId: 'y' }))).status).toBe(403);
    expect((await tabelaRoute.POST(req('POST', { enabled: true }), ctx())).status).toBe(403);
    expect((await configRoute.PUT(req('PUT', { split_enabled: 'true' }))).status).toBe(403);
  });
});

describe('carteiras', () => {
  it('carteira inválida ou repetida ⇒ 400 com a mensagem', async () => {
    lib.createSplitWallet.mockResolvedValue({ ok: false, error: 'Esta carteira já é usada por corretora: Beta.' });
    const res = await walletsRoute.POST(req('POST', { label: 'KEV', walletId: 'abc' }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('já é usada');
  });
  it('subconta da Duolife volta com o selo subconta_verificada', async () => {
    lib.createSplitWallet.mockResolvedValue({ ok: true, id: 'sw-1', status: 'subconta_verificada', note: 'Subconta da Duolife encontrada: KEV.' });
    const res = await walletsRoute.POST(req('POST', { label: 'KEV', walletId: 'w' }));
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ id: 'sw-1', status: 'subconta_verificada' });
  });
  it('desativar carteira usada por rota ⇒ 400', async () => {
    lib.updateSplitWallet.mockResolvedValue({ ok: false, error: 'Esta carteira ainda é usada' });
    expect((await walletRoute.PATCH(req('PATCH', { active: false }), ctx('sw-1'))).status).toBe(400);
  });
});

describe('tabelas de preços', () => {
  it('ligar tabela com pendência ⇒ 400 com a lista de pendências', async () => {
    lib.setTableSplitEnabled.mockResolvedValue({ ok: false, error: 'Não é possível ligar: Beneficiário "KEV" sem destino configurado.' });
    lib.checkSplitReadiness.mockResolvedValue({ ready: false, issues: ['Beneficiário "KEV" sem destino configurado.'], parties: [] });
    const res = await tabelaRoute.POST(req('POST', { enabled: true }), ctx('tA'));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.issues).toEqual(['Beneficiário "KEV" sem destino configurado.']);
    expect(lib.setTableSplitEnabled).toHaveBeenCalledWith('tA', true, expect.any(String));
  });
  it('ligar a tabela A chama só a tabela A', async () => {
    lib.setTableSplitEnabled.mockResolvedValue({ ok: true });
    await tabelaRoute.POST(req('POST', { enabled: true }), ctx('tA'));
    expect(lib.setTableSplitEnabled.mock.calls).toEqual([['tA', true, 'a@x']]);
  });
  it('copiar de outra versão', async () => {
    lib.copySplitConfig.mockResolvedValue({ ok: true, copied: 4 });
    const res = await tabelaRoute.POST(req('POST', { copyFrom: 'tOld' }), ctx('tNew'));
    expect(lib.copySplitConfig).toHaveBeenCalledWith('tOld', 'tNew', 'a@x');
    expect((await res.json()).copied).toBe(4);
  });
  it('corpo sem enabled nem copyFrom ⇒ 400', async () => {
    expect((await tabelaRoute.POST(req('POST', {}), ctx())).status).toBe(400);
  });
  it('PUT grava as rotas; erro ⇒ 400', async () => {
    lib.saveTableSplitRoutes.mockResolvedValue({ ok: false, error: 'Tabela arquivada' });
    expect((await tabelaRoute.PUT(req('PUT', { routes: [] }), ctx())).status).toBe(400);
    lib.saveTableSplitRoutes.mockResolvedValue({ ok: true });
    expect((await tabelaRoute.PUT(req('PUT', { routes: [{ partyCode: 'kev', kind: 'issuer', splitWalletId: null }] }), ctx())).status).toBe(200);
  });
  it('GET devolve config e prontidão', async () => {
    lib.getTableSplitConfig.mockResolvedValue({ enabled: false, routes: [] });
    lib.checkSplitReadiness.mockResolvedValue({ ready: false, issues: ['x'], parties: [] });
    const body = await (await tabelaRoute.GET(req('GET'), ctx())).json();
    expect(body).toMatchObject({ enabled: false, ready: false, issues: ['x'] });
  });
});

describe('configuração geral', () => {
  it('flags só aceitam true/false e a taxa só JSON válido', async () => {
    expect((await configRoute.PUT(req('PUT', { split_enabled: 'talvez' }))).status).toBe(400);
    expect((await configRoute.PUT(req('PUT', { split_fee_config: '{nao e json' }))).status).toBe(400);
    expect(lib.updateSystemSettings).not.toHaveBeenCalled();
  });
  it('grava flags válidos', async () => {
    const res = await configRoute.PUT(req('PUT', { split_enabled: 'true', split_obrigatorio: 'false' }));
    expect(res.status).toBe(200);
    expect(lib.updateSystemSettings).toHaveBeenCalledWith({ split_enabled: 'true', split_obrigatorio: 'false' }, 'a@x');
  });
  it('GET devolve os valores atuais com defaults desligados', async () => {
    settings.split_enabled = 'true';
    const body = await (await configRoute.GET(req('GET'))).json();
    expect(body).toMatchObject({ split_enabled: 'true', split_obrigatorio: 'false' });
  });
});

describe('simulador, revisão e sem-carteira', () => {
  it('simular devolve decisão e linhas', async () => {
    lib.previewSplit.mockResolvedValue({ decision: { apply: true, split: [], remainder: 1 }, lines: [{ partyCode: 'kev', label: 'KEV', destination: 'KEV', amount: 10 }] });
    const res = await simularRoute.POST(req('POST', { priceTableId: 't', planCode: '300k', discountPct: 0, installments: 1, semJuros: false, billingType: 'BOLETO' }));
    expect((await res.json()).lines).toHaveLength(1);
  });
  it('simular com erro do cálculo ⇒ 400', async () => {
    lib.previewSplit.mockRejectedValue(new Error('plano não encontrado'));
    expect((await simularRoute.POST(req('POST', { priceTableId: 't', planCode: 'x', discountPct: 0, installments: 1, semJuros: false, billingType: 'BOLETO' }))).status).toBe(400);
  });
  it('simular sem priceTableId ⇒ 400', async () => {
    expect((await simularRoute.POST(req('POST', {}))).status).toBe(400);
  });
  it('revisão lista só pendências não resolvidas', async () => {
    rowsFor.fn = () => [{ id: 7, cotacao_id: 'q1', status: 'pendente_revisao' }];
    const body = await (await revisaoRoute.GET(req('GET'))).json();
    expect(body.items).toHaveLength(1);
    expect(queries[0].q).toContain("status = 'pendente_revisao'");
    expect(queries[0].q).toContain('resolved_at IS NULL');
  });
  it('marcar como resolvido exige id e nota e grava quem resolveu', async () => {
    expect((await revisaoRoute.POST(req('POST', { id: 7 }))).status).toBe(400);
    rowsFor.fn = () => [{ id: 7 }];
    const res = await revisaoRoute.POST(req('POST', { id: 7, note: 'repassado manualmente em 10/01' }));
    expect(res.status).toBe(200);
    const upd = queries.find((x) => x.q.startsWith('UPDATE asaas_split_log'))!;
    expect(upd.v).toContain('a@x');
    expect(upd.v).toContain('repassado manualmente em 10/01');
  });
  it('sem-carteira devolve listas vazias quando nenhuma tabela ligada exige carteira da venda', async () => {
    rowsFor.fn = (q) => (q.includes('EXISTS') ? [{ corretora: false, partner: false }] : []);
    const body = await (await semCarteiraRoute.GET(req('GET'))).json();
    expect(body).toEqual({ corretoras: [], parceiros: [] });
  });
});
