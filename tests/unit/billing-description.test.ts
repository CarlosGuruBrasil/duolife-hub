import { describe, expect, it } from 'vitest';
import {
  buildChargeBaseDescription,
  buildInstallmentDescription,
  relabelInstallmentCharges,
  resolveBrokerDisplayName,
  resolveOfferedBillingType,
} from '@/lib/billing-description';

describe('descrição das cobranças', () => {
  it('nome da corretora em maiúsculas e NET4LIFE quando não há corretora', () => {
    expect(resolveBrokerDisplayName('Laiane  Tavares ')).toBe('LAIANE TAVARES');
    expect(resolveBrokerDisplayName('Andréia Possebon')).toBe('ANDRÉIA POSSEBON');
    expect(resolveBrokerDisplayName('Net4life')).toBe('NET4LIFE');
    expect(resolveBrokerDisplayName(null)).toBe('NET4LIFE');
    expect(resolveBrokerDisplayName('   ')).toBe('NET4LIFE');
  });

  it('monta a base com produto, plano e corretora', () => {
    expect(buildChargeBaseDescription({ isHealthProduct: false, plano: 'A', brokerName: 'xyz corretora' })).toBe(
      'Seguro RC Advogado - Plano A - Corretora: XYZ CORRETORA'
    );
    expect(buildChargeBaseDescription({ isHealthProduct: true, plano: 'B', brokerName: null })).toBe(
      'Seguro RC Profissional Saúde - Plano B - Corretora: NET4LIFE'
    );
    expect(buildChargeBaseDescription({ isHealthProduct: false, plano: null, brokerName: 'XYZ' })).toBe(
      'Seguro RC Advogado - Corretora: XYZ'
    );
  });

  it('renumera as cobranças do saldo a partir da parcela 2 e não para em falha', async () => {
    const calls: Array<[string, string]> = [];
    const result = await relabelInstallmentCharges({
      charges: [
        { id: 'pay_c', installmentNumber: 3 },
        { id: 'pay_a', installmentNumber: 1 },
        { id: 'pay_b', installmentNumber: 2 },
      ],
      base: 'Seguro RC Advogado - Plano A - Corretora: XYZ',
      totalInstallments: 4,
      firstNumber: 2,
      update: async (id, description) => {
        calls.push([id, description]);
        return id === 'pay_b' ? { ok: false, error: 'recusado' } : { ok: true };
      },
    });
    expect(calls).toEqual([
      ['pay_a', 'Parcela 2 de 4. Seguro RC Advogado - Plano A - Corretora: XYZ'],
      ['pay_b', 'Parcela 3 de 4. Seguro RC Advogado - Plano A - Corretora: XYZ'],
      ['pay_c', 'Parcela 4 de 4. Seguro RC Advogado - Plano A - Corretora: XYZ'],
    ]);
    expect(result.updated).toBe(2);
    expect(result.failed).toEqual([{ id: 'pay_b', error: 'recusado' }]);
  });

  it('à vista vira "Parcela única." e parcelado "Parcela X de Y."', () => {
    const base = 'Seguro RC Advogado - Plano A - Corretora: XYZ';
    expect(buildInstallmentDescription(base, 1, 1)).toBe('Parcela única. Seguro RC Advogado - Plano A - Corretora: XYZ');
    expect(buildInstallmentDescription(base, 1, 6)).toBe('Parcela 1 de 6. Seguro RC Advogado - Plano A - Corretora: XYZ');
    expect(buildInstallmentDescription(base, 6, 6)).toBe('Parcela 6 de 6. Seguro RC Advogado - Plano A - Corretora: XYZ');
  });

  it('cobrança nova só sai como Boleto ou Cartão de crédito', () => {
    expect(resolveOfferedBillingType('CREDIT_CARD')).toBe('CREDIT_CARD');
    expect(resolveOfferedBillingType('boleto')).toBe('BOLETO');
    expect(resolveOfferedBillingType('PIX')).toBe('BOLETO');
    expect(resolveOfferedBillingType()).toBe('BOLETO');
    // 'UNDEFINED' (fatura aberta) conta como não informado: vale a próxima forma gravada
    expect(resolveOfferedBillingType('UNDEFINED', 'CREDIT_CARD')).toBe('CREDIT_CARD');
    expect(resolveOfferedBillingType('UNDEFINED', null, 'UNDEFINED')).toBe('BOLETO');
    expect(resolveOfferedBillingType('BOLETO', 'CREDIT_CARD')).toBe('BOLETO');
  });
});
