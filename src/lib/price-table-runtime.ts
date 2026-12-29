// Leitor da tabela de preços publicada e das promoções, usado pela venda.
// Só lê (consultas simples às tabelas da migração 039/041). Valores NUMERIC chegam como string e viram number
// com precisão total; só o computePrice arredonda o que é cobrado.
import { sql } from '@/lib/pg'
import { computePrice, PARCELAMENTO_NAO_PERMITIDO_MSG, type PricePartyRow, type PriceRateRow, type PriceResult } from '@/lib/price-engine'
import { PrecoRegraError } from '@/lib/price-discount-rules'

export interface LoadedPriceTable {
  id: string
  version: number
  productId: string
  iofRate: number
  interestMonth: number
  interestFromInstallments: number
  maxInstallments: number
  allowedInstallments: number[]
  plans: { planCode: string; displayName: string; coverage: number; listPrice: number; maxInstallments: number | null; franchise: number | null }[]
  tiers: { discountPct: number; rates: PriceRateRow[] }[]
  parties: PricePartyRow[]
}

const CACHE_MS = 30_000
const cache = new Map<string, { at: number; table: LoadedPriceTable | null }>()

export function clearPriceTableCache(): void {
  cache.clear()
}

async function loadRows(h: any): Promise<LoadedPriceTable> {
  const id = h.id as string
  const plans = await sql`SELECT plan_code, display_name, coverage, list_price, max_installments, deductible
    FROM price_plans WHERE price_table_id = ${id} ORDER BY sort_order, plan_code`
  const tiers = await sql`SELECT id, discount_pct FROM price_tiers WHERE price_table_id = ${id} ORDER BY discount_pct`
  const rates = await sql`SELECT tier_id, party_code, from_installments, rate FROM price_tier_rates WHERE price_table_id = ${id}`
  const parties = await sql`SELECT party_code, method FROM price_parties WHERE price_table_id = ${id} ORDER BY sort_order`
  const fixed = await sql`SELECT party_code, amount FROM price_plan_fixed WHERE price_table_id = ${id}`
  return {
    id,
    version: Number(h.version),
    productId: h.product_id,
    iofRate: Number(h.iof_rate),
    interestMonth: Number(h.interest_month),
    interestFromInstallments: Number(h.interest_from_installments),
    maxInstallments: Number(h.max_installments),
    allowedInstallments: (h.allowed_installments as number[]).map(Number),
    plans: plans.map((p: any) => ({
      planCode: p.plan_code,
      displayName: p.display_name,
      coverage: Number(p.coverage),
      listPrice: Number(p.list_price),
      maxInstallments: p.max_installments === null ? null : Number(p.max_installments),
      franchise: p.deductible === null ? null : Number(p.deductible),
    })),
    tiers: tiers.map((t: any) => ({
      discountPct: Number(t.discount_pct),
      rates: rates
        .filter((r: any) => r.tier_id === t.id)
        .map((r: any) => ({ party: r.party_code, fromInstallments: Number(r.from_installments), rate: Number(r.rate) })),
    })),
    parties: parties.map((p: any) => {
      const f = fixed.find((x: any) => x.party_code === p.party_code)
      return f ? { code: p.party_code, method: p.method, fixedAmount: Number(f.amount) } : { code: p.party_code, method: p.method }
    }),
  }
}

export async function loadPublishedPriceTable(productId: string): Promise<LoadedPriceTable | null> {
  const hit = cache.get(productId)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.table
  const rows = await sql`SELECT * FROM price_tables WHERE product_id = ${productId} AND status = 'published'
    ORDER BY version DESC LIMIT 1`
  const table = rows.length ? await loadRows(rows[0]) : null
  cache.set(productId, { at: Date.now(), table })
  return table
}

export async function loadPriceTableById(id: string): Promise<LoadedPriceTable | null> {
  const rows = await sql`SELECT * FROM price_tables WHERE id = ${id}`
  return rows.length ? loadRows(rows[0]) : null
}

export async function getActivePromotion(
  productId: string,
  now: Date = new Date()
): Promise<{ id: string; kind: 'no_interest'; installments: number[] } | null> {
  const rows = await sql`SELECT id, kind, installments FROM price_promotions
    WHERE product_id = ${productId} AND active = true
      AND (starts_at IS NULL OR starts_at <= ${now}) AND (ends_at IS NULL OR ends_at > ${now})
    ORDER BY created_at DESC LIMIT 1`
  if (!rows.length) return null
  return { id: rows[0].id, kind: 'no_interest', installments: (rows[0].installments as number[]).map(Number) }
}

// Plano ausente da tabela (ex.: 200k): quem chama decide (calcularPrecoServidor devolve null, sem cair no cálculo antigo).
export class PlanoNaoEncontradoError extends Error {
  constructor() {
    super('plano não encontrado')
    this.name = 'PlanoNaoEncontradoError'
  }
}

const naoPermitido = (n: number) =>
  new PrecoRegraError('parcelamento_nao_permitido', `Parcelamento em ${n}x não está disponível para este plano.`)

export function priceFromTable(
  t: LoadedPriceTable,
  i: { planCode: string; installments: number; discountPct: number; semJuros: boolean }
): PriceResult & { listPrice: number } {
  const code = i.planCode.trim().toLowerCase()
  const plan = t.plans.find((p) => p.planCode.trim().toLowerCase() === code)
  if (!plan) throw new PlanoNaoEncontradoError()
  const tier = t.tiers.find((x) => x.discountPct === i.discountPct)
  if (!tier) throw new Error('faixa de desconto não encontrada')
  const maxInstallments = plan.maxInstallments ?? t.maxInstallments
  // O limite de parcelas (permitidas e máximo do plano) é aplicado por computePrice; o erro dele vira PrecoRegraError abaixo.
  try {
    const r = computePrice({
      listPrice: plan.listPrice,
      discountPct: i.discountPct,
      installments: i.installments,
      iofRate: t.iofRate,
      interestMonth: i.semJuros ? 0 : t.interestMonth,
      interestFromInstallments: t.interestFromInstallments,
      parties: t.parties,
      rates: tier.rates,
      maxInstallments,
      allowedInstallments: t.allowedInstallments,
    })
    return { ...r, listPrice: plan.listPrice }
  } catch (e) {
    // Acoplado a PARCELAMENTO_NAO_PERMITIDO_MSG (price-engine.ts): mesma constante nos dois lados.
    if (e instanceof Error && e.message === PARCELAMENTO_NAO_PERMITIDO_MSG) throw naoPermitido(i.installments)
    throw e
  }
}

export function buildPriceGrid(
  t: LoadedPriceTable,
  opts: { semJuros: boolean }
): Record<string, Record<string, Record<string, { parcela: number; total: number }>>> {
  const grid: Record<string, Record<string, Record<string, { parcela: number; total: number }>>> = {}
  for (const p of t.plans) {
    const byDiscount: Record<string, Record<string, { parcela: number; total: number }>> = {}
    for (const tier of t.tiers) {
      const byN: Record<string, { parcela: number; total: number }> = {}
      for (const n of t.allowedInstallments) {
        if (n > (p.maxInstallments ?? t.maxInstallments)) continue
        const r = priceFromTable(t, { planCode: p.planCode, installments: n, discountPct: tier.discountPct, semJuros: opts.semJuros })
        byN[String(n)] = { parcela: r.installmentValue, total: r.total }
      }
      byDiscount[String(tier.discountPct)] = byN
    }
    grid[p.planCode] = byDiscount
  }
  return grid
}
