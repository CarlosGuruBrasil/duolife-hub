// Motor de preço e distribuição por tabela (docs/superpowers/specs/2026-12-09-tabela-precos-por-produto-design.md).
// Decisão D-B: só o valor cobrado (preço e parcela, em centavos) é arredondado; a distribuição não.
// Função pura: recebe as linhas da tabela publicada e devolve preço, parcela e distribuição. NÃO está ligado ao sistema.
// Método da planilha: cada beneficiário recebe um percentual fixo da PARCELA cobrada (por faixa de desconto e nº de parcelas);
// o beneficiário `residual` (ADM) recebe o que sobra, então a soma sempre fecha em 100%.

export type PartyMethod = 'fixed_amount' | 'pct_of_net' | 'pct_of_price' | 'residual';
export interface PricePartyRow { code: string; method: PartyMethod; fixedAmount?: number }
export interface PriceRateRow { party: string; fromInstallments: number; rate: number }

// Mensagem do erro de parcelamento; price-table-runtime.ts a reconhece para virar PrecoRegraError.
export const PARCELAMENTO_NAO_PERMITIDO_MSG = 'parcelamento não permitido';

export interface PriceInput {
  listPrice: number;           // valor de tabela do plano (price_plans.list_price)
  discountPct: number;         // faixa (0/10/20/30/40)
  installments: number;        // 1 = à vista
  iofRate: number;             // price_tables.iof_rate
  interestMonth: number;       // juros a.m. da tabela, ou da promoção (0 = sem juros)
  interestFromInstallments?: number; // juros só de N parcelas em diante (RC Advogados: 5; padrão 2 = toda parcela)
  parties: PricePartyRow[];
  rates: PriceRateRow[];       // taxas DA FAIXA escolhida
  maxInstallments?: number;    // teto do plano/tabela (100k = 1)
  allowedInstallments?: number[]; // parcelamentos oferecidos (sem 5x no RC Advogados)
}

export interface PriceResult {
  price: number;               // preço à vista com desconto
  installmentValue: number;    // valor de cada parcela
  total: number;               // parcela x quantidade (é o que o billing cobra)
  distributionPerInstallment: Record<string, number>;   // NÃO arredondada (D-B): só a exibição arredonda
  distributionTotal: Record<string, number>;
}

// Half-up em 2 casas como o ROUND do Postgres/Excel. O produto em ponto flutuante (ex.: 100,35 × 0,7 = 70,24499…)
// é limpo para 12 dígitos significativos antes de arredondar, senão metades exatas caem 1 centavo abaixo.
const r2 = (n: number) => Math.round(Number((n * 100).toPrecision(12))) / 100;

export function computePrice(i: PriceInput): PriceResult {
  if (i.installments < 1) throw new Error('installments < 1');
  if ((i.allowedInstallments && !i.allowedInstallments.includes(i.installments))
    || (i.maxInstallments !== undefined && i.installments > i.maxInstallments)) throw new Error(PARCELAMENTO_NAO_PERMITIDO_MSG);
  const price = r2(i.listPrice * (1 - i.discountPct / 100));
  const n = i.installments;
  const installmentValue = n === 1 ? price
    : i.interestMonth > 0 && n >= (i.interestFromInstallments ?? 2)
      ? r2((price * i.interestMonth) / (1 - Math.pow(1 + i.interestMonth, -n)))   // PMT, igual à planilha
      : r2(price / n);
  const net = installmentValue / (1 + i.iofRate);

  const rateOf = (party: string) => {
    const r = i.rates.filter(x => x.party === party && x.fromInstallments <= n)
      .sort((a, b) => b.fromInstallments - a.fromInstallments)[0];
    if (!r) throw new Error(`sem taxa para ${party} em ${n}x`);
    return r.rate;
  };

  const per: Record<string, number> = {};
  let used = 0, residual: string | null = null;
  for (const p of i.parties) {
    if (p.method === 'residual') { residual = p.code; continue; }
    const v = p.method === 'fixed_amount' ? (p.fixedAmount ?? 0) / n
      : p.method === 'pct_of_net' ? net * rateOf(p.code)
      : installmentValue * rateOf(p.code);
    per[p.code] = v; used += v;
  }
  if (!residual) throw new Error('tabela sem beneficiário residual');
  per[residual] = installmentValue - used;
  if (per[residual] < 0) throw new Error('distribuição excede a parcela');
  const total = r2(installmentValue * n);
  const dist: Record<string, number> = {};
  for (const k of Object.keys(per)) dist[k] = per[k] * n;
  return { price, installmentValue, total, distributionPerInstallment: per, distributionTotal: dist };
}
