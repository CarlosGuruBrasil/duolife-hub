import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { LoadedPriceTable } from '@/lib/price-table-runtime';

// Banco em memória (sem TCP), como em pricing.test.ts. Por padrão devolve [] (catálogo de reserva);
// quando `wix.planos`/`wix.cupons` estão preenchidos, responde às consultas do espelho do Wix.
const wix: { planos: any[] | null; cupons: any[] } = { planos: null, cupons: [] };
const sqlCalls: string[] = [];
const offlineSqlMock = ((strings: any, ..._values: any[]) => {
  const text = Array.isArray(strings) ? strings.join('?') : String(strings);
  sqlCalls.push(text);
  if (text.includes('wix_items')) {
    if (text.includes('CUPOM')) return Promise.resolve(wix.cupons.map((payload) => ({ payload })));
    if (wix.planos) return Promise.resolve(wix.planos.map((payload) => ({ payload })));
  }
  return Promise.resolve([]);
}) as any;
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

vi.mock('@/lib/price-table-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/price-table-runtime')>();
  return {
    ...actual,
    loadPublishedPriceTable: vi.fn(),
    loadPriceTableById: vi.fn(),
    getActivePromotion: vi.fn(),
  };
});

import { calcularPrecoServidor, snapshotFromClientData, snapshotFields, opcoesPagamentoDoSnapshot, PrecoTabelaIndisponivelError, SNAPSHOT_CLIENT_DATA_KEYS, type PriceSnapshot } from '@/lib/pricing';
import * as runtime from '@/lib/price-table-runtime';
import { logger } from '@/lib/logger';
import { PrecoRegraError } from '@/lib/price-discount-rules';

const loadPublished = vi.mocked(runtime.loadPublishedPriceTable);
const loadById = vi.mocked(runtime.loadPriceTableById);
const getPromo = vi.mocked(runtime.getActivePromotion);
const warn = vi.mocked(logger.warn);
const error = vi.mocked(logger.error);

// Tabela mínima com os parâmetros da tabela RC Advogados (IOF 7,38%, 2% a.m. a partir do 5x, sem 5x, 100k só à vista).
function tabela(id = 'pt-v1', version = 1, listPrice300k = 1200): LoadedPriceTable {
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
      { planCode: '300k', displayName: 'Plano 300 Mil', coverage: 300000, listPrice: listPrice300k, maxInstallments: null, franchise: 3000 },
    ],
    tiers: [0, 10, 20, 30, 40].map((discountPct) => ({ discountPct, rates: [] })),
    parties: [{ code: 'seguradora', method: 'residual' }],
  };
}

const ligar = () => { settings.price_table_enabled = 'true'; };
const codigo = async (p: Promise<unknown>) => {
  try { await p; } catch (e) { expect(e).toBeInstanceOf(PrecoRegraError); return (e as PrecoRegraError).code; }
  throw new Error('esperava PrecoRegraError');
};

beforeEach(() => {
  for (const k of Object.keys(settings)) delete settings[k];
  wix.planos = null;
  wix.cupons = [];
  sqlCalls.length = 0;
  vi.clearAllMocks();
  loadPublished.mockResolvedValue(tabela());
  loadById.mockResolvedValue(null);
  getPromo.mockResolvedValue(null);
  (global as any)._pg = offlineSqlMock;
});

describe('calcularPrecoServidor — chave desligada', () => {
  it('sem snapshot: resultado idêntico ao cálculo atual, fonte legado, sem ler a tabela', async () => {
    const a = await calcularPrecoServidor({ tipoDePlano: '200k', qtdParcelasSolicitada: 2, flowKey: 'rc_advogados_v1' });
    expect(a).toMatchObject({ valorOriginal: 1200, valorTotal: 1200, qtdParcelas: 2, valorParcela: 600, descontoPercentual: 0, fonte: 'legado' });

    const b = await calcularPrecoServidor({ tipoDePlano: '100k', qtdParcelasSolicitada: 4, flowKey: 'rc_advogados_v1' });
    expect(b).toMatchObject({ qtdParcelas: 1, valorOriginal: 680, valorTotal: 680, valorParcela: 680, fonte: 'legado' });

    const c = await calcularPrecoServidor({ tipoDePlano: '200k', qtdParcelasSolicitada: 1, flowKey: 'rc_medicos_v1', descontoManualPercent: 50 });
    expect(c).toMatchObject({ descontoPercentual: 40, valorOriginal: 1850, valorTotal: 1110, valorDesconto: 740, fonte: 'legado' });

    expect(loadPublished).not.toHaveBeenCalled();
    expect(loadById).not.toHaveBeenCalled();
  });

  it('erro ao ler a chave conta como desligada', async () => {
    settings.price_table_enabled = new Error('db fora');
    const r = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 1 });
    expect(r?.fonte).toBe('legado');
    expect(loadPublished).not.toHaveBeenCalled();
  });
});

