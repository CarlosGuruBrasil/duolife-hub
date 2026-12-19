import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import type { LoadedPriceTable } from '@/lib/price-table-runtime';

// Task 4: chamadores de calcularPrecoServidor gravam o snapshot do preço e usam a origem da venda.
// Helpers puros (snapshotFields, stripSnapshotKeys, precoErrorResponse, precoEmissaoParams) e o POST /api/cotacoes
// com o cálculo real (tabela e chave mockadas) ou com o resultado legado mockado.

const { mockSql, captured, settings, real } = vi.hoisted(() => {
  const captured: { insertValues: unknown[] | null } = { insertValues: null };
  const fn: any = vi.fn();
  fn.unsafe = vi.fn().mockResolvedValue([]);
  fn.begin = vi.fn(async (cb: (tx: any) => Promise<any>) => cb(fn));
  const settings: Record<string, string> = {};
  const real: { calcular: ((...a: any[]) => any) | null } = { calcular: null };
  return { mockSql: fn, captured, settings, real };
});

vi.mock('@/lib/pg', () => ({ sql: mockSql }));

vi.mock('@/lib/schema', () => ({
  ensureSchema: vi.fn().mockResolvedValue(undefined),
  seedInitialData: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('@/lib/system-settings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/system-settings')>();
  return {
    ...actual,
    getSystemSetting: vi.fn(async (key: string, fallback?: string) => settings[key] ?? fallback ?? ''),
  };
});

vi.mock('@/lib/price-table-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/price-table-runtime')>();
  return {
    ...actual,
    loadPublishedPriceTable: vi.fn(),
    loadPriceTableById: vi.fn(),
    getActivePromotion: vi.fn(),
  };
});

vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>();
  return {
    ...actual,
    verifyAuth: vi.fn(),
    unauthorized: vi.fn(() => new Response(JSON.stringify({ error: 'Não autorizado' }), { status: 401 })),
  };
});

// Mantém os helpers reais; só calcularPrecoServidor vira espião (por padrão delega ao cálculo real).
vi.mock('@/lib/pricing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/pricing')>();
  real.calcular = actual.calcularPrecoServidor;
  return { ...actual, calcularPrecoServidor: vi.fn(actual.calcularPrecoServidor) };
});

vi.mock('@/lib/insurance-ops', () => ({
  handleClientRegistrationIntegrity: vi.fn().mockResolvedValue({
    client: { id: 'client-1' },
    isNew: true,
    hasDuplicateConflict: false,
  }),
  upsertInsuranceClient: vi.fn().mockResolvedValue({ id: 'client-1' }),
}));

vi.mock('@/lib/cadastral-alerts', () => ({ notificarVendedorConflitoCadastral: vi.fn() }));

vi.mock('@/lib/access', () => ({ getAccessibleQuoteById: vi.fn() }));
vi.mock('@/lib/gotenberg-contract-generator', () => ({ gerarContratoPdfGotenberg: vi.fn() }));
vi.mock('@/lib/zapsign-direct-docs', () => ({ criarDocumentoZapSignDireto: vi.fn(), cancelarDocumentoZapSign: vi.fn() }));
vi.mock('@/lib/triggers/dispatcher', () => ({ dispatchDomainEvent: vi.fn() }));
vi.mock('@/lib/corretora-resolver', () => ({
  getCorretoraParaContrato: vi.fn().mockResolvedValue({ id: 'corr-x', nomeFantasia: 'Corretora X' }),
  isNet4LifeCorretora: vi.fn().mockReturnValue(false),
}));

import { verifyAuth } from '@/lib/auth';
import {
  calcularPrecoServidor,
  snapshotFields,
  stripSnapshotKeys,
  precoErrorResponse,
  precoEmissaoParams,
  isWixQuote,
  PrecoTabelaIndisponivelError,
  SNAPSHOT_CLIENT_DATA_KEYS,
  type PrecoCalculado,
} from '@/lib/pricing';
import { PrecoRegraError } from '@/lib/price-discount-rules';
import * as runtime from '@/lib/price-table-runtime';
import { getAccessibleQuoteById } from '@/lib/access';
import { gerarContratoPdfGotenberg } from '@/lib/gotenberg-contract-generator';
import { createContract } from '@/lib/mcp/services/sales-service';
import { McpException } from '@/lib/mcp/security';
import { POST } from '../../app/api/cotacoes/route';
import { PATCH, GET } from '../../app/api/cotacoes/[id]/route';
import { POST as GERAR_CONTRATO } from '../../app/api/portal/cotacoes/[id]/gerar-contrato/route';

const calcular = vi.mocked(calcularPrecoServidor);

function tabela(id = 'pt-v3', version = 3): LoadedPriceTable {
  return {
    id,
    version,
    productId: 'prod-rc-001',
    iofRate: 0.0738,
    interestMonth: 0.02,
    interestFromInstallments: 5,
    maxInstallments: 6,
    allowedInstallments: [1, 2, 3, 4, 6],
    plans: [
      { planCode: '100k', displayName: 'Plano 100 Mil', coverage: 100000, listPrice: 680, maxInstallments: 1, franchise: 1000 },
      { planCode: '300k', displayName: 'Plano 300 Mil', coverage: 300000, listPrice: 1200, maxInstallments: null, franchise: 3000 },
    ],
    tiers: [0, 10, 20, 30, 40].map((discountPct) => ({ discountPct, rates: [] })),
    parties: [{ code: 'seguradora', method: 'residual' }],
  };
}

const LEGADO: PrecoCalculado = {
  valorOriginal: 1000,
  descontoPercentual: 0,
  valorDesconto: 0,
  valorTotal: 1000,
  valorParcela: 1000,
  qtdParcelas: 1,
  fonte: 'legado',
};

const DA_TABELA: PrecoCalculado = {
  valorOriginal: 1200,
  descontoPercentual: 20,
  valorDesconto: 240,
  valorTotal: 960,
  valorParcela: 960,
  qtdParcelas: 1,
  fonte: 'tabela',
  priceTableId: 'pt-v3',
  priceTableVersion: 3,
  descontoOrigem: 'cupom',
  cupomCodigo: 'PROMO20',
  semJuros: false,
};

