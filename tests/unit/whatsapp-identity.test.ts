import { describe, it, expect } from 'vitest';
import { normalizePhoneKey, decideRegistrationUpdate } from '@/lib/whatsapp-identity';

describe('normalizePhoneKey', () => {
  it('normaliza formatos diferentes para a mesma chave', () => {
    expect(normalizePhoneKey('+55 (48) 99999-0000')).toBe('4899990000');
    expect(normalizePhoneKey('48999990000')).toBe('4899990000');
    expect(normalizePhoneKey('48 9999-0000')).toBe('4899990000');
  });

  it('devolve null com menos de 10 digitos ou vazio', () => {
    expect(normalizePhoneKey('123')).toBeNull();
    expect(normalizePhoneKey(null)).toBeNull();
    expect(normalizePhoneKey(undefined)).toBeNull();
  });
});

describe('decideRegistrationUpdate', () => {
  const base = {
    existingPhone: '(48) 99999-0000',
    whatsappPhone: '+5548999990000',
    hasActivePolicy: false,
    hasOtherBrokerLink: false,
  };

  it('aplica com telefones equivalentes e sem bloqueios', () => {
    expect(decideRegistrationUpdate(base)).toEqual({ action: 'apply' });
  });

  it('conflito PHONE_MISMATCH com telefone diferente', () => {
    expect(decideRegistrationUpdate({ ...base, whatsappPhone: '48988887777' })).toEqual({
      action: 'conflict',
      reason: 'PHONE_MISMATCH',
    });
  });

  it('ACTIVE_POLICY com telefone igual', () => {
    expect(decideRegistrationUpdate({ ...base, hasActivePolicy: true })).toEqual({
      action: 'conflict',
      reason: 'ACTIVE_POLICY',
    });
  });

  it('OTHER_BROKER com telefone igual', () => {
    expect(decideRegistrationUpdate({ ...base, hasOtherBrokerLink: true })).toEqual({
      action: 'conflict',
      reason: 'OTHER_BROKER',
    });
  });

  it('ACTIVE_POLICY tem precedencia sobre telefone diferente e outra corretora', () => {
    expect(
      decideRegistrationUpdate({
        ...base,
        whatsappPhone: '48988887777',
        hasActivePolicy: true,
        hasOtherBrokerLink: true,
      }),
    ).toEqual({ action: 'conflict', reason: 'ACTIVE_POLICY' });
  });

  it('OTHER_BROKER tem precedencia sobre PHONE_MISMATCH', () => {
    expect(
      decideRegistrationUpdate({ ...base, whatsappPhone: '48988887777', hasOtherBrokerLink: true }),
    ).toEqual({ action: 'conflict', reason: 'OTHER_BROKER' });
  });

  it('cadastro sem telefone conta como PHONE_MISMATCH', () => {
    expect(decideRegistrationUpdate({ ...base, existingPhone: null })).toEqual({
      action: 'conflict',
      reason: 'PHONE_MISMATCH',
    });
  });
});
