import { sql } from '@/lib/pg';
import { validateAndMarkWallet } from '@/lib/split/wallets';

export type OwnerKind = 'corretora' | 'partner';
export interface OwnerWalletUpdate {
  walletId: string | null;
  status: 'formato_ok' | 'subconta_verificada' | null;
}

/**
 * Interpreta o campo asaas_wallet_id enviado no cadastro de corretora/parceiro.
 * undefined ⇒ não mexe; vazio/null ⇒ limpa; valor ⇒ valida (formato, unicidade, subconta da Duolife).
 */
export async function resolveOwnerWalletInput(
  kind: OwnerKind,
  ownerId: string,
  raw: string | null | undefined
): Promise<{ ok: true; update: OwnerWalletUpdate | null; note?: string } | { ok: false; error: string }> {
  if (raw === undefined) return { ok: true, update: null };
  const value = raw === null ? '' : raw.trim();
  if (value === '') return { ok: true, update: { walletId: null, status: null } };
  const v = await validateAndMarkWallet(value, { kind, id: ownerId });
  if (!v.ok) return { ok: false, error: v.error };
  return { ok: true, update: { walletId: value, status: v.status }, note: v.note };
}

/** Grava a carteira. Se o valor não mudou, mantém o status já conquistado (ex.: "confirmada"). */
export async function saveOwnerWallet(kind: OwnerKind, ownerId: string, u: OwnerWalletUpdate): Promise<void> {
  if (kind === 'corretora') {
    await sql`
      UPDATE corretoras
      SET asaas_wallet_id = ${u.walletId}::text,
          asaas_wallet_status = CASE WHEN asaas_wallet_id IS NOT DISTINCT FROM ${u.walletId}::text THEN asaas_wallet_status ELSE ${u.status}::text END
      WHERE id = ${ownerId}
    `;
  } else {
    await sql`
      UPDATE partners
      SET asaas_wallet_id = ${u.walletId}::text,
          asaas_wallet_status = CASE WHEN asaas_wallet_id IS NOT DISTINCT FROM ${u.walletId}::text THEN asaas_wallet_status ELSE ${u.status}::text END
      WHERE id = ${ownerId}
    `;
  }
}