describe('snapshotFields', () => {
  it('resultado da tabela: devolve exatamente os campos do snapshot e a origem', () => {
    expect(snapshotFields(DA_TABELA, 'duolife')).toEqual({
      priceTableId: 'pt-v3',
      priceTableVersion: 3,
      descontoOrigem: 'cupom',
      cupomCodigo: 'PROMO20',
      semJuros: false,
      semJurosParcelas: [],
      precoDescontoPercentual: 20,
      origemVenda: 'duolife',
    });
  });

  it('resultado legado: só anula priceTableId e grava a origem', () => {
    expect(snapshotFields(LEGADO, 'wix')).toEqual({ priceTableId: null, origemVenda: 'wix' });
    expect(snapshotFields({ ...LEGADO, fonte: undefined }, 'duolife')).toEqual({ priceTableId: null, origemVenda: 'duolife' });
  });

  it('as chaves gravadas são exatamente SNAPSHOT_CLIENT_DATA_KEYS', () => {
    expect(Object.keys(snapshotFields(DA_TABELA, 'duolife')).sort()).toEqual([...SNAPSHOT_CLIENT_DATA_KEYS].sort());
  });
});

describe('stripSnapshotKeys', () => {
  it('remove exatamente as 8 chaves do snapshot e mantém o resto, sem alterar a entrada', () => {
    const entrada: Record<string, unknown> = {
      priceTableId: 'forjado',
      priceTableVersion: 99,
      descontoOrigem: 'vendedor',
      cupomCodigo: 'X',
      semJuros: true,
      semJurosParcelas: [1, 2, 3, 4, 6],
      precoDescontoPercentual: 40,
      origemVenda: 'duolife',
      tipoDePlano: '300k',
      parcela: 6,
      descontoPercentual: 10,
      descontoManualPercent: 10,
    };
    const saida = stripSnapshotKeys(entrada);
    expect(saida).toEqual({ tipoDePlano: '300k', parcela: 6, descontoPercentual: 10, descontoManualPercent: 10 });
    expect(entrada.priceTableId).toBe('forjado');
  });
});

describe('precoErrorResponse', () => {
  it('PrecoRegraError → 422 com mensagem e código', async () => {
    const res = precoErrorResponse(new PrecoRegraError('desconto_fora_das_faixas', 'Desconto de 15% não está disponível. Use 10%, 20%, 30% ou 40%.'));
    expect(res).not.toBeNull();
    expect(res!.status).toBe(422);
    expect(await res!.json()).toEqual({
      error: 'Desconto de 15% não está disponível. Use 10%, 20%, 30% ou 40%.',
      code: 'desconto_fora_das_faixas',
    });
  });

  it('PrecoTabelaIndisponivelError → 503 com a mensagem', async () => {
    const res = precoErrorResponse(new PrecoTabelaIndisponivelError());
    expect(res!.status).toBe(503);
    expect(await res!.json()).toEqual({ error: 'A tabela de preços desta cotação está indisponível. Tente novamente.' });
  });

  it('outros erros → null', () => {
    expect(precoErrorResponse(new Error('boom'))).toBeNull();
    expect(precoErrorResponse('x')).toBeNull();
    expect(precoErrorResponse(undefined)).toBeNull();
  });
});

describe('precoEmissaoParams', () => {
  it('cotação com snapshot: reprecifica pela versão gravada (origem duolife)', () => {
    const p = precoEmissaoParams({ priceTableId: 'pt-v3', priceTableVersion: 3, precoDescontoPercentual: 20, descontoOrigem: 'cupom', cupomCodigo: 'PROMO20', semJuros: false });
    expect(p.origem).toBe('duolife');
    expect(p.snapshot).toEqual({
      priceTableId: 'pt-v3', priceTableVersion: 3, descontoPercentual: 20, descontoOrigem: 'cupom', cupomCodigo: 'PROMO20', semJuros: false,
    });
  });

  it('sem snapshot (antiga, legado ou Wix): cálculo antigo qualquer que seja a chave', () => {
    expect(precoEmissaoParams({ tipo: '300k' })).toEqual({ snapshot: null, origem: 'wix' });
    expect(precoEmissaoParams({ priceTableId: null, origemVenda: 'duolife' })).toEqual({ snapshot: null, origem: 'wix' });
    expect(precoEmissaoParams({ priceTableId: null, origemVenda: 'wix' })).toEqual({ snapshot: null, origem: 'wix' });
  });
});

// ---------- POST /api/cotacoes ----------

function routeQueries(link?: Record<string, unknown>) {
  mockSql.mockImplementation((strings: unknown, ...values: unknown[]) => {
    if (!Array.isArray(strings)) return [];
    const q = (strings as string[]).join('?');
    if (q.includes('INSERT INTO cotacoes')) {
      captured.insertValues = values;
      return Promise.resolve([{ id: 'quote-1', status: 'rascunho', created_at: new Date().toISOString() }]);
    }
    if (q.includes('FROM public_sale_links')) return Promise.resolve(link ? [link] : []);
    if (q.includes('UPDATE public_sale_links')) return Promise.resolve([{ id: 'link-1' }]);
    if (q.includes('FROM products')) {
      return Promise.resolve([
        { id: 'prod-rc-001', flow_key: 'rc_advogados_v1', code: 'RC-001', category: 'responsabilidade_civil', pricing_strategy: 'tabela_fixa' },
      ]);
    }
    if (q.includes('FROM partner_users')) return Promise.resolve([{ id: 'pu-1' }]);
    if (q.includes('SELECT corretora_id FROM partners')) return Promise.resolve([{ corretora_id: 'corr-01' }]);
    if (q.includes('FROM partners')) return Promise.resolve([{ id: 'partner-1' }]);
    return Promise.resolve([]);
  });
}

