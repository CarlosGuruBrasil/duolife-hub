import { sql } from '@/lib/pg';
import type { SplitEntry } from '@/lib/split/calc';

export const MSG_TRANSFERENCIA_COM_SPLIT =
  'Esta venda tem cobranças com split em aberto para a corretora atual. Cancele e gere a cobrança novamente antes de transferir.';

/** Existe split aplicado na cotação E ainda há parcela em aberto (o repasse futuro iria para a corretora atual). */
export async function hasOpenAppliedSplit(cotacaoId: string): Promise<boolean> {
  if (!cotacaoId) return false;
  const [r] = await sql<{ applied: boolean; open: boolean }[]>`
    SELECT
      EXISTS (SELECT 1 FROM asaas_split_log WHERE cotacao_id = ${cotacaoId} AND status = 'aplicado') AS applied,
      EXISTS (
        SELECT 1 FROM payment_installments
        WHERE cotacao_id = ${cotacaoId}
          AND LOWER(COALESCE(status, '')) NOT IN ('paid','received','confirmed','received_in_cash','cancelled','canceled','deleted','refunded')
      ) AS open
  `;
  return Boolean(r?.applied && r?.open);
}

/** Quantas cotações ainda têm parcela em aberto com split aplicado que repassa para esta carteira. */
export async function countOpenChargesWithWallet(walletId: string): Promise<number> {
  if (!walletId) return 0;
  const [r] = await sql<{ n: number }[]>`
    SELECT COUNT(DISTINCT l.cotacao_id)::int AS n
    FROM asaas_split_log l
    WHERE l.status = 'aplicado'
      AND l.split @> ${sql.json([{ walletId }] as any)}
      AND EXISTS (
        SELECT 1 FROM payment_installments i
        WHERE i.cotacao_id = l.cotacao_id
          AND LOWER(COALESCE(i.status, '')) NOT IN ('paid','received','confirmed','received_in_cash','cancelled','canceled','deleted','refunded')
      )
  `;
  return Number(r?.n ?? 0);
}

/** Último split aplicado gravado para uma cobrança do Asaas (null quando a cobrança não teve split). */
export async function getAppliedSplitForPayment(asaasPaymentId: string): Promise<SplitEntry[] | null> {
  if (!asaasPaymentId) return null;
  const rows = await sql<{ split: SplitEntry[] | null }[]>`
    SELECT split FROM asaas_split_log
    WHERE asaas_payment_id = ${asaasPaymentId} AND status = 'aplicado' AND split IS NOT NULL
    ORDER BY id DESC LIMIT 1
  `;
  return rows[0]?.split ?? null;
}

/** A comissão desta venda é paga via split: o split aplicado inclui a carteira da corretora ou do parceiro da venda. */
export async function isCommissionViaSplit(i: {
  cotacaoId: string;
  corretoraId: string | null;
  partnerId: string | null;
}): Promise<boolean> {
  if (!i.cotacaoId || (!i.corretoraId && !i.partnerId)) return false;
  const [r] = await sql<{ via: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM asaas_split_log l
      WHERE l.cotacao_id = ${i.cotacaoId} AND l.status = 'aplicado'
        AND (
          l.split @> jsonb_build_array(jsonb_build_object('walletId', (SELECT asaas_wallet_id FROM corretoras WHERE id = ${i.corretoraId})))
          OR l.split @> jsonb_build_array(jsonb_build_object('walletId', (SELECT asaas_wallet_id FROM partners WHERE id = ${i.partnerId})))
        )
    ) AS via
  `;
  return r?.via === true;
}

export function openChargesWarning(n: number): string | null {
  if (n <= 0) return null;
  return n === 1
    ? '1 cobrança em aberto continuará repassando para a carteira anterior.'
    : `${n} cobranças em aberto continuarão repassando para a carteira anterior.`;
}
