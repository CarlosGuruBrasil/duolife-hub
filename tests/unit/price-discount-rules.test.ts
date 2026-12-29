import { describe, it, expect } from 'vitest'
import { resolverDesconto, PrecoRegraError, DESCONTOS_VALIDOS } from '@/lib/price-discount-rules'

const MSG_FAIXA = 'Use 10%, 20%, 30% ou 40%.'

function erro(fn: () => unknown): PrecoRegraError {
  try {
    fn()
  } catch (e) {
    expect(e).toBeInstanceOf(PrecoRegraError)
    return e as PrecoRegraError
  }
  throw new Error('não lançou')
}

describe('resolverDesconto', () => {
  it('expõe as faixas válidas', () => {
    expect([...DESCONTOS_VALIDOS]).toEqual([0, 10, 20, 30, 40])
  })

  it('sem desconto', () => {
    expect(resolverDesconto({ vendedor: 0, cupom: null, temCupom: false })).toEqual({ percentual: 0, origem: 'nenhum' })
    expect(resolverDesconto({ vendedor: null, cupom: null, temCupom: false })).toEqual({ percentual: 0, origem: 'nenhum' })
    expect(resolverDesconto({ vendedor: '', cupom: null, temCupom: false })).toEqual({ percentual: 0, origem: 'nenhum' })
  })

  it('desconto do vendedor (número ou string)', () => {
    expect(resolverDesconto({ vendedor: 20, cupom: null, temCupom: false })).toEqual({ percentual: 20, origem: 'vendedor' })
    expect(resolverDesconto({ vendedor: '20', cupom: null, temCupom: false })).toEqual({ percentual: 20, origem: 'vendedor' })
  })

  it('desconto do cupom', () => {
    expect(resolverDesconto({ vendedor: 0, cupom: 30, temCupom: true })).toEqual({ percentual: 30, origem: 'cupom' })
  })

  it('cupom sem desconto ou não encontrado vale 0', () => {
    expect(resolverDesconto({ vendedor: 0, cupom: 0, temCupom: true })).toEqual({ percentual: 0, origem: 'nenhum' })
    expect(resolverDesconto({ vendedor: 0, cupom: null, temCupom: true })).toEqual({ percentual: 0, origem: 'nenhum' })
  })

  it.each([15, 5, 45, -10])('vendedor %s fora das faixas', (v) => {
    const e = erro(() => resolverDesconto({ vendedor: v, cupom: null, temCupom: false }))
    expect(e.code).toBe('desconto_fora_das_faixas')
    expect(e.message).toBe(`Desconto de ${v}% não está disponível. ${MSG_FAIXA}`)
  })

  it.each([NaN, 'abc'])('vendedor %s inválido', (v) => {
    const e = erro(() => resolverDesconto({ vendedor: v, cupom: null, temCupom: false }))
    expect(e.code).toBe('desconto_fora_das_faixas')
    expect(e.message).toBe(`Desconto inválido. ${MSG_FAIXA}`)
  })

  it.each([5, 35])('cupom %s fora das faixas', (c) => {
    const e = erro(() => resolverDesconto({ vendedor: 0, cupom: c, temCupom: true }))
    expect(e.code).toBe('desconto_fora_das_faixas')
  })

  it('cupom junto com desconto do vendedor', () => {
    const e = erro(() => resolverDesconto({ vendedor: 10, cupom: 20, temCupom: true }))
    expect(e.code).toBe('cupom_com_desconto_vendedor')
    expect(e.message).toBe('Não é possível usar cupom junto com desconto do vendedor. Remova um dos dois.')
  })
})