function buildRequest(clientData: Record<string, unknown>, headers: Record<string, string> = {}) {
  return new NextRequest('http://localhost:3000/api/cotacoes', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      productId: 'prod-rc-001',
      clientName: 'Dra. Teste',
      clientCpfCnpj: '12345678901',
      adminSelectedPartnerId: 'partner-1',
      clientData,
    }),
  });
}

function storedClientData(): Record<string, any> {
  expect(captured.insertValues).not.toBeNull();
  return JSON.parse(String(captured.insertValues![9]));
}

const ADMIN = { userId: 'admin-01', role: 'duolife_admin', permissions: {} };

describe('POST /api/cotacoes — snapshot do preço', () => {
  beforeEach(() => {
    mockSql.mockReset();
    vi.clearAllMocks();
    captured.insertValues = null;
    for (const k of Object.keys(settings)) delete settings[k];
    calcular.mockImplementation(real.calcular as any);
    vi.mocked(runtime.loadPublishedPriceTable).mockResolvedValue(tabela());
    vi.mocked(runtime.loadPriceTableById).mockResolvedValue(null);
    vi.mocked(runtime.getActivePromotion).mockResolvedValue(null);
    vi.mocked(verifyAuth).mockResolvedValue(ADMIN as any);
    routeQueries();
  });

  it('snapshot forjado no clientData não sobrevive; resultado legado grava priceTableId null', async () => {
    calcular.mockResolvedValue(LEGADO);
    const res = await POST(buildRequest({
      tipoDePlano: '300k',
      parcela: 1,
      priceTableId: 'pt-forjada',
      priceTableVersion: 7,
      semJuros: true,
      descontoOrigem: 'cupom',
      precoDescontoPercentual: 40,
      origemVenda: 'wix',
    }));
    expect(res.status).toBe(201);
    const cd = storedClientData();
    expect(cd.priceTableId).toBeNull();
    expect(cd.origemVenda).toBe('duolife');
    for (const k of ['priceTableVersion', 'semJuros', 'descontoOrigem', 'precoDescontoPercentual']) {
      expect(cd).not.toHaveProperty(k);
    }
    expect(cd.valor).toBe(1000);
  });

  it('resultado legado: mantém o cupom usado no cálculo (a emissão antiga revalida por ele)', async () => {
    calcular.mockResolvedValue(LEGADO);
    const res = await POST(buildRequest({ tipoDePlano: '300k', parcela: 1, cupomCodigo: 'PROMO10' }));
    expect(res.status).toBe(201);
    expect(storedClientData().cupomCodigo).toBe('PROMO10');
    expect(calcular.mock.calls[0][0]).toMatchObject({ cupomCodigo: 'PROMO10' });
  });

  it('chave ligada e tabela publicada: client_data recebe priceTableId, versão e precoDescontoPercentual', async () => {
    settings.price_table_enabled = 'true';
    const res = await POST(buildRequest({ tipoDePlano: '300k', parcela: 1, descontoManualPercent: 20, semJuros: true }));
    expect(res.status).toBe(201);
    const cd = storedClientData();
    expect(cd).toMatchObject({
      priceTableId: 'pt-v3',
      priceTableVersion: 3,
      precoDescontoPercentual: 20,
      descontoOrigem: 'vendedor',
      cupomCodigo: null,
      semJuros: false,
      origemVenda: 'duolife',
      descontoPercentual: 20,
    });
    expect(calcular.mock.calls[0][0]).not.toHaveProperty('snapshot');
  });

  it('desconto de 15% por usuário autorizado → 422 com mensagem pt-BR e código', async () => {
    settings.price_table_enabled = 'true';
    const res = await POST(buildRequest({ tipoDePlano: '300k', parcela: 1, descontoManualPercent: 15 }));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      error: 'Desconto de 15% não está disponível. Use 10%, 20%, 30% ou 40%.',
      code: 'desconto_fora_das_faixas',
    });
    expect(captured.insertValues).toBeNull();
  });

  it('tabela da cotação indisponível → 503', async () => {
    calcular.mockRejectedValue(new PrecoTabelaIndisponivelError());
    const res = await POST(buildRequest({ tipoDePlano: '300k', parcela: 1 }));
    expect(res.status).toBe(503);
  });

  it('link público: cupom do corpo é ignorado; vale o desconto do link', async () => {
    settings.price_table_enabled = 'true';
    routeQueries({
      id: 'link-1', partner_id: 'partner-1', flow_type: 'external', product_id: 'prod-rc-001', status: 'active',
      expires_at: null, created_by_user_id: 'pu-1', discount_percent: 20, is_exclusive: false,
      target_document: null, target_name: null, max_uses: null, used_count: 0,
    });
    const res = await POST(buildRequest(
      { tipoDePlano: '300k', parcela: 1, cupomCodigo: 'PROMO40', descontoManualPercent: 40 },
      { 'x-public-token': 'tok-1' }
    ));
    expect(res.status).toBe(201);
    expect(calcular.mock.calls[0][0]).toMatchObject({ cupomCodigo: null, descontoManualPercent: 20 });
    const cd = storedClientData();
    expect(cd).toMatchObject({ descontoOrigem: 'vendedor', precoDescontoPercentual: 20, cupomCodigo: null, priceTableId: 'pt-v3' });
  });

  it('link público com resultado legado: cupom do corpo não fica gravado', async () => {
    calcular.mockResolvedValue(LEGADO);
    routeQueries({
      id: 'link-1', partner_id: 'partner-1', flow_type: 'external', product_id: 'prod-rc-001', status: 'active',
      expires_at: null, created_by_user_id: 'pu-1', discount_percent: 0, is_exclusive: false,
      target_document: null, target_name: null, max_uses: null, used_count: 0,
    });
    const res = await POST(buildRequest({ tipoDePlano: '300k', parcela: 1, cupomCodigo: 'PROMO40' }, { 'x-public-token': 'tok-1' }));
    expect(res.status).toBe(201);
    expect(storedClientData()).not.toHaveProperty('cupomCodigo');
  });
});

// ---------- Revisão final M4: continuação de rascunho vindo do Wix ----------