describe('calcularPrecoServidor — chave ligada', () => {
  beforeEach(ligar);

  it('300k, 40%, 6x pela tabela', async () => {
    const r = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 6, descontoManualPercent: 40 });
    expect(r).toMatchObject({
      valorTotal: 771.24,
      valorParcela: 128.54,
      qtdParcelas: 6,
      valorOriginal: 1200,
      valorDesconto: 480,
      descontoPercentual: 40,
      fonte: 'tabela',
      priceTableId: 'pt-v1',
      priceTableVersion: 1,
      descontoOrigem: 'vendedor',
      cupomCodigo: null,
      semJuros: false,
    });
    expect(loadPublished).toHaveBeenCalledWith('prod-rc-001');
  });

  it('usa o productId informado e aceita o flowKey rc_professional_v1', async () => {
    await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 1, productId: 'prod-x', flowKey: 'rc_professional_v1' });
    expect(loadPublished).toHaveBeenCalledWith('prod-x');
  });

  it('à vista sem desconto: total = preço de tabela', async () => {
    const r = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 1 });
    expect(r).toMatchObject({ valorTotal: 1200, valorParcela: 1200, qtdParcelas: 1, valorDesconto: 0, descontoPercentual: 0, descontoOrigem: 'nenhum' });
  });

  it("origem 'wix' segue no cálculo antigo", async () => {
    const r = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 6, origem: 'wix' });
    expect(r?.fonte).toBe('legado');
    expect(loadPublished).not.toHaveBeenCalled();
  });

  it('outro ramo (RC Médicos) segue no cálculo antigo', async () => {
    const r = await calcularPrecoServidor({ tipoDePlano: '200k', qtdParcelasSolicitada: 1, flowKey: 'rc_medicos_v1' });
    expect(r).toMatchObject({ valorOriginal: 1850, fonte: 'legado' });
    expect(loadPublished).not.toHaveBeenCalled();
  });

  it('200k não está na tabela → null (sem cair no antigo)', async () => {
    expect(await calcularPrecoServidor({ tipoDePlano: '200k', qtdParcelasSolicitada: 1 })).toBeNull();
    expect(error).not.toHaveBeenCalled();
  });

  it('desconto 15 → desconto_fora_das_faixas', async () => {
    expect(await codigo(calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 1, descontoManualPercent: 15 })))
      .toBe('desconto_fora_das_faixas');
  });

  it('vendedor 10 + cupom → cupom_com_desconto_vendedor', async () => {
    wix.cupons = [{ codigo: 'PROMO10', desconto: 10, cupomAtivo: true }];
    expect(await codigo(calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 1, descontoManualPercent: 10, cupomCodigo: 'PROMO10' })))
      .toBe('cupom_com_desconto_vendedor');
  });

  it('cupom válido do Wix vira o desconto (origem cupom)', async () => {
    wix.cupons = [{ codigo: 'PROMO20', desconto: 20, cupomAtivo: true }];
    const r = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 1, cupomCodigo: ' PROMO20 ' });
    expect(r).toMatchObject({ valorTotal: 960, descontoPercentual: 20, descontoOrigem: 'cupom', cupomCodigo: 'PROMO20' });
  });

  it('cupom de 5% → desconto_fora_das_faixas', async () => {
    wix.cupons = [{ codigo: 'CINCO', desconto: 5, cupomAtivo: true }];
    expect(await codigo(calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 1, cupomCodigo: 'CINCO' })))
      .toBe('desconto_fora_das_faixas');
  });

  it('5x e 100k em 2x → parcelamento_nao_permitido', async () => {
    expect(await codigo(calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 5 }))).toBe('parcelamento_nao_permitido');
    expect(await codigo(calcularPrecoServidor({ tipoDePlano: '100k', qtdParcelasSolicitada: 2 }))).toBe('parcelamento_nao_permitido');
  });

  it('promoção 6x sem juros ativa: vale para o 6x e não para o 4x', async () => {
    getPromo.mockResolvedValue({ id: 'promo-1', kind: 'no_interest', installments: [6] });
    const seis = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 6, descontoManualPercent: 40 });
    expect(seis).toMatchObject({ valorParcela: 120, valorTotal: 720, semJuros: true });
    const quatro = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 4, descontoManualPercent: 40 });
    expect(quatro).toMatchObject({ valorParcela: 180, valorTotal: 720, semJuros: false });
    expect(getPromo).toHaveBeenCalledWith('prod-rc-001');
  });

  it('leitor da tabela lança erro → valor antigo + logger.error', async () => {
    loadPublished.mockRejectedValue(new Error('conexão perdida'));
    const r = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 1 });
    expect(r).toMatchObject({ valorTotal: 1650, fonte: 'legado' });
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][1]).toBe('pricing.table.unavailable');
  });

  it('sem tabela publicada → valor antigo + logger.error', async () => {
    loadPublished.mockResolvedValue(null);
    const r = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 6 });
    expect(r).toMatchObject({ valorParcela: 275, qtdParcelas: 6, fonte: 'legado' });
    expect(error.mock.calls[0][1]).toBe('pricing.table.unavailable');
  });

  it('erro ao ler a promoção → valor antigo + logger.error', async () => {
    getPromo.mockRejectedValue(new Error('timeout'));
    const r = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 1 });
    expect(r?.fonte).toBe('legado');
    expect(error.mock.calls[0][1]).toBe('pricing.table.unavailable');
  });
});

