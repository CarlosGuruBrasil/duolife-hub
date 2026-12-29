// Regras puras de desconto da tabela de preços: só 0/10/20/30/40 (inteiros).
// Cupom e desconto do vendedor nunca se combinam. Valor fora das faixas é erro, nunca arredondado.

export const DESCONTOS_VALIDOS = [0, 10, 20, 30, 40] as const

export type DescontoPercentual = (typeof DESCONTOS_VALIDOS)[number]

export class PrecoRegraError extends Error {
  code: 'desconto_fora_das_faixas' | 'cupom_com_desconto_vendedor' | 'parcelamento_nao_permitido'

  constructor(
    code: 'desconto_fora_das_faixas' | 'cupom_com_desconto_vendedor' | 'parcelamento_nao_permitido',
    message: string
  ) {
    super(message)
    this.name = 'PrecoRegraError'
    this.code = code
  }
}

const SUFIXO_FAIXAS = 'Use 10%, 20%, 30% ou 40%.'

function validarDesconto(valor: unknown): DescontoPercentual {
  if (valor === null || valor === undefined || valor === '') return 0
  const n = typeof valor === 'string' ? Number(valor.trim()) : Number(valor)
  if (valor === '' || typeof valor === 'boolean' || !Number.isFinite(n)) {
    throw new PrecoRegraError('desconto_fora_das_faixas', `Desconto inválido. ${SUFIXO_FAIXAS}`)
  }
  if (!(DESCONTOS_VALIDOS as readonly number[]).includes(n)) {
    throw new PrecoRegraError(
      'desconto_fora_das_faixas',
      `Desconto de ${n}% não está disponível. ${SUFIXO_FAIXAS}`
    )
  }
  return n as DescontoPercentual
}

export function resolverDesconto(i: {
  vendedor: unknown
  cupom: number | null
  temCupom: boolean
}): { percentual: DescontoPercentual; origem: 'vendedor' | 'cupom' | 'nenhum' } {
  const vendedor = validarDesconto(i.vendedor)
  const cupom = i.temCupom ? validarDesconto(i.cupom) : 0

  if (vendedor > 0 && i.temCupom) {
    throw new PrecoRegraError(
      'cupom_com_desconto_vendedor',
      'Não é possível usar cupom junto com desconto do vendedor. Remova um dos dois.'
    )
  }
  if (vendedor > 0) return { percentual: vendedor, origem: 'vendedor' }
  if (cupom > 0) return { percentual: cupom, origem: 'cupom' }
  return { percentual: 0, origem: 'nenhum' }
}