describe('POST /api/cotacoes — continuação de rascunho (M4)', () => {
  const capturedDraft: { clientData: Record<string, any> | null } = { clientData: null };

  function draftQueries(existente: Record<string, unknown>) {
    mockSql.mockImplementation((strings: unknown, ...values: unknown[]) => {
      if (!Array.isArray(strings)) return [];
      const q = (strings as string[]).join('?');
      if (q.includes('UPDATE cotacoes')) {
        const idx = (strings as string[]).findIndex((s) => s.includes('client_data ='));
        capturedDraft.clientData = JSON.parse(String(values[idx]));
        return Promise.resolve([{ id: 'q-draft', status: 'rascunho', created_at: new Date().toISOString() }]);
      }
      if (q.includes('FROM cotacoes')) return Promise.resolve([existente]);
      if (q.includes('FROM products')) {
        return Promise.resolve([
          { id: 'prod-rc-001', flow_key: 'rc_advogados_v1', code: 'RC-001', category: 'responsabilidade_civil', pricing_strategy: 'tabela_fixa' },
        ]);
      }
      if (q.includes('SELECT corretora_id FROM partners')) return Promise.resolve([{ corretora_id: 'corr-01' }]);
      if (q.includes('FROM partners')) return Promise.resolve([{ id: 'partner-1' }]);
      return Promise.resolve([]);
    });
  }

  function draftReq(clientData: Record<string, unknown>) {
    return new NextRequest('http://localhost:3000/api/cotacoes', {
      method: 'POST',
      body: JSON.stringify({
        cotacaoId: 'q-draft', productId: 'prod-rc-001', clientName: 'Dra. Teste', clientCpfCnpj: '12345678901',
        adminSelectedPartnerId: 'partner-1', clientData,
      }),
    });
  }

  beforeEach(() => {
    mockSql.mockReset();
    vi.clearAllMocks();
    capturedDraft.clientData = null;
    for (const k of Object.keys(settings)) delete settings[k];
    settings.price_table_enabled = 'true';
    calcular.mockImplementation(real.calcular as any);
    vi.mocked(runtime.loadPublishedPriceTable).mockResolvedValue(tabela());
    vi.mocked(runtime.getActivePromotion).mockResolvedValue(null);
    vi.mocked(verifyAuth).mockResolvedValue(ADMIN as any);
  });

  it('rascunho vindo do site Wix: segue no cálculo antigo (origem wix) e grava origemVenda wix', async () => {
    draftQueries({ id: 'q-draft', status: 'rascunho', flow_type: 'wix_s2s', client_data: { origem: 'wix_s2s', tipo: '300k' } });
    calcular.mockResolvedValue(LEGADO);
    const res = await POST(draftReq({ tipoDePlano: '300k', parcela: 1 }));
    expect(res.status).toBe(200);
    expect(calcular.mock.calls[0][0]).toMatchObject({ origem: 'wix' });
    expect(capturedDraft.clientData).toMatchObject({ priceTableId: null, origemVenda: 'wix' });
  });

  it('rascunho DuoLife: tabela (origem duolife) e snapshot gravado', async () => {
    draftQueries({ id: 'q-draft', status: 'rascunho', flow_type: 'internal', client_data: { tipo: '300k' } });
    const res = await POST(draftReq({ tipoDePlano: '300k', parcela: 1, descontoManualPercent: 40 }));
    expect(res.status).toBe(200);
    expect(calcular.mock.calls[0][0]).toMatchObject({ origem: 'duolife' });
    expect(capturedDraft.clientData).toMatchObject({ priceTableId: 'pt-v3', origemVenda: 'duolife', valor: 720 });
  });
});

// ---------- Emissão: gerar-contrato ----------

const SNAP_CD = {
  tipoDePlano: '300k', parcela: 6, descontoManualPercent: 0, descontoPercentual: 30,
  priceTableId: 'pt-v2', priceTableVersion: 2, precoDescontoPercentual: 30, descontoOrigem: 'vendedor', cupomCodigo: null, semJuros: true,
  origemVenda: 'duolife',
};

function gerarContratoReq() {
  return new NextRequest('http://localhost:3000/api/portal/cotacoes/q1/gerar-contrato', { method: 'POST', body: '{}' });
}

describe('POST /api/portal/cotacoes/[id]/gerar-contrato — emissão usa o snapshot', () => {
  beforeEach(() => {
    mockSql.mockReset();
    mockSql.mockResolvedValue([]);
    vi.clearAllMocks();
    vi.mocked(verifyAuth).mockResolvedValue({ ...ADMIN, userId: 'admin-gc-' + Math.random() } as any);
  });

  it('cotação com snapshot: passa a versão gravada; tabela indisponível → 503', async () => {
    vi.mocked(getAccessibleQuoteById).mockResolvedValue({ id: 'q1', status: 'rascunho', client_data: SNAP_CD, product_id: 'prod-rc-001' } as any);
    calcular.mockRejectedValue(new PrecoTabelaIndisponivelError());
    const res = await GERAR_CONTRATO(gerarContratoReq(), { params: Promise.resolve({ id: 'q1' }) });
    expect(res.status).toBe(503);
    expect(calcular.mock.calls[0][0]).toMatchObject({
      origem: 'duolife',
      snapshot: { priceTableId: 'pt-v2', priceTableVersion: 2, descontoPercentual: 30, descontoOrigem: 'vendedor', cupomCodigo: null, semJuros: true },
    });
  });

  it('cotação antiga sem snapshot: snapshot null e cálculo antigo (origem wix)', async () => {
    vi.mocked(getAccessibleQuoteById).mockResolvedValue({
      id: 'q2', status: 'rascunho', client_data: { tipoDePlano: '300k', parcela: 1 }, product_id: 'prod-rc-001', premio_final: 0,
    } as any);
    calcular.mockResolvedValue(null);
    const res = await GERAR_CONTRATO(gerarContratoReq(), { params: Promise.resolve({ id: 'q2' }) });
    expect(res.status).toBe(422);
    expect(calcular.mock.calls[0][0]).toMatchObject({ snapshot: null, origem: 'wix' });
  });

  it('regra de preço na emissão → 422 com código', async () => {
    vi.mocked(getAccessibleQuoteById).mockResolvedValue({ id: 'q3', status: 'rascunho', client_data: SNAP_CD, product_id: 'prod-rc-001' } as any);
    calcular.mockRejectedValue(new PrecoRegraError('parcelamento_nao_permitido', 'Parcelamento em 5x não está disponível para este plano.'));
    const res = await GERAR_CONTRATO(gerarContratoReq(), { params: Promise.resolve({ id: 'q3' }) });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'Parcelamento em 5x não está disponível para este plano.', code: 'parcelamento_nao_permitido' });
  });
});