describe('calcularPrecoServidor — snapshot da cotação', () => {
  const snap = (over: Partial<PriceSnapshot> = {}): PriceSnapshot => ({
    priceTableId: 'pt-v1',
    priceTableVersion: 1,
    descontoPercentual: 40,
    descontoOrigem: 'vendedor',
    cupomCodigo: null,
    semJuros: false,
    ...over,
  });

  it('semJuros congelado vale mesmo com a promoção inativa hoje (chave desligada)', async () => {
    loadById.mockResolvedValue(tabela());
    const r = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 6, snapshot: snap({ semJuros: true }) });
    expect(r).toMatchObject({ valorParcela: 120, valorTotal: 720, qtdParcelas: 6, fonte: 'tabela', semJuros: true });
    expect(loadById).toHaveBeenCalledWith('pt-v1');
    expect(getPromo).not.toHaveBeenCalled();
    expect(loadPublished).not.toHaveBeenCalled();
  });

  it('usa a versão gravada mesmo com outra versão publicada', async () => {
    ligar();
    loadPublished.mockResolvedValue(tabela('pt-v2', 2, 1500));
    loadById.mockImplementation(async (id) => (id === 'pt-v1' ? tabela('pt-v1', 1, 1200) : null));
    const r = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 6, snapshot: snap() });
    expect(r).toMatchObject({ valorTotal: 771.24, valorParcela: 128.54, priceTableId: 'pt-v1', priceTableVersion: 1 });
    expect(loadPublished).not.toHaveBeenCalled();
  });

  it('não consulta o cupom no Wix: usa desconto, origem e código congelados', async () => {
    loadById.mockResolvedValue(tabela());
    wix.cupons = [{ codigo: 'PROMO20', desconto: 20, cupomAtivo: false }]; // hoje expirado
    const r = await calcularPrecoServidor({
      tipoDePlano: '300k',
      qtdParcelasSolicitada: 1,
      cupomCodigo: 'PROMO20',
      descontoManualPercent: 10, // ignorado: vale o snapshot
      snapshot: snap({ descontoPercentual: 20, descontoOrigem: 'cupom', cupomCodigo: 'PROMO20' }),
    });
    expect(r).toMatchObject({ valorTotal: 960, descontoPercentual: 20, descontoOrigem: 'cupom', cupomCodigo: 'PROMO20' });
    expect(sqlCalls.some((s) => s.includes('CUPOM'))).toBe(false);
  });

  it("snapshot é ignorado com origem 'wix'", async () => {
    loadById.mockResolvedValue(tabela());
    const r = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 6, origem: 'wix', snapshot: snap() });
    expect(r?.fonte).toBe('legado');
    expect(loadById).not.toHaveBeenCalled();
  });

  it('snapshot é ignorado para produto que não é RC Advogados', async () => {
    loadById.mockResolvedValue(tabela());
    const r = await calcularPrecoServidor({ tipoDePlano: '200k', qtdParcelasSolicitada: 1, flowKey: 'rc_medicos_v1', snapshot: snap() });
    expect(r).toMatchObject({ valorOriginal: 1850, fonte: 'legado' });
    expect(loadById).not.toHaveBeenCalled();
  });

  const MSG_INDISPONIVEL = 'A tabela de preços desta cotação está indisponível. Tente novamente.';
  const semLegado = () => expect(sqlCalls.some((s) => s.includes('wix_items'))).toBe(false);

  it('versão gravada não encontrada → PrecoTabelaIndisponivelError, nunca o cálculo antigo', async () => {
    wix.planos = [{ tipoDePlano: '300k', parcela: 'R$ 1.200,00' }];
    loadById.mockResolvedValue(null);
    const p = calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 1, snapshot: snap() });
    await expect(p).rejects.toBeInstanceOf(PrecoTabelaIndisponivelError);
    await expect(p).rejects.toThrow(MSG_INDISPONIVEL);
    semLegado();
    expect(error.mock.calls[0][1]).toBe('pricing.table.unavailable');
  });

  it('erro ao ler a versão gravada → PrecoTabelaIndisponivelError, nunca o cálculo antigo', async () => {
    wix.planos = [{ tipoDePlano: '300k', parcela: 'R$ 1.200,00' }];
    loadById.mockRejectedValue(new Error('conexão perdida'));
    await expect(calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 1, snapshot: snap() }))
      .rejects.toBeInstanceOf(PrecoTabelaIndisponivelError);
    semLegado();
    expect(error.mock.calls[0][1]).toBe('pricing.table.unavailable');
  });

  it('desconto congelado fora das faixas (15) → PrecoTabelaIndisponivelError, nunca o cálculo antigo', async () => {
    wix.planos = [{ tipoDePlano: '300k', parcela: 'R$ 1.200,00' }];
    loadById.mockResolvedValue(tabela());
    await expect(calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 1, snapshot: snap({ descontoPercentual: 15 }) }))
      .rejects.toBeInstanceOf(PrecoTabelaIndisponivelError);
    semLegado();
    expect(error.mock.calls[0][1]).toBe('pricing.table.unavailable');
  });

  it('plano congelado ausente da tabela → null (sem erro)', async () => {
    loadById.mockResolvedValue(tabela());
    expect(await calcularPrecoServidor({ tipoDePlano: '200k', qtdParcelasSolicitada: 1, snapshot: snap() })).toBeNull();
  });

  it('PrecoRegraError do snapshot não é engolido', async () => {
    loadById.mockResolvedValue(tabela());
    expect(await codigo(calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 5, snapshot: snap() })))
      .toBe('parcelamento_nao_permitido');
  });
});

