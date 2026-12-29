/**
 * Regra de identidade para atualizações de cadastro vindas do WhatsApp.
 * Funções puras, sem acesso a banco.
 */

/** DDD + últimos 8 dígitos (ignora o 9º dígito); null se menos de 10 dígitos. */
export function normalizePhoneKey(raw: string | null | undefined): string | null {
  let digits = (raw ?? '').replace(/\D/g, '');
  if (digits.length >= 12 && digits.startsWith('55')) digits = digits.slice(2);
  if (digits.length < 10) return null;
  return digits.slice(0, 2) + digits.slice(-8);
}

export type IdentityReason = 'PHONE_MISMATCH' | 'ACTIVE_POLICY' | 'OTHER_BROKER';

export type IdentityDecision =
  | { action: 'apply' }
  | { action: 'conflict'; reason: IdentityReason };

export function decideRegistrationUpdate(i: {
  existingPhone: string | null;
  whatsappPhone: string;
  hasActivePolicy: boolean;
  hasOtherBrokerLink: boolean;
}): IdentityDecision {
  if (i.hasActivePolicy) return { action: 'conflict', reason: 'ACTIVE_POLICY' };
  if (i.hasOtherBrokerLink) return { action: 'conflict', reason: 'OTHER_BROKER' };

  const existing = normalizePhoneKey(i.existingPhone);
  const incoming = normalizePhoneKey(i.whatsappPhone);
  // Cadastro sem telefone (ou número inválido) não prova identidade.
  if (!existing || !incoming || existing !== incoming) {
    return { action: 'conflict', reason: 'PHONE_MISMATCH' };
  }
  return { action: 'apply' };
}