// ---------- Edição: PATCH /api/cotacoes/[id] ----------

const capturedUpdate: { clientData: Record<string, any> | null } = { clientData: null };

function routePatchQueries() {
  mockSql.mockImplementation((strings: unknown, ...values: unknown[]) => {
    if (!Array.isArray(strings)) return [];
    const q = (strings as string[]).join('?');
    if (q.includes('UPDATE cotacoes')) {
      const idx = (strings as string[]).findIndex((s) => s.includes('client_data ='));
      capturedUpdate.clientData = JSON.parse(String(values[idx]));
      return Promise.resolve([]);
    }
    if (q.includes('FROM cotacoes c')) return Promise.resolve([{ id: 'q1' }]);
    return Promise.resolve([]);
  });
}

function patchReq(body: Record<string, unknown>) {
  return new NextRequest('http://localhost:3000/api/cotacoes/q1', { method: 'PATCH', body: JSON.stringify(body) });
}

function cotacaoAtual(extra: Record<string, unknown> = {}, cd: Record<string, unknown> = SNAP_CD) {
  return {
    id: 'q1', status: 'rascunho', product_id: 'prod-rc-001', flow_key: 'rc_advogados_v1', premio_final: 900,
    client_name: 'Dra. Teste', client_cpf_cnpj: '12345678901', client_email: null, client_phone: null,
    importancia_segurada: 300000, notes: null, client_data: cd, ...extra,
  };
}

describe('PATCH /api/cotacoes/[id] — edição reescreve o snapshot', () => {
  beforeEach(() => {
    mockSql.mockReset();
    vi.clearAllMocks();
    capturedUpdate.clientData = null;
    for (const k of Object.keys(settings)) delete settings[k];
    calcular.mockImplementation(real.calcular as any);
    vi.mocked(runtime.loadPublishedPriceTable).mockResolvedValue(tabela('pt-v3', 3));
    vi.mocked(runtime.getActivePromotion).mockResolvedValue(null);
    vi.mocked(verifyAuth).mockResolvedValue(ADMIN as any);
    routePatchQueries();
  });

  it('chave ligada: recalcula sem snapshot, ignora as chaves forjadas e grava a versão nova', async () => {
    settings.price_table_enabled = 'true';
    vi.mocked(getAccessibleQuoteById).mockResolvedValue(cotacaoAtual() as any);
    const res = await PATCH(
      patchReq({ client_data: { descontoManualPercent: 30, priceTableId: 'forjada', semJuros: true, precoDescontoPercentual: 40, origemVenda: 'wix' } }),
      { params: Promise.resolve({ id: 'q1' }) }
    );
    expect(res.status).toBe(200);
    expect(calcular.mock.calls[0][0]).not.toHaveProperty('snapshot');
    expect(calcular.mock.calls[0][0]).toMatchObject({ origem: 'duolife', descontoManualPercent: 30 });
    expect(capturedUpdate.clientData).toMatchObject({
      priceTableId: 'pt-v3', priceTableVersion: 3, precoDescontoPercentual: 30, descontoPercentual: 30,
      descontoOrigem: 'vendedor', cupomCodigo: null, semJuros: false, origemVenda: 'duolife',
    });
  });

  it('desconto de 15% na edição → 422', async () => {
    settings.price_table_enabled = 'true';
    vi.mocked(getAccessibleQuoteById).mockResolvedValue(cotacaoAtual() as any);
    const res = await PATCH(patchReq({ client_data: { descontoManualPercent: 15 } }), { params: Promise.resolve({ id: 'q1' }) });
    expect(res.status).toBe(422);
    expect((await res.json()).code).toBe('desconto_fora_das_faixas');
    expect(capturedUpdate.clientData).toBeNull();
  });

  it('resultado legado ao mudar parcelas: anula o snapshot antigo (priceTableId null)', async () => {
    calcular.mockResolvedValue(LEGADO);
    vi.mocked(getAccessibleQuoteById).mockResolvedValue(cotacaoAtual() as any);
    const res = await PATCH(patchReq({ client_data: { cidade: 'Recife', parcela: 1 } }), { params: Promise.resolve({ id: 'q1' }) });
    expect(res.status).toBe(200);
    expect(capturedUpdate.clientData).toMatchObject({ priceTableId: null, origemVenda: 'duolife', cidade: 'Recife' });
  });

  it('cotação vinda do site Wix (S2S): edição de preço segue no cálculo antigo (origem wix)', async () => {
    settings.price_table_enabled = 'true';
    vi.mocked(getAccessibleQuoteById).mockResolvedValue(
      cotacaoAtual({ flow_type: 'wix_s2s' }, { tipoDePlano: '300k', parcela: 1, origem: 'wix_s2s' }) as any
    );
    calcular.mockResolvedValue(LEGADO);
    const res = await PATCH(patchReq({ client_data: { cidade: 'Recife', parcela: 2 } }), { params: Promise.resolve({ id: 'q1' }) });
    expect(res.status).toBe(200);
    expect(calcular.mock.calls[0][0]).toMatchObject({ origem: 'wix' });
    expect(capturedUpdate.clientData).toMatchObject({ priceTableId: null, origemVenda: 'wix' });
  });

  // R10 (a): só endereço, com snapshot, chave desligada → nada de recálculo; preço e snapshot intactos.
  it('edição só de endereço: não recalcula e preserva preço e snapshot gravados (chave desligada)', async () => {
    const cd = { ...SNAP_CD, valor: 1234.56, valorParcela: 222.22, valorOriginal: 1500 };
    vi.mocked(getAccessibleQuoteById).mockResolvedValue(cotacaoAtual({}, cd) as any);
    const res = await PATCH(
      patchReq({
        client_data: {
          cidade: 'Recife', tipoDePlano: '300k', parcela: 6, descontoManualPercent: 0,
          valor: 1, valorParcela: 1, valorOriginal: 1, descontoPercentual: 0, priceTableId: 'forjada',
        },
      }),
      { params: Promise.resolve({ id: 'q1' }) }
    );
    expect(res.status).toBe(200);
    expect(calcular).not.toHaveBeenCalled();
    expect(capturedUpdate.clientData).toMatchObject({
      cidade: 'Recife', priceTableId: 'pt-v2', priceTableVersion: 2, precoDescontoPercentual: 30, semJuros: true,
      descontoOrigem: 'vendedor', origemVenda: 'duolife',
      valor: 1234.56, valorParcela: 222.22, valorOriginal: 1500, descontoPercentual: 30, parcela: 6,
    });
  });

  // R10 (b): muda parcelas com a chave ligada → recálculo completo e snapshot novo.
  it('edição que muda parcelas: recalcula pela tabela e grava snapshot novo (chave ligada)', async () => {
    settings.price_table_enabled = 'true';
    vi.mocked(getAccessibleQuoteById).mockResolvedValue(cotacaoAtual() as any);
    const res = await PATCH(patchReq({ client_data: { parcela: 1 } }), { params: Promise.resolve({ id: 'q1' }) });
    expect(res.status).toBe(200);
    expect(calcular).toHaveBeenCalledTimes(1);
    expect(calcular.mock.calls[0][0]).not.toHaveProperty('snapshot');
    expect(capturedUpdate.clientData).toMatchObject({
      priceTableId: 'pt-v3', priceTableVersion: 3, parcela: 1, semJuros: false, origemVenda: 'duolife',
    });
  });

  // R10 (c) + Important 1: cotação do espelho wix-sales-sync (flow_type 'wix', origem 'wix_sync') fica no legado.
  it('cotação do espelho Wix (wix_sync): edição de preço com a chave ligada segue no cálculo antigo', async () => {
    settings.price_table_enabled = 'true';
    vi.mocked(getAccessibleQuoteById).mockResolvedValue(
      cotacaoAtual({ flow_type: 'wix' }, { tipoDePlano: '300k', parcela: 1, origem: 'wix_sync' }) as any
    );
    const res = await PATCH(patchReq({ client_data: { parcela: 2 } }), { params: Promise.resolve({ id: 'q1' }) });
    expect(res.status).toBe(200);
    expect(calcular.mock.calls[0][0]).toMatchObject({ origem: 'wix' });
    expect(runtime.loadPublishedPriceTable).not.toHaveBeenCalled();
    expect(capturedUpdate.clientData).toMatchObject({ priceTableId: null, origemVenda: 'wix' });
  });

  it('cotação assinada (sem recálculo): snapshot gravado fica, chaves do cliente não entram', async () => {
    vi.mocked(getAccessibleQuoteById).mockResolvedValue(cotacaoAtual({ status: 'aprovada' }) as any);
    const res = await PATCH(patchReq({ client_data: { priceTableId: 'forjada', semJuros: false, cidade: 'Recife' } }), { params: Promise.resolve({ id: 'q1' }) });
    expect(res.status).toBe(200);
    expect(calcular).not.toHaveBeenCalled();
    expect(capturedUpdate.clientData).toMatchObject({ priceTableId: 'pt-v2', semJuros: true, precoDescontoPercentual: 30 });
  });
});