describe('calcularPrecoServidor — modo paralelo', () => {
  beforeEach(() => {
    settings.price_table_shadow = 'true';
    wix.planos = [{ tipoDePlano: '300k', parcela: 'R$ 1.200,00', parcela2X: 'R$ 600,00', parcela6X: 'R$ 200,00' }];
  });

  it('300k 6x: devolve o antigo (200,00 × 6) e loga a divergência uma vez', async () => {
    const r = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 6 });
    expect(r).toMatchObject({ valorParcela: 200, valorTotal: 1200, qtdParcelas: 6, fonte: 'legado' });
    expect(warn).toHaveBeenCalledTimes(1);
    const [ctx, msg] = warn.mock.calls[0] as [any, string];
    expect(msg).toBe('pricing.shadow.divergence');
    expect(ctx).toMatchObject({ plano: '300k', parcelas: 6, desconto: 0 });
    expect(ctx.legado).toMatchObject({ valorParcela: 200, valorTotal: 1200 });
    expect(ctx.tabela).toMatchObject({ valorParcela: 214.23, valorTotal: 1285.38 });
  });

  it('300k à vista: valores iguais, não loga', async () => {
    const r = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 1 });
    expect(r).toMatchObject({ valorTotal: 1200, fonte: 'legado' });
    expect(warn).not.toHaveBeenCalled();
  });

  it('erro no cálculo paralelo nunca derruba a venda', async () => {
    loadPublished.mockRejectedValue(new Error('falhou'));
    const r = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 6 });
    expect(r).toMatchObject({ valorParcela: 200, fonte: 'legado' });
  });

  it('regra da tabela recusando (desconto 25) não derruba a venda no paralelo', async () => {
    const r = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 1, descontoManualPercent: 25 });
    expect(r).toMatchObject({ valorTotal: 900, fonte: 'legado' });
  });

  it('paralelo não roda com a chave ligada', async () => {
    ligar();
    const r = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 6 });
    expect(r?.fonte).toBe('tabela');
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('snapshotFromClientData', () => {
  it('null sem priceTableId', () => {
    expect(snapshotFromClientData({})).toBeNull();
    expect(snapshotFromClientData({ priceTableVersion: 1 })).toBeNull();
  });

  it('converte os campos gravados', () => {
    expect(
      snapshotFromClientData({
        priceTableId: 'pt-v1',
        priceTableVersion: '3',
        precoDescontoPercentual: '20',
        descontoOrigem: 'cupom',
        cupomCodigo: 'PROMO20',
        semJuros: 'true',
      })
    ).toEqual({ priceTableId: 'pt-v1', priceTableVersion: 3, descontoPercentual: 20, descontoOrigem: 'cupom', cupomCodigo: 'PROMO20', semJuros: true });
  });

  it('desconto vem só de precoDescontoPercentual, nunca da chave compartilhada descontoPercentual', () => {
    expect(snapshotFromClientData({ priceTableId: 'pt-v1', priceTableVersion: 1, descontoPercentual: 10 })).toBeNull();
    expect(snapshotFromClientData({ priceTableId: 'pt-v1', priceTableVersion: 1, descontoManualPercent: 10 })).toBeNull();
    expect(snapshotFromClientData({ priceTableId: 'pt-v1', priceTableVersion: 1, precoDescontoPercentual: 10 })?.descontoPercentual).toBe(10);
    expect(
      snapshotFromClientData({ priceTableId: 'pt-v1', priceTableVersion: 1, precoDescontoPercentual: 10, descontoPercentual: 40 })?.descontoPercentual
    ).toBe(10);
  });

  it('precoDescontoPercentual ausente, vazio ou inválido → null', () => {
    for (const v of [undefined, null, '', 'abc', NaN]) {
      expect(snapshotFromClientData({ priceTableId: 'pt-v1', priceTableVersion: 1, precoDescontoPercentual: v })).toBeNull();
    }
    expect(snapshotFromClientData({ priceTableId: 'pt-v1', priceTableVersion: 1, precoDescontoPercentual: 0 })?.descontoPercentual).toBe(0);
  });

  it('semJuros só é true com true ou "true"; padrões seguros', () => {
    const s = snapshotFromClientData({ priceTableId: 'pt-v1', priceTableVersion: 1, precoDescontoPercentual: 0, semJuros: 'sim' });
    expect(s).toMatchObject({ semJuros: false, descontoOrigem: 'nenhum', cupomCodigo: null });
    expect(snapshotFromClientData({ priceTableId: 'pt', precoDescontoPercentual: 0, semJuros: true })?.semJuros).toBe(true);
  });
});

