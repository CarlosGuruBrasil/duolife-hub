import { fromCents, toCents } from '@/lib/billing-v2/schedule';

export type DestinationKind = 'issuer' | 'wallet' | 'sale_corretora' | 'sale_partner';

export interface ResolvedDestination {
  kind: DestinationKind;
  walletId: string | null;
}

export interface SplitEntry {
  walletId: string;
  fixedValue: number;
}

export type SplitDecision =
  | { apply: true; split: SplitEntry[]; remainder: number }
  | {
      apply: false;
      reason:
        | 'sem_carteira'
        | 'beneficiario_sem_destino'
        | 'distribuicao_excede_parcela'
        | 'nao_cobre_taxa'
        | 'sem_beneficiarios';
    };

/**
 * Calcula os repasses (valor fixo por carteira) de UMA cobrança do Asaas.
 * Tudo em centavos inteiros. Nunca reparte só uma parte do dinheiro: qualquer
 * beneficiário sem destino ou sem carteira derruba o split inteiro.
 */
export function computeSplit(i: {
  distributionPerInstallment: Record<string, number>;
  installmentValue: number;
  chargeAmount: number;
  destinations: Record<string, ResolvedDestination>;
  estimatedFee: number;
}): SplitDecision {
  const installmentCents = toCents(i.installmentValue);
  const chargeCents = toCents(i.chargeAmount);
  if (installmentCents <= 0 || chargeCents <= 0) return { apply: false, reason: 'sem_beneficiarios' };

  const byWallet = new Map<string, number>();
  for (const [party, dist] of Object.entries(i.distributionPerInstallment)) {
    const distCents = toCents(dist);
    if (distCents <= 0) continue;
    const dest = i.destinations[party];
    if (!dest) return { apply: false, reason: 'beneficiario_sem_destino' };
    if (dest.kind === 'issuer') continue;
    if (!dest.walletId) return { apply: false, reason: 'sem_carteira' };
    const cents = Math.round((distCents * chargeCents) / installmentCents);
    if (cents <= 0) continue;
    byWallet.set(dest.walletId, (byWallet.get(dest.walletId) ?? 0) + cents);
  }

  if (byWallet.size === 0) return { apply: false, reason: 'sem_beneficiarios' };

  let total = 0;
  for (const cents of byWallet.values()) total += cents;
  const remainderCents = chargeCents - total;
  if (remainderCents < 0) return { apply: false, reason: 'distribuicao_excede_parcela' };
  if (remainderCents < toCents(i.estimatedFee)) return { apply: false, reason: 'nao_cobre_taxa' };

  return {
    apply: true,
    split: [...byWallet.entries()].map(([walletId, cents]) => ({ walletId, fixedValue: fromCents(cents) })),
    remainder: fromCents(remainderCents),
  };
}
