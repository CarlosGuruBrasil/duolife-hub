import { describe, it, expect, beforeEach, vi } from 'vitest';

// Banco em memória (sem TCP): planos do Wix vazios -> catálogo de reserva (rcAdvogadosConfig).
const offlineSqlMock = ((_strings: any, ..._values: any[]) => Promise.resolve([])) as any;
offlineSqlMock.unsafe = () => Promise.resolve([]);
offlineSqlMock.json = (val: any) => JSON.stringify(val);
offlineSqlMock.array = (val: any) => val;
(global as any)._pg = offlineSqlMock;

const settings: Record<string, string | Error> = {};
vi.mock('@/lib/system-settings', () => ({
  getSystemSetting: vi.fn(async (key: string, fallback?: string) => {
    const v = settings[key];
    if (v instanceof Error) throw v;
    return v ?? fallback ?? '';
  }),
}));

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('@/lib/auth', () => ({
  verifyAuth: vi.fn(async () => ({ userId: 'u1', role: 'duolife_admin', partnerId: null })),
  unauthorized: vi.fn(() => Response.json({ error: 'Não autorizado' }, { status: 401 })),
  isInternalUser: vi.fn(() => true),
  roleIsCorretora: vi.fn(() => false),
}));

vi.mock('@/lib/price-table-runtime', () => ({
  loadPublishedPriceTable: vi.fn(),
  getActivePromotion: vi.fn(),
  buildPriceGrid: vi.fn(),
}));

import { GET } from '../../app/api/portal/planos/route';
import { loadPublishedPriceTable, getActivePromotion, buildPriceGrid } from '@/lib/price-table-runtime';
import { logger } from '@/lib/logger';

const tabela: any = {
  id: 't1',
  allowedInstallments: [1, 2, 3, 4, 6],
  plans: [{ planCode: '300K' }, { planCode: '100K' }],
};

const gridNormal = {
  '300K': { '40': { '1': { parcela: 700, total: 700 }, '6': { parcela: 128.54, total: 771.24 } } },
  '100K': { '40': { '1': { parcela: 300, total: 300 } } },
};
const gridSemJuros = {
  '300K': { '40': { '1': { parcela: 700, total: 700 }, '6': { parcela: 120, total: 720 } } },
  '100K': { '40': { '1': { parcela: 300, total: 300 } } },
};

const chamar = async () => {
  const res = await GET(new Request('http://localhost/api/portal/planos'));
  return { res, body: await res.json() };
};
const plano = (body: any, code: string) =>
  body.planos.find((p: any) => String(p.tipoDePlano).trim().toLowerCase() === code);

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(settings)) delete settings[k];
  (loadPublishedPriceTable as any).mockResolvedValue(tabela);
  (getActivePromotion as any).mockResolvedValue(null);
  (buildPriceGrid as any).mockImplementation((_t: any, o: { semJuros: boolean }) => (o.semJuros ? gridSemJuros : gridNormal));
});

describe('GET /api/portal/planos - grade da tabela', () => {
  it('chave ligada + tabela: fontePreco tabela e precos no plano 300k', async () => {
    settings.price_table_enabled = 'true';
    const { res, body } = await chamar();
    expect(res.status).toBe(200);
    expect(body.fontePreco).toBe('tabela');
    expect(body.promocaoSemJuros).toBe(false);
    expect(body.parcelasPermitidas).toEqual([1, 2, 3, 4, 6]);
    expect(body.descontosDisponiveis).toEqual([0, 10, 20, 30, 40]);
    expect(plano(body, '300k').precos['40']['6']).toEqual({ parcela: 128.54, total: 771.24 });
    // campos antigos continuam
    expect(plano(body, '300k')).toHaveProperty('parcela');
  });

  it('promoção ativa: 300k 40% 6x sem juros e promocaoSemJuros true', async () => {
    settings.price_table_enabled = 'true';
    (getActivePromotion as any).mockResolvedValue({ id: 'p1', kind: 'no_interest', installments: [6] });
    const { body } = await chamar();
    expect(body.promocaoSemJuros).toBe(true);
    expect(plano(body, '300k').precos['40']['6']).toEqual({ parcela: 120, total: 720 });
    // parcela fora da promoção segue a grade normal
    expect(plano(body, '300k').precos['40']['1']).toEqual({ parcela: 700, total: 700 });
  });

  it('plano 200k fora da tabela não recebe precos', async () => {
    settings.price_table_enabled = 'true';
    const { body } = await chamar();
    const p200 = plano(body, '200k');
    expect(p200).toBeTruthy();
    expect(p200.precos).toBeUndefined();
  });

  it('casamento plano x tabela ignora caixa e espaços', async () => {
    settings.price_table_enabled = 'true';
    (loadPublishedPriceTable as any).mockResolvedValue({ ...tabela, plans: [{ planCode: ' 300k ' }] });
    (buildPriceGrid as any).mockImplementation(() => ({ ' 300k ': gridNormal['300K'] }));
    const { body } = await chamar();
    expect(plano(body, '300k').precos['40']['6'].total).toBe(771.24);
  });

  it('chave desligada: legado e sem precos', async () => {
    settings.price_table_enabled = 'false';
    const { res, body } = await chamar();
    expect(res.status).toBe(200);
    expect(body.fontePreco).toBe('legado');
    expect(body.promocaoSemJuros).toBe(false);
    expect(body.descontosDisponiveis).toEqual([0, 10, 20, 30, 40]);
    expect(body).not.toHaveProperty('parcelasPermitidas');
    expect(body.planos.every((p: any) => !('precos' in p))).toBe(true);
    expect(loadPublishedPriceTable).not.toHaveBeenCalled();
  });

  it('chave ligada sem tabela publicada: legado', async () => {
    settings.price_table_enabled = 'true';
    (loadPublishedPriceTable as any).mockResolvedValue(null);
    const { body } = await chamar();
    expect(body.fontePreco).toBe('legado');
    expect(body.planos.every((p: any) => !('precos' in p))).toBe(true);
  });

  it('erro ao carregar a tabela: 200, legado e log pricing.table.unavailable', async () => {
    settings.price_table_enabled = 'true';
    (loadPublishedPriceTable as any).mockRejectedValue(new Error('boom'));
    const { res, body } = await chamar();
    expect(res.status).toBe(200);
    expect(body.fontePreco).toBe('legado');
    expect(body.planos.every((p: any) => !('precos' in p))).toBe(true);
    expect((logger.error as any).mock.calls.some((c: any[]) => c[1] === 'pricing.table.unavailable')).toBe(true);
  });
});