// ---------- Revisão final F1: cotação com cupom (snapshot) não é reprecificada pela edição ----------

// 300k à vista com cupom PROMO40 (40%): 720,00. Desconto do vendedor gravado = 0.
const SNAP_CUPOM_CD = {
  tipoDePlano: '300k', tipo: '300k', parcela: 1, descontoManualPercent: 0, descontoPercentual: 40,
  valor: 720, valorParcela: 720, valorOriginal: 1200,
  priceTableId: 'pt-v2', priceTableVersion: 2, precoDescontoPercentual: 40, descontoOrigem: 'cupom', cupomCodigo: 'PROMO40',
  semJuros: false, semJurosParcelas: [], origemVenda: 'duolife',
};

describe('PATCH /api/cotacoes/[id] — cotação com cupom (F1)', () => {
  beforeEach(() => {
    mockSql.mockReset();
    vi.clearAllMocks();
    capturedUpdate.clientData = null;
    for (const k of Object.keys(settings)) delete settings[k];
    settings.price_table_enabled = 'true';
    calcular.mockImplementation(real.calcular as any);
    vi.mocked(runtime.loadPublishedPriceTable).mockResolvedValue(tabela('pt-v3', 3));
    vi.mocked(runtime.getActivePromotion).mockResolvedValue(null);
    vi.mocked(verifyAuth).mockResolvedValue(ADMIN as any);
    routePatchQueries();
  });

  // Payload como o do modal antigo: desconto do vendedor inferido = 40 (eco do cupom) em todos os lugares.
  const ecoDoCupom = (extra: Record<string, unknown> = {}) => ({
    descontoManualPercent: 40,
    descontoPercentual: 40,
    proposalData: { tipoDePlano: '300k', parcela: 1, descontoManualPercent: 40 },
    client_data: { cidade: 'Recife', tipoDePlano: '300k', parcela: 1, descontoManualPercent: 40, descontoPercentual: 40, cupomCodigo: 'PROMO40', ...extra },
  });

  it('edição só de endereço com o eco 40% do cupom: 200, sem recálculo, preço e snapshot intactos', async () => {
    vi.mocked(getAccessibleQuoteById).mockResolvedValue(cotacaoAtual({ premio_final: 720 }, SNAP_CUPOM_CD) as any);
    const res = await PATCH(patchReq(ecoDoCupom()), { params: Promise.resolve({ id: 'q1' }) });
    expect(res.status).toBe(200);
    expect(calcular).not.toHaveBeenCalled();
    expect(capturedUpdate.clientData).toMatchObject({
      cidade: 'Recife', valor: 720, valorParcela: 720, valorOriginal: 1200, parcela: 1,
      descontoManualPercent: 0, descontoPercentual: 40,
      priceTableId: 'pt-v2', priceTableVersion: 2, precoDescontoPercentual: 40, descontoOrigem: 'cupom', cupomCodigo: 'PROMO40',
    });
  });

  it('parceiro sem permissão de desconto (cupom hoje expirado): mesmo payload também não reprecifica', async () => {
    vi.mocked(verifyAuth).mockResolvedValue({ userId: 'pu-1', role: 'partner_user', partnerId: 'partner-1', permissions: {} } as any);
    vi.mocked(getAccessibleQuoteById).mockResolvedValue(cotacaoAtual({ premio_final: 720 }, SNAP_CUPOM_CD) as any);
    const res = await PATCH(patchReq(ecoDoCupom()), { params: Promise.resolve({ id: 'q1' }) });
    expect(res.status).toBe(200);
    expect(calcular).not.toHaveBeenCalled();
    expect(capturedUpdate.clientData).toMatchObject({ valor: 720, precoDescontoPercentual: 40, descontoOrigem: 'cupom' });
  });

  it('mudança real (parcelas) com o eco do cupom: recalcula com desconto do vendedor 0 (sem 422 de cupom + vendedor)', async () => {
    vi.mocked(getAccessibleQuoteById).mockResolvedValue(cotacaoAtual({ premio_final: 720 }, SNAP_CUPOM_CD) as any);
    const res = await PATCH(patchReq({ ...ecoDoCupom({ parcela: 2 }), proposalData: { parcela: 2, descontoManualPercent: 40 } }), { params: Promise.resolve({ id: 'q1' }) });
    expect(res.status).toBe(200);
    expect(calcular).toHaveBeenCalledTimes(1);
    expect(calcular.mock.calls[0][0]).toMatchObject({ descontoManualPercent: 0, cupomCodigo: 'PROMO40', qtdParcelasSolicitada: 2 });
    expect(capturedUpdate.clientData).toMatchObject({ descontoManualPercent: 0 });
  });
});

