// Grade de venda usada pelo portal e pela API de planos das integrações (mesma fonte, mesmo valor).
import { buildPriceGrid, getActivePromotion, loadPublishedPriceTable } from '@/lib/price-table-runtime'

export type SaleGrid = Record<string, Record<string, Record<string, { parcela: number; total: number }>>>

// Grade vigente da venda (tabela publicada + promoção de parcelas sem juros). null = sem tabela publicada.
// Não olha a chave price_table_enabled: quem chama decide. Erros de leitura sobem.
export async function loadSaleGrid(
  productId: string
): Promise<{ grade: SaleGrid; parcelasPermitidas: number[]; promocaoSemJuros: boolean } | null> {
  const tabela = await loadPublishedPriceTable(productId)
  if (!tabela) return null
  const promo = await getActivePromotion(productId)
  const normal = buildPriceGrid(tabela, { semJuros: false })
  let grade: SaleGrid = normal
  if (promo && promo.installments.length > 0) {
    // Parcelas cobertas pela promoção vêm da grade sem juros; as demais ficam como na grade normal.
    const semJuros = buildPriceGrid(tabela, { semJuros: true })
    const cobertas = new Set(promo.installments.map(String))
    grade = {}
    for (const [plano, faixas] of Object.entries(normal)) {
      grade[plano] = {}
      for (const [desc, porN] of Object.entries(faixas)) {
        grade[plano][desc] = {}
        for (const [n, v] of Object.entries(porN)) {
          grade[plano][desc][n] = cobertas.has(n) ? semJuros[plano]?.[desc]?.[n] ?? v : v
        }
      }
    }
  }
  return { grade, parcelasPermitidas: tabela.allowedInstallments, promocaoSemJuros: Boolean(promo) }
}
