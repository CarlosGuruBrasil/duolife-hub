/**
 * Resumo do modelo entrada + saldo para exibição (card "Situação de Pagamento").
 * Parte do cronograma contratual (payment_schedule_items), que existe desde a criação da ordem —
 * o saldo só vira cobrança no Asaas depois que a entrada é paga.
 */
import { BILLING_MODELS } from './rules';

export interface ScheduleItemLike {
  sequence: number;
  role: string | null;
  amount: number | string;
  due_date: string | null;
}

export interface EntryBalanceSummary {
  entryAmount: number;
  entryDueDate: string | null;
  balanceCount: number;
  /** Valor de cada parcela do saldo (a primeira, quando não forem todas iguais). */
  balanceInstallmentValue: number;
  balanceUniform: boolean;
  contractTotal: number;
}

const toCents = (v: number | string) => Math.round((Number(v) || 0) * 100);

export function buildEntryBalanceSummary(params: {
  billingModel: string | null | undefined;
  scheduleItems: ScheduleItemLike[];
}): EntryBalanceSummary | null {
  if (params.billingModel !== BILLING_MODELS.BOLETO_ENTRY_BALANCE_V2) return null;

  const items = [...params.scheduleItems].sort((a, b) => a.sequence - b.sequence);
  const entry = items.find((i) => i.role === 'entry') || items.find((i) => i.sequence === 1);
  if (!entry) return null;

  const balance = items.filter((i) => i !== entry);
  const balanceCents = balance.map((i) => toCents(i.amount));
  const totalCents = toCents(entry.amount) + balanceCents.reduce((s, c) => s + c, 0);

  return {
    entryAmount: toCents(entry.amount) / 100,
    entryDueDate: entry.due_date ? String(entry.due_date).slice(0, 10) : null,
    balanceCount: balance.length,
    balanceInstallmentValue: (balanceCents[0] ?? 0) / 100,
    balanceUniform: balanceCents.every((c) => c === balanceCents[0]),
    contractTotal: totalCents / 100,
  };
}