// ---------- R19 (resíduo B): grade da etapa de pagamento vem do snapshot ----------

describe('GET /api/cotacoes/[id]?gradePagamento=1 — opções congeladas', () => {
  const cdCotada = { tipo: '300k', tipoDePlano: '300k', parcela: 1, priceTableId: 'pt-v2', priceTableVersion: 2,
    precoDescontoPercentual: 40, descontoOrigem: 'vendedor', cupomCodigo: null, semJuros: false, semJurosParcelas: [], origemVenda: 'duolife' };

  function getQueries(row: Record<string, unknown>) {
    mockSql.mockImplementation((strings: unknown) => {
      if (!Array.isArray(strings)) return [];
      const q = (strings as string[]).join('?');
      if (q.includes('FROM public_sale_links')) return Promise.resolve([{ partner_id: 'partner-1' }]);
      if (q.includes('FROM cotacoes')) return Promise.resolve([row]);
      return Promise.resolve([]);
    });
  }
  const getReq = (qs: string, headers: Record<string, string> = {}) =>
    new NextRequest(`http://localhost:3000/api/cotacoes/q1${qs}`, { method: 'GET', headers });

  beforeEach(() => {
    mockSql.mockReset();
    vi.clearAllMocks();
    for (const k of Object.keys(settings)) delete settings[k];
    vi.mocked(verifyAuth).mockResolvedValue(ADMIN as any);
    vi.mocked(runtime.loadPriceTableById).mockResolvedValue(tabela('pt-v2', 2));
    vi.mocked(runtime.loadPublishedPriceTable).mockResolvedValue(tabela('pt-v3', 3));
  });

  it('cotada sem promoção, promoção ativa hoje: 6x de 128,54 (771,24), da versão gravada', async () => {
    settings.price_table_enabled = 'true';
    vi.mocked(runtime.getActivePromotion).mockResolvedValue({ id: 'p', kind: 'no_interest', installments: [6] });
    const row = { id: 'q1', status: 'contrato_gerado', client_data: cdCotada };
    vi.mocked(getAccessibleQuoteById).mockResolvedValue(row as any);
    getQueries(row);
    const res = await GET(getReq('?gradePagamento=1'), { params: Promise.resolve({ id: 'q1' }) });
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data.gradePagamento.find((o: any) => o.qtd === 6)).toEqual({ qtd: 6, valor: 128.54, total: 771.24, semJuros: false });
    expect(runtime.loadPriceTableById).toHaveBeenCalledWith('pt-v2');
  });

  it('link público (mesma autorização de antes): cotada com promoção [6] → 6x de 120,00', async () => {
    const row = { id: 'q1', status: 'contrato_gerado', client_data: { ...cdCotada, semJurosParcelas: [6] } };
    getQueries(row);
    const res = await GET(getReq('?gradePagamento=1', { 'x-public-token': 'tok-1' }), { params: Promise.resolve({ id: 'q1' }) });
    const data = await res.json();
    expect(data.gradePagamento.find((o: any) => o.qtd === 6)).toEqual({ qtd: 6, valor: 120, total: 720, semJuros: true });
  });

  it('sem o parâmetro ou sem snapshot: resposta como antes (sem gradePagamento, sem ler tabela)', async () => {
    const row = { id: 'q1', status: 'contrato_gerado', client_data: { tipo: '300k', parcela: 1 } };
    vi.mocked(getAccessibleQuoteById).mockResolvedValue(row as any);
    getQueries(row);
    const semSnap = await (await GET(getReq('?gradePagamento=1'), { params: Promise.resolve({ id: 'q1' }) })).json();
    expect(semSnap.gradePagamento).toBeNull();
    getQueries({ ...row, client_data: cdCotada });
    const semParam = await (await GET(getReq(''), { params: Promise.resolve({ id: 'q1' }) })).json();
    expect(semParam).not.toHaveProperty('gradePagamento');
    expect(runtime.loadPriceTableById).not.toHaveBeenCalled();
  });
});