describe('SNAPSHOT_CLIENT_DATA_KEYS', () => {
  it('lista as 8 chaves que o cliente não pode gravar', () => {
    expect([...SNAPSHOT_CLIENT_DATA_KEYS].sort()).toEqual(
      ['priceTableId', 'priceTableVersion', 'descontoOrigem', 'cupomCodigo', 'semJuros', 'semJurosParcelas', 'precoDescontoPercentual', 'origemVenda'].sort()
    );
  });
});

// R14: o snapshot guarda a lista de parcelas da promoção (não um boolean da contagem cotada). Se o cliente troca
// a quantidade de parcelas depois (preferência de pagamento), o juro segue a lista congelada: exibido = cobrado.
describe('R14 — semJurosParcelas no snapshot', () => {
  it('cotação 1x feita com a promoção 6x ativa grava [6]; depois, 6x sai 6x de 120,00 (720,00) mesmo sem promoção hoje', async () => {
    ligar();
    getPromo.mockResolvedValue({ id: 'promo-1', kind: 'no_interest', installments: [6] });
    const cotada = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 1, descontoManualPercent: 40 });
    expect(cotada).toMatchObject({ valorTotal: 720, qtdParcelas: 1, semJuros: false, semJurosParcelas: [6] });
    const cd = snapshotFields(cotada!, 'duolife');
    expect(cd.semJurosParcelas).toEqual([6]);

    getPromo.mockResolvedValue(null);
    loadById.mockResolvedValue(tabela());
    const snapshot = snapshotFromClientData(JSON.parse(JSON.stringify(cd)));
    const seis = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 6, snapshot });
    expect(seis).toMatchObject({ valorParcela: 120, valorTotal: 720, qtdParcelas: 6, semJuros: true, semJurosParcelas: [6] });
    const quatro = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 4, snapshot });
    expect(quatro).toMatchObject({ valorParcela: 180, valorTotal: 720, semJuros: false });
  });

  it('cotação 1x sem promoção grava []; depois, 6x sai 6x de 128,54 (771,24) mesmo com promoção ativa hoje', async () => {
    ligar();
    const cotada = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 1, descontoManualPercent: 40 });
    expect(cotada).toMatchObject({ valorTotal: 720, semJurosParcelas: [] });

    getPromo.mockClear();
    getPromo.mockResolvedValue({ id: 'promo-1', kind: 'no_interest', installments: [6] });
    loadById.mockResolvedValue(tabela());
    const snapshot = snapshotFromClientData(JSON.parse(JSON.stringify(snapshotFields(cotada!, 'duolife'))));
    const seis = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 6, snapshot });
    expect(seis).toMatchObject({ valorParcela: 128.54, valorTotal: 771.24, semJuros: false });
    expect(getPromo).not.toHaveBeenCalled();
  });

  it('lista presente prevalece sobre o boolean antigo; sem lista, vale o boolean (compatibilidade)', async () => {
    loadById.mockResolvedValue(tabela());
    const base = { priceTableId: 'pt-v1', priceTableVersion: 1, descontoPercentual: 40, descontoOrigem: 'vendedor' as const, cupomCodigo: null };
    const comLista = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 6, snapshot: { ...base, semJuros: true, semJurosParcelas: [] } });
    expect(comLista).toMatchObject({ valorTotal: 771.24, semJuros: false });
    const antigo = await calcularPrecoServidor({ tipoDePlano: '300k', qtdParcelasSolicitada: 6, snapshot: { ...base, semJuros: true } });
    expect(antigo).toMatchObject({ valorTotal: 720, semJuros: true, semJurosParcelas: [6] });
  });

  it('snapshotFromClientData: lista estrita de inteiros; ausente = undefined; inválida = []', () => {
    const base = { priceTableId: 'pt-v1', priceTableVersion: 1, precoDescontoPercentual: 0 };
    expect(snapshotFromClientData({ ...base, semJurosParcelas: [6] })?.semJurosParcelas).toEqual([6]);
    expect(snapshotFromClientData({ ...base, semJurosParcelas: [4, 6] })?.semJurosParcelas).toEqual([4, 6]);
    expect(snapshotFromClientData({ ...base, semJurosParcelas: [] })?.semJurosParcelas).toEqual([]);
    expect(snapshotFromClientData(base)?.semJurosParcelas).toBeUndefined();
    expect(snapshotFromClientData({ ...base, semJurosParcelas: null })?.semJurosParcelas).toBeUndefined();
    for (const v of ['6', [6.5], ['6'], [6, 'x'], [0], [-6], { 0: 6 }, true]) {
      expect(snapshotFromClientData({ ...base, semJurosParcelas: v })?.semJurosParcelas).toEqual([]);
    }
  });
});

