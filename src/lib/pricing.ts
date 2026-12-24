import { sql } from './pg';
import { getRamoConfig, rcAdvogadosConfig } from '@/lib/product-schemas';
import { parseCurrencyToNumber } from './format';
import { logger } from '@/lib/logger';
import { getSystemSetting } from '@/lib/system-settings';
import { PrecoRegraError, resolverDesconto } from '@/lib/price-discount-rules';
import {
  getActivePromotion,
  loadPriceTableById,
  loadPublishedPriceTable,
  PlanoNaoEncontradoError,
  priceFromTable,
  type LoadedPriceTable,
} from '@/lib/price-table-runtime';

// Mesma lógica de parse usada no formulário (CotacaoFormRC.tsx) — precisa ficar idêntica
// pro valor exibido pro cliente bater com o que o servidor calcula e efetivamente cobra.
export function parseMoneyToNumber(v?: string | null): number {
  return parseCurrencyToNumber(v, 0);
}

export const FALLBACK_PLANOS = rcAdvogadosConfig.planos;

async function fetchWixCollectionItems(collectionId: string): Promise<any[]> {
  const isCupom = collectionId.toUpperCase().includes('CUPOM');
  const items = isCupom
    ? await sql`
        SELECT wi.payload FROM wix_items wi
        JOIN wix_collections wc ON wi.wix_collection_id = wc.id
        WHERE (wc.collection_name ILIKE '%CUPOM%' OR wc.collection_id ILIKE '%CUPOM%')
          AND wi.is_active = true
        ORDER BY wi.created_at DESC
      `
    : await sql`
        SELECT payload FROM wix_items
        WHERE wix_collection_id IN (SELECT id FROM wix_collections WHERE collection_id = ${collectionId})
          AND is_active = true
      `;
  return items
    .map((row) => {
      try {
        const parsed = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
        const itemObj = (parsed?.item || parsed) as Record<string, unknown>;
        const dataObj = (itemObj?.data || itemObj) as Record<string, unknown>;
        return dataObj || null;
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

async function getPlanoRCAdvogados(tipoDePlano: string): Promise<any | null> {
  try {
    const planos = await fetchWixCollectionItems('Planos');
    const found = planos.find((p) => p.tipoDePlano === tipoDePlano);
    if (found) return found;
  } catch {
    // Fallback silencioso em caso de falha transitória com banco ou Wix
  }
  return rcAdvogadosConfig.planos.find((p) => p.tipoDePlano === tipoDePlano) || null;
}

// Mesma checagem de validade/ativo/limite do /api/portal/validar-cupom, mas usada aqui
// como fonte de verdade pro cálculo — nunca aceitar o desconto que o cliente diz ter aplicado.
async function getCupomDescontoValido(cupomCodigo?: string | null): Promise<number> {
  if (!cupomCodigo) return 0;

  const cupons = await fetchWixCollectionItems('CUPOMPROMOCIONAL');
  const search = String(cupomCodigo).trim().toLowerCase();
  const cupom = cupons.find((c) => {
    const cod = String(c?.codigo || c?.nome || c?.Codigo || '').trim().toLowerCase();
    return cod === search;
  });
  if (!cupom) return 0;
  if (cupom.cupomAtivo === false) return 0;

  if (cupom.validade) {
    const validDateStr = (cupom.validade as any)?.$date || cupom.validade;
    if (validDateStr) {
      const validDate = new Date(validDateStr);
      if (!isNaN(validDate.getTime()) && validDate < new Date()) return 0;
    }
  }

  const codToQuery = String(cupom.codigo || cupom.nome || search);
  const limite = Number(cupom.quantidade) || 0;
  if (limite > 0) {
    const [uso] = await sql`SELECT usos FROM cupom_usos WHERE UPPER(cupom_codigo) = UPPER(${codToQuery}) LIMIT 1`;
    const usados = Number(uso?.usos) || 0;
    if (usados >= limite) return 0;
  }

  return Number(cupom.desconto) || 0;
}

const PARCELA_FIELD: Record<number, string> = {
  2: 'parcela2X',
  3: 'parcela3X',
  4: 'parcela4X',
  5: 'parcela5X',
  6: 'parcela6X',
};

export type DescontoOrigem = 'vendedor' | 'cupom' | 'nenhum';

export interface PrecoCalculado {
  valorOriginal: number;
  descontoPercentual: number;
  valorDesconto: number;
  valorTotal: number;
  valorParcela: number;
  qtdParcelas: number;
  // Campos opcionais (aditivos): de onde veio o preço e o que a cotação deve congelar.
  fonte?: 'tabela' | 'legado';
  priceTableId?: string;
  priceTableVersion?: number;
  descontoOrigem?: DescontoOrigem;
  cupomCodigo?: string | null;
  semJuros?: boolean;
  // Parcelas sem juros congeladas na cotação (lista da promoção ativa quando foi cotada; [] sem promoção).
  semJurosParcelas?: number[];
}

// O que a cotação congela quando é calculada pela tabela (gravado no client_data).
export interface PriceSnapshot {
  priceTableId: string;
  priceTableVersion: number;
  descontoPercentual: number;
  descontoOrigem: DescontoOrigem;
  cupomCodigo: string | null;
  // Legado (snapshots gravados antes de semJurosParcelas): só vale quando semJurosParcelas está ausente.
  semJuros: boolean;
  // Parcelas sem juros congeladas (lista da promoção na cotação). Vale para qualquer quantidade escolhida depois.
  semJurosParcelas?: number[];
}

export interface CalcularPrecoServidorParams {
  tipoDePlano: string | null | undefined;
  qtdParcelasSolicitada: number;
  cupomCodigo?: string | null;
  descontoManualPercent?: number | null;
  flowKey?: string | null;
  productId?: string | null;
  productCode?: string | null;
  grupoTarifario?: string | null;
  // Vendas vindas do site Wix seguem no cálculo antigo (o cliente viu os preços do Wix). Padrão: 'duolife'.
  origem?: 'duolife' | 'wix';
  // Versão da tabela e desconto congelados na cotação: quando presente, prevalece sobre a chave e o cupom do Wix.
  snapshot?: PriceSnapshot | null;
}

const ORIGENS_DESCONTO: readonly DescontoOrigem[] = ['vendedor', 'cupom', 'nenhum'];

// Chaves do client_data que só o servidor grava (snapshot do preço e origem da venda).
// Quem recebe client_data do cliente deve removê-las antes de gravar (Task 4).
export const SNAPSHOT_CLIENT_DATA_KEYS = [
  'priceTableId',
  'priceTableVersion',
  'descontoOrigem',
  'cupomCodigo',
  'semJuros',
  'semJurosParcelas',
  'precoDescontoPercentual',
  'origemVenda',
] as const;

// Lê do client_data da cotação o que foi congelado no cálculo pela tabela. Sem priceTableId = cotação antiga.
// O desconto vem só de `precoDescontoPercentual` (chave exclusiva do snapshot), nunca de `descontoPercentual`,
// que a edição de proposta reescreve. Sem ele (ou inválido) não há snapshot utilizável.
export function snapshotFromClientData(cd: Record<string, any>): PriceSnapshot | null {
  const id = cd?.priceTableId;
  if (id === undefined || id === null || String(id).trim() === '') return null;
  const rawDesconto = cd.precoDescontoPercentual;
  if (rawDesconto === undefined || rawDesconto === null || String(rawDesconto).trim() === '') return null;
  const descontoPercentual = Number(rawDesconto);
  if (!Number.isFinite(descontoPercentual)) return null;
  return {
    priceTableId: String(id),
    priceTableVersion: Number(cd.priceTableVersion),
    descontoPercentual,
    descontoOrigem: ORIGENS_DESCONTO.includes(cd.descontoOrigem) ? cd.descontoOrigem : 'nenhum',
    cupomCodigo: cd.cupomCodigo ? String(cd.cupomCodigo) : null,
    semJuros: cd.semJuros === true || cd.semJuros === 'true',
    semJurosParcelas: lerSemJurosParcelas(cd.semJurosParcelas),
  };
}

// Lista estrita de inteiros positivos. Ausente (undefined/null) = undefined (vale o boolean antigo); qualquer outro
// formato inválido = [] (nenhuma parcela sem juros: nunca concede juro zero por dado ilegível).
function lerSemJurosParcelas(v: unknown): number[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) return [];
  if (!v.every((n) => typeof n === 'number' && Number.isInteger(n) && n > 0)) return [];
  return [...v];
}

type SnapshotKey = (typeof SNAPSHOT_CLIENT_DATA_KEYS)[number];

// O que o servidor grava no client_data da cotação depois de calcular o preço (espalhar DEPOIS dos dados do cliente).
// Pela tabela: o snapshot completo. Legado: anula priceTableId (uma versão antiga gravada deixa de valer) e só registra a origem.
export function snapshotFields(p: PrecoCalculado, origem: 'duolife' | 'wix'): Record<string, unknown> {
  if (p.fonte === 'tabela') {
    return {
      priceTableId: p.priceTableId,
      priceTableVersion: p.priceTableVersion,
      descontoOrigem: p.descontoOrigem,
      cupomCodigo: p.cupomCodigo ?? null,
      semJuros: p.semJuros ?? false,
      semJurosParcelas: p.semJurosParcelas ?? [],
      precoDescontoPercentual: p.descontoPercentual,
      origemVenda: origem,
    };
  }
  return { priceTableId: null, origemVenda: origem };
}

// Cópia do client_data recebido do cliente sem as chaves que só o servidor grava.
export function stripSnapshotKeys<T extends Record<string, any>>(cd: T): Omit<T, SnapshotKey> {
  const copia: Record<string, any> = { ...(cd || {}) };
  for (const k of SNAPSHOT_CLIENT_DATA_KEYS) delete copia[k];
  return copia as Omit<T, SnapshotKey>;
}

// Erros de preço que viram resposta HTTP: regra de desconto/parcelamento (422) e tabela gravada indisponível (503).
export function precoErrorResponse(err: unknown): Response | null {
  if (err instanceof PrecoRegraError) {
    return Response.json({ error: err.message, code: err.code }, { status: 422 });
  }
  if (err instanceof PrecoTabelaIndisponivelError) {
    return Response.json({ error: err.message }, { status: 503 });
  }
  return null;
}

// Parâmetros da emissão (contrato/Asaas): com snapshot, reprecifica pela versão e desconto gravados. Sem snapshot
// (cotação antiga, calculada no legado ou vinda do site Wix) segue no cálculo antigo qualquer que seja a chave:
// o valor já combinado não muda. O cálculo antigo é pedido por origem 'wix', que é o caminho que pula a tabela.
export function precoEmissaoParams(cd: Record<string, any>): { snapshot: PriceSnapshot | null; origem: 'duolife' | 'wix' } {
  const snapshot = snapshotFromClientData(cd || {});
  return { snapshot, origem: snapshot ? 'duolife' : 'wix' };
}

// Origens gravadas em client_data.origem pelas entradas do Wix (integração S2S, espelho wix-sales-sync, sincronização do painel).
const ORIGENS_WIX = ['wix_s2s', 'wix_sync', 'wix_painel_sincronizacao'];

// Cotação vendida pelo site Wix (o cliente viu o preço do Wix): segue no cálculo antigo. Única regra de detecção.
export function isWixQuote(q: { flow_type?: unknown; client_data?: unknown }): boolean {
  let cd: Record<string, any> = {};
  if (typeof q?.client_data === 'string') {
    try {
      cd = JSON.parse(q.client_data) || {};
    } catch {
      cd = {};
    }
  } else if (q?.client_data && typeof q.client_data === 'object') {
    cd = q.client_data as Record<string, any>;
  }
  return (
    cd.origemVenda === 'wix' ||
    q?.flow_type === 'wix_s2s' ||
    q?.flow_type === 'wix' ||
    ORIGENS_WIX.includes(String(cd.origem ?? ''))
  );
}

const RC_ADVOGADOS_PRODUCT_ID = 'prod-rc-001';

function isFlowRcAdvogados(flowKey: string | null): boolean {
  return (
    !flowKey ||
    flowKey === 'rc_advogados_v1' ||
    flowKey === 'rc_professional_v1' ||
    flowKey === 'rc-advogados'
  );
}

// Mesma resolução de flow_key do cálculo antigo (parâmetro, senão o produto no banco; erro de leitura = segue sem).
async function resolverFlowKey(params: CalcularPrecoServidorParams): Promise<string | null> {
  let flowKey = params.flowKey || null;
  if (!flowKey && params.productId) {
    try {
      const [prod] = await sql`SELECT flow_key FROM products WHERE id = ${params.productId} LIMIT 1`;
      if (prod) flowKey = prod.flow_key;
    } catch {
      // continua com os valores disponíveis
    }
  }
  return flowKey;
}

// Erro de leitura de configuração conta como desligada.
export async function tabelaPrecosLigada(): Promise<boolean> {
  return chaveLigada('price_table_enabled');
}

async function chaveLigada(key: 'price_table_enabled' | 'price_table_shadow'): Promise<boolean> {
  try {
    const value = await getSystemSetting(key, 'false');
    return String(value).trim().toLowerCase() === 'true';
  } catch {
    return false;
  }
}

// Tabela indisponível (sem publicada, versão gravada sumiu, erro ao ler tabela/promoção ou tabela que não calcula):
// é a única situação que cai no cálculo antigo — e só sem snapshot (com snapshot vira PrecoTabelaIndisponivelError).
class TabelaIndisponivelError extends Error {
  constructor(public motivo: string, public causa?: unknown) {
    super(`tabela de preços indisponível: ${motivo}`);
    this.name = 'TabelaIndisponivelError';
  }
}

// Cotação com snapshot cuja tabela gravada não pode ser lida ou não calcula: erro, nunca o cálculo antigo.
export class PrecoTabelaIndisponivelError extends Error {
  constructor() {
    super('A tabela de preços desta cotação está indisponível. Tente novamente.');
    this.name = 'PrecoTabelaIndisponivelError';
  }
}

const round2 = (n: number) => Math.round(Number((n * 100).toPrecision(12))) / 100;

// A lista congelada vale para a quantidade pedida agora (o cliente pode trocar as parcelas depois de cotar).
// Snapshot antigo sem lista: o boolean valia para a quantidade cotada; preserva-o como lista dessa quantidade.
export function semJurosDoSnapshot(snapshot: PriceSnapshot, installments: number): { semJuros: boolean; semJurosParcelas: number[] } {
  if (snapshot.semJurosParcelas) {
    return { semJuros: snapshot.semJurosParcelas.includes(installments), semJurosParcelas: snapshot.semJurosParcelas };
  }
  return { semJuros: snapshot.semJuros, semJurosParcelas: snapshot.semJuros ? [installments] : [] };
}

export interface OpcaoPagamentoCongelada {
  qtd: number;
  valor: number;
  total: number;
  semJuros: boolean;
}

// Opções de parcelamento da etapa de pagamento de uma cotação com snapshot: tabela da versão gravada, desconto
// congelado e juro zero pela lista congelada (nunca a tabela/promoção de hoje). Mesmo cálculo da emissão
// (calcularPelaTabela com snapshot): exibido = cobrado. Quantidades recusadas pela tabela ficam de fora.
// null = sem opções confiáveis (tabela gravada ausente/ilegível ou plano fora dela); quem chama mantém a tela de antes.
export async function opcoesPagamentoDoSnapshot(
  snapshot: PriceSnapshot,
  tipoDePlano: string | null | undefined
): Promise<OpcaoPagamentoCongelada[] | null> {
  if (!tipoDePlano) return null;
  let table: LoadedPriceTable | null;
  try {
    table = await loadPriceTableById(snapshot.priceTableId);
  } catch (err) {
    logger.error({ err, priceTableId: snapshot.priceTableId }, 'pricing.table.unavailable');
    return null;
  }
  if (!table) return null;
  const opcoes: OpcaoPagamentoCongelada[] = [];
  for (const n of [...table.allowedInstallments].sort((a, b) => a - b)) {
    const { semJuros } = semJurosDoSnapshot(snapshot, n);
    try {
      const r = priceFromTable(table, { planCode: String(tipoDePlano), installments: n, discountPct: snapshot.descontoPercentual, semJuros });
      opcoes.push({ qtd: n, valor: r.installmentValue, total: r.total, semJuros });
    } catch (err) {
      if (err instanceof PrecoRegraError) continue;
      if (!(err instanceof PlanoNaoEncontradoError)) logger.error({ err, priceTableId: table.id }, 'pricing.table.unavailable');
      return null;
    }
  }
  return opcoes.length > 0 ? opcoes : null;
}

async function calcularPelaTabela(
  params: CalcularPrecoServidorParams,
  productId: string,
  snapshot: PriceSnapshot | null
): Promise<PrecoCalculado | null> {
  const planCode = String(params.tipoDePlano);
  const installments = Number(params.qtdParcelasSolicitada);
  if (!Number.isInteger(installments) || installments < 1) {
    throw new PrecoRegraError(
      'parcelamento_nao_permitido',
      `Parcelamento em ${params.qtdParcelasSolicitada}x não está disponível para este plano.`
    );
  }

  let table: LoadedPriceTable | null;
  try {
    table = snapshot
      ? await loadPriceTableById(snapshot.priceTableId)
      : await loadPublishedPriceTable(productId);
  } catch (err) {
    throw new TabelaIndisponivelError('erro_ao_ler_tabela', err);
  }
  if (!table) throw new TabelaIndisponivelError(snapshot ? 'versao_gravada_nao_encontrada' : 'sem_tabela_publicada');

  let discountPct: number;
  let descontoOrigem: DescontoOrigem;
  let cupomCodigo: string | null;
  let semJuros: boolean;
  let semJurosParcelas: number[];

  if (snapshot) {
    // Valores congelados na cotação: sem revalidar cupom no Wix e sem olhar a promoção de hoje.
    discountPct = snapshot.descontoPercentual;
    descontoOrigem = snapshot.descontoOrigem;
    cupomCodigo = snapshot.cupomCodigo;
    ({ semJuros, semJurosParcelas } = semJurosDoSnapshot(snapshot, installments));
  } else {
    const cupom = params.cupomCodigo ? String(params.cupomCodigo).trim() : '';
    const temCupom = cupom.length > 0;
    const cupomPct = temCupom ? await getCupomDescontoValido(cupom) : null;
    const desconto = resolverDesconto({ vendedor: params.descontoManualPercent, cupom: cupomPct, temCupom });
    discountPct = desconto.percentual;
    descontoOrigem = desconto.origem;
    cupomCodigo = desconto.origem === 'cupom' ? cupom : null;

    let promo: Awaited<ReturnType<typeof getActivePromotion>>;
    try {
      promo = await getActivePromotion(productId);
    } catch (err) {
      throw new TabelaIndisponivelError('erro_ao_ler_promocao', err);
    }
    // Congela a lista inteira da promoção: cotação feita durante ela segue sem juros nessas parcelas depois.
    semJurosParcelas = promo ? [...promo.installments] : [];
    semJuros = semJurosParcelas.includes(installments);
  }

  let r: ReturnType<typeof priceFromTable>;
  try {
    r = priceFromTable(table, { planCode, installments, discountPct, semJuros });
  } catch (err) {
    if (err instanceof PlanoNaoEncontradoError) return null;
    if (err instanceof PrecoRegraError) throw err;
    throw new TabelaIndisponivelError('erro_no_calculo', err);
  }

  return {
    valorOriginal: r.listPrice,
    descontoPercentual: discountPct,
    valorDesconto: round2(r.listPrice - r.price),
    valorTotal: r.total,
    valorParcela: r.installmentValue,
    qtdParcelas: installments,
    fonte: 'tabela',
    priceTableId: table.id,
    priceTableVersion: table.version,
    descontoOrigem,
    cupomCodigo,
    semJuros,
    semJurosParcelas,
  };
}

async function calcularLegadoMarcado(params: CalcularPrecoServidorParams): Promise<PrecoCalculado | null> {
  const r = await calcularPrecoLegado(params);
  return r ? { ...r, fonte: 'legado' } : null;
}

// Modo paralelo: calcula pela tabela só para comparar. Nunca lança; a venda segue com o valor antigo.
async function compararParalelo(
  params: CalcularPrecoServidorParams,
  productId: string,
  legado: PrecoCalculado | null
): Promise<void> {
  const base = {
    plano: params.tipoDePlano,
    parcelas: params.qtdParcelasSolicitada,
    desconto: legado?.descontoPercentual ?? params.descontoManualPercent ?? 0,
    cupomCodigo: params.cupomCodigo || null,
    productId,
  };
  const resumo = (p: PrecoCalculado | null) =>
    p ? { valorTotal: p.valorTotal, valorParcela: p.valorParcela, qtdParcelas: p.qtdParcelas, descontoPercentual: p.descontoPercentual } : null;
  try {
    let tabela: PrecoCalculado | null;
    try {
      tabela = await calcularPelaTabela(params, productId, null);
    } catch (err) {
      if (err instanceof PrecoRegraError) {
        // A tabela recusaria a venda (ex.: cupom de 5%, desconto fora das faixas): também é divergência.
        logger.warn({ ...base, legado: resumo(legado), tabela: { erro: err.code } }, 'pricing.shadow.divergence');
        return;
      }
      throw err;
    }
    if (!legado && !tabela) return;
    if (
      !legado ||
      !tabela ||
      legado.valorTotal !== tabela.valorTotal ||
      legado.valorParcela !== tabela.valorParcela
    ) {
      logger.warn({ ...base, legado: resumo(legado), tabela: resumo(tabela) }, 'pricing.shadow.divergence');
    }
  } catch (err) {
    try {
      logger.warn({ ...base, err }, 'pricing.shadow.error');
    } catch {
      // log nunca derruba a venda
    }
  }
}

// Orquestra a fonte do preço. Tabela publicada para RC Advogados (fora do site Wix) quando a chave está ligada
// ou a cotação tem versão gravada; caso contrário, o cálculo antigo. Regras de desconto/parcelamento da tabela
// (PrecoRegraError) sobem para quem chamou; só a indisponibilidade da tabela cai no cálculo antigo.
export async function calcularPrecoServidor(
  params: CalcularPrecoServidorParams
): Promise<PrecoCalculado | null> {
  if (!params.tipoDePlano) return null;

  const origem = params.origem ?? 'duolife';
  if (origem !== 'wix') {
    const flowKey = await resolverFlowKey(params);
    if (isFlowRcAdvogados(flowKey)) {
      const productId = params.productId || RC_ADVOGADOS_PRODUCT_ID;
      const snapshot = params.snapshot ?? null;

      if (snapshot || (await chaveLigada('price_table_enabled'))) {
        try {
          return await calcularPelaTabela(params, productId, snapshot);
        } catch (err) {
          if (!(err instanceof TabelaIndisponivelError)) throw err;
          logger.error(
            {
              err: err.causa ?? err,
              motivo: err.motivo,
              productId,
              priceTableId: snapshot?.priceTableId ?? null,
              plano: params.tipoDePlano,
              parcelas: params.qtdParcelasSolicitada,
            },
            'pricing.table.unavailable'
          );
          // Cotação com valor congelado nunca é recalculada pelo cálculo antigo (não muda preço já combinado).
          if (snapshot) throw new PrecoTabelaIndisponivelError();
          return calcularLegadoMarcado(params);
        }
      }

      if (await chaveLigada('price_table_shadow')) {
        const legado = await calcularLegadoMarcado(params);
        await compararParalelo(params, productId, legado);
        return legado;
      }
    }
  }

  return calcularLegadoMarcado(params);
}

// Cálculo antigo (inalterado): recalcula o preço inteiramente a partir da tabela canônica de planos (Wix para RC Advogados
// com fallback em FALLBACK_PLANOS / rcAdvogadosConfig.planos, ou RamoConfig para demais ramos)
// e do cupom real / desconto manual — nunca a partir de clientData.valor/valorParcela, que vêm do cliente e são forjáveis.
async function calcularPrecoLegado(
  params: CalcularPrecoServidorParams
): Promise<PrecoCalculado | null> {
  if (!params.tipoDePlano) return null;

  let resolvedFlowKey = params.flowKey || null;
  let resolvedCode = params.productCode || null;

  if (params.productId && (!resolvedFlowKey || !resolvedCode)) {
    try {
      const [prod] = await sql`
        SELECT flow_key, code FROM products WHERE id = ${params.productId} LIMIT 1
      `;
      if (prod) {
        if (!resolvedFlowKey) resolvedFlowKey = prod.flow_key;
        if (!resolvedCode) resolvedCode = prod.code;
      }
    } catch {
      // continua com os valores disponíveis
    }
  }

  const isRcAdvogados =
    !resolvedFlowKey ||
    resolvedFlowKey === 'rc_advogados_v1' ||
    resolvedFlowKey === 'rc_professional_v1' ||
    resolvedFlowKey === 'rc-advogados';

  let plano: any = null;
  if (isRcAdvogados) {
    plano = await getPlanoRCAdvogados(params.tipoDePlano);
  } else {
    const ramoConfig = getRamoConfig({
      flowKey: resolvedFlowKey || undefined,
      code: resolvedCode || undefined,
    });
    if (ramoConfig) {
      if (ramoConfig.planosPorGrupo && params.grupoTarifario && ramoConfig.planosPorGrupo[params.grupoTarifario]) {
        plano = ramoConfig.planosPorGrupo[params.grupoTarifario].find((p) => p.tipoDePlano === params.tipoDePlano) || null;
      }
      if (!plano) {
        plano = ramoConfig.planos.find((p) => p.tipoDePlano === params.tipoDePlano) || null;
      }
    }
  }

  if (!plano) return null;

  // Desconto manual limitado a no máximo 40% (trava inegociável de segurança comercial)
  const descontoManual = Math.min(40, Math.max(0, Number(params.descontoManualPercent || 0)));

  // Desconto de cupom (se fornecido)
  const descontoCupom = await getCupomDescontoValido(params.cupomCodigo);

  // Aplica o maior desconto válido
  const descontoFinal = Math.max(descontoManual, descontoCupom);
  const fatorDesconto = 1 - descontoFinal / 100;
  const valorOriginal = parseMoneyToNumber(plano.parcela);
  const valorTotal = Math.round(valorOriginal * fatorDesconto * 100) / 100;
  const valorDesconto = Math.round((valorOriginal - valorTotal) * 100) / 100;

  // Plano 100k ou planos com maxParcelas === 1 só permitem pagamento à vista (mesma regra do formulário).
  const maxParcelas =
    plano.maxParcelas != null ? Number(plano.maxParcelas) : plano.tipoDePlano === '100k' ? 1 : 6;
  const permiteParcelamento = maxParcelas > 1 && plano.tipoDePlano !== '100k';

  const qtdParcelas =
    permiteParcelamento &&
    params.qtdParcelasSolicitada <= maxParcelas &&
    PARCELA_FIELD[params.qtdParcelasSolicitada]
      ? params.qtdParcelasSolicitada
      : 1;

  let valorParcela = valorTotal;
  if (qtdParcelas > 1) {
    const field = PARCELA_FIELD[qtdParcelas];
    const raw = plano[field];
    valorParcela = raw
      ? Math.round(parseMoneyToNumber(raw) * fatorDesconto * 100) / 100
      : Math.round((valorTotal / qtdParcelas) * 100) / 100;
  }

  return {
    valorOriginal,
    descontoPercentual: descontoFinal,
    valorDesconto,
    valorTotal,
    valorParcela,
    qtdParcelas,
  };
}