// ---------- Revisão final F5: troca de plano sem preço na tabela ----------

describe('PATCH /api/cotacoes/[id] — plano sem preço (F5)', () => {
  beforeEach(() => {
    mockSql.mockReset();
    vi.clearAllMocks();
    capturedUpdate.clientData = null;
    for (const k of Object.keys(settings)) delete settings[k];
    settings.price_table_enabled = 'true';
    calcular.mockImplementation(real.calcular as any);
    vi.mocked(runtime.loadPublishedPriceTable).mockResolvedValue(tabela('pt-v3', 3));
    vi.mocked(runtime.getActivePromotion).mockResolvedValue(null);
    routePatchQueries();
  });

  it('parceiro troca para 200k (fora da tabela) com premio_final gravado → 422 e nada é gravado', async () => {
    vi.mocked(verifyAuth).mockResolvedValue({ userId: 'pu-1', role: 'partner_user', partnerId: 'partner-1', permissions: {} } as any);
    vi.mocked(getAccessibleQuoteById).mockResolvedValue(cotacaoAtual({ premio_final: 900 }) as any);
    const res = await PATCH(patchReq({ client_data: { tipoDePlano: '200k' } }), { params: Promise.resolve({ id: 'q1' }) });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'Não foi possível calcular o preço oficial do plano selecionado' });
    expect(capturedUpdate.clientData).toBeNull();
  });

  it('usuário interno sem prêmio manual: comportamento anterior (não bloqueia)', async () => {
    vi.mocked(verifyAuth).mockResolvedValue(ADMIN as any);
    vi.mocked(getAccessibleQuoteById).mockResolvedValue(cotacaoAtual({ premio_final: 900 }) as any);
    const res = await PATCH(patchReq({ client_data: { tipoDePlano: '200k' } }), { params: Promise.resolve({ id: 'q1' }) });
    expect(res.status).toBe(200);
  });
});

// ---------- Fix round 1: detecção única de cotação Wix ----------

describe('isWixQuote', () => {
  it('origemVenda wix', () => expect(isWixQuote({ client_data: { origemVenda: 'wix' } })).toBe(true));
  it('flow_type wix_s2s', () => expect(isWixQuote({ flow_type: 'wix_s2s', client_data: {} })).toBe(true));
  it('flow_type wix (espelho wix-sales-sync)', () => expect(isWixQuote({ flow_type: 'wix', client_data: {} })).toBe(true));
  it('client_data.origem wix_s2s', () => expect(isWixQuote({ flow_type: 'internal', client_data: { origem: 'wix_s2s' } })).toBe(true));
  it('client_data.origem wix_sync', () => expect(isWixQuote({ flow_type: 'internal', client_data: { origem: 'wix_sync' } })).toBe(true));
  it('client_data em texto JSON também é lido', () => expect(isWixQuote({ client_data: JSON.stringify({ origem: 'wix_sync' }) })).toBe(true));
  it('cotação DuoLife → false', () => {
    expect(isWixQuote({ flow_type: 'internal', client_data: { origemVenda: 'duolife', origem: 'portal' } })).toBe(false);
    expect(isWixQuote({ flow_type: 'external', client_data: {} })).toBe(false);
    expect(isWixQuote({ client_data: null })).toBe(false);
  });
});

// ---------- Fix round 1: MCP createContract não engole erro de preço ----------

describe('MCP createContract — erros de preço', () => {
  beforeEach(() => {
    mockSql.mockReset();
    vi.clearAllMocks();
    mockSql.mockImplementation((strings: unknown) => {
      if (!Array.isArray(strings)) return [];
      const q = (strings as string[]).join('?');
      if (q.includes('FROM ai_sales_sessions')) {
        return Promise.resolve([{
          id: 'sess-' + Math.random(), channel: 'whatsapp', external_conversation_id: 'c1', phone: '5581999999999',
          flow_key: 'rc-advogados', status: 'quoted', collected_data: {}, cotacao_id: 'q1', signature_document_id: null,
          human_handoff_required: false,
        }]);
      }
      if (q.includes('FROM signature_documents')) return Promise.resolve([]);
      if (q.includes('FROM cotacoes')) return Promise.resolve([{ id: 'q1', client_name: 'Dra. Teste', client_id: 'c1' }]);
      return Promise.resolve([]);
    });
  });

  it('tabela indisponível no Gotenberg → McpException PRICING_FAILED 503 (não vira "aguardando assinatura")', async () => {
    vi.mocked(gerarContratoPdfGotenberg).mockRejectedValue(new PrecoTabelaIndisponivelError());
    const err = await createContract('sess-1').catch((e) => e);
    expect(err).toBeInstanceOf(McpException);
    expect(err.httpStatus).toBe(503);
    expect(err.payload).toMatchObject({ errorCode: 'PRICING_FAILED', recoverable: true });
  });

  it('regra de preço → McpException PRICING_FAILED 422 com o código', async () => {
    vi.mocked(gerarContratoPdfGotenberg).mockRejectedValue(new PrecoRegraError('parcelamento_nao_permitido', 'Parcelamento em 5x não está disponível para este plano.'));
    const err = await createContract('sess-2').catch((e) => e);
    expect(err).toBeInstanceOf(McpException);
    expect(err.httpStatus).toBe(422);
    expect(err.payload).toMatchObject({ errorCode: 'PRICING_FAILED', message: 'Parcelamento em 5x não está disponível para este plano.', details: { code: 'parcelamento_nao_permitido' } });
  });

  it('outras falhas seguem no modo resiliente (comportamento anterior)', async () => {
    vi.mocked(gerarContratoPdfGotenberg).mockRejectedValue(new Error('gotenberg fora'));
    const r = await createContract('sess-3');
    expect(r.status).toBe('awaiting_signature');
  });
});