// R19 (resíduo B): a etapa de pagamento de cotação com snapshot mostra as opções da tabela congelada (versão gravada,
// desconto congelado, juro zero pela lista congelada), nunca a tabela/promoção de hoje.
describe('R19 — opcoesPagamentoDoSnapshot', () => {
  const snapDe = (over: Partial<PriceSnapshot> = {}): PriceSnapshot => ({
    priceTableId: 'pt-v1', priceTableVersion: 1, descontoPercentual: 40, descontoOrigem: 'vendedor', cupomCodigo: null,
    semJuros: false, semJurosParcelas: [], ...over,
  });

  it('cotada sem promoção, promoção ativa hoje: 6x de 128,54 (total 771,24)', async () => {
    ligar();
    getPromo.mockResolvedValue({ id: 'promo-1', kind: 'no_interest', installments: [6] });
    loadById.mockResolvedValue(tabela());
    const ops = await opcoesPagamentoDoSnapshot(snapDe(), '300k');
    expect(ops!.find((o) => o.qtd === 6)).toEqual({ qtd: 6, valor: 128.54, total: 771.24, semJuros: false });
    expect(ops!.map((o) => o.qtd)).toEqual([1, 2, 3, 4, 6]);
    expect(getPromo).not.toHaveBeenCalled();
    expect(loadPublished).not.toHaveBeenCalled();
  });

  it('cotada com promoção, promoção encerrada hoje: 6x de 120,00 (total 720,00)', async () => {
    loadById.mockResolvedValue(tabela());
    const ops = await opcoesPagamentoDoSnapshot(snapDe({ semJurosParcelas: [6] }), '300k');
    expect(ops!.find((o) => o.qtd === 6)).toEqual({ qtd: 6, valor: 120, total: 720, semJuros: true });
  });

  it('versão nova publicada depois (300k a 1500): mantém os preços congelados da v1', async () => {
    ligar();
    loadPublished.mockResolvedValue(tabela('pt-v2', 2, 1500));
    loadById.mockImplementation(async (id) => (id === 'pt-v1' ? tabela('pt-v1', 1, 1200) : tabela('pt-v2', 2, 1500)));
    const ops = await opcoesPagamentoDoSnapshot(snapDe(), '300k');
    expect(ops!.find((o) => o.qtd === 1)).toMatchObject({ valor: 720, total: 720 });
    expect(ops!.find((o) => o.qtd === 6)).toMatchObject({ valor: 128.54, total: 771.24 });
    expect(loadById).toHaveBeenCalledWith('pt-v1');
  });

  it('100k: só à vista (máximo do plano)', async () => {
    loadById.mockResolvedValue(tabela());
    expect((await opcoesPagamentoDoSnapshot(snapDe({ descontoPercentual: 0 }), '100k'))!.map((o) => o.qtd)).toEqual([1]);
  });

  it('paridade: cada opção = o que calcularPrecoServidor({ snapshot }) cobra, em todas as faixas, listas e planos', async () => {
    getPromo.mockResolvedValue({ id: 'promo-1', kind: 'no_interest', installments: [6] });
    loadById.mockResolvedValue(tabela());
    for (const plano of ['100k', '300k']) {
      for (const desconto of [0, 10, 20, 30, 40]) {
        for (const lista of [[], [6], [4, 6]]) {
          const snap = snapDe({ descontoPercentual: desconto, semJurosParcelas: lista });
          const ops = await opcoesPagamentoDoSnapshot(snap, plano);
          expect(ops!.length).toBeGreaterThan(0);
          for (const op of ops!) {
            const cobrado = await calcularPrecoServidor({ tipoDePlano: plano, qtdParcelasSolicitada: op.qtd, snapshot: snap });
            expect({ valor: op.valor, total: op.total, semJuros: op.semJuros }).toEqual({
              valor: cobrado!.valorParcela, total: cobrado!.valorTotal, semJuros: cobrado!.semJuros,
            });
          }
        }
      }
    }
  });

  it('plano fora da tabela ou tabela gravada ausente → null', async () => {
    loadById.mockResolvedValue(tabela());
    expect(await opcoesPagamentoDoSnapshot(snapDe(), '200k')).toBeNull();
    loadById.mockResolvedValue(null);
    expect(await opcoesPagamentoDoSnapshot(snapDe(), '300k')).toBeNull();
  });
});
