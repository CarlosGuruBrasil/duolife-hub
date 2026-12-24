import { sql } from '@/lib/pg';

export type SplitRepasse = 'pendente' | 'aguardando' | 'feito' | 'revisao' | 'sem_split';

export interface SplitChargeView {
  paymentId: string;
  installmentNumber: number | null;
  dueDate: string | null;
  amount: number;
  outcome: 'aplicado' | 'sem_split' | 'pendente_revisao';
  reason: string | null;
  destinos: { walletId: string; label: string; valor: number }[];
  /** Valor que sobra na conta da Duolife, antes da taxa do Asaas (que ela paga). */
  duolifeFica: number | null;
  repasse: SplitRepasse;
}

export interface SplitChargeInput {
  paymentId: string;
  installmentNumber: number | null;
  dueDate: string | null;
  amount: number;
  installmentStatus: string | null;
  outcome: 'aplicado' | 'sem_split' | 'pendente_revisao';
  reason: string | null;
  split: { walletId: string; fixedValue: number }[] | null;
  webhookEvents: string[];
}

export interface InstallmentRow {
  external_payment_id: string;
  installment_number: number | null;
  due_date: string | null;
  amount: string;
  status: string | null;
  external_installment_id: string | null;
}

/**
 * Cobrança parcelada: o Asaas devolve só a 1ª parcela na emissão e o log guarda esse id, mas o split vale
 * para o grupo todo. Devolve cada parcela do grupo apontando para o log (sourcePaymentId) que a descreve.
 */
export function expandInstallmentGroups(
  loggedPaymentIds: string[],
  installments: InstallmentRow[]
): { paymentId: string; sourcePaymentId: string }[] {
  const logged = new Set(loggedPaymentIds);
  const out: { paymentId: string; sourcePaymentId: string }[] = [];
  const seen = new Set<string>();
  for (const src of loggedPaymentIds) {
    if (!seen.has(src)) { seen.add(src); out.push({ paymentId: src, sourcePaymentId: src }); }
    const grp = installments.find((r) => r.external_payment_id === src)?.external_installment_id;
    if (!grp) continue;
    for (const r of installments) {
      if (r.external_installment_id !== grp || logged.has(r.external_payment_id) || seen.has(r.external_payment_id)) continue;
      seen.add(r.external_payment_id);
      out.push({ paymentId: r.external_payment_id, sourcePaymentId: src });
    }
  }
  return out;
}

const PAID = ['paid', 'received', 'confirmed', 'received_in_cash'];
const round2 = (n: number) => Math.round(n * 100) / 100;

export function buildSplitChargeView(i: SplitChargeInput, labels: Map<string, string>): SplitChargeView {
  const destinos = (i.split ?? []).map((s) => ({
    walletId: s.walletId,
    label: labels.get(s.walletId) ?? `Carteira ${s.walletId.slice(0, 8)}…`,
    valor: Number(s.fixedValue),
  }));
  const hasSplit = i.outcome === 'aplicado' && destinos.length > 0;
  const done = i.webhookEvents.filter((e) => e === 'PAYMENT_SPLIT_DONE').length;
  const problem = i.webhookEvents.some((e) => e !== 'PAYMENT_SPLIT_DONE');
  const paid = PAID.includes(String(i.installmentStatus ?? '').toLowerCase());

  let repasse: SplitRepasse = 'pendente';
  if (!hasSplit) repasse = 'sem_split';
  else if (problem) repasse = 'revisao';
  else if (done >= destinos.length) repasse = 'feito';
  else if (paid) repasse = 'aguardando';

  return {
    paymentId: i.paymentId,
    installmentNumber: i.installmentNumber,
    dueDate: i.dueDate,
    amount: i.amount,
    outcome: i.outcome,
    reason: i.reason,
    destinos: hasSplit ? destinos : [],
    duolifeFica: hasSplit && i.amount > 0 ? round2(i.amount - destinos.reduce((a, d) => a + d.valor, 0)) : null,
    repasse,
  };
}

/** Como o split foi feito em cada cobrança da venda (só lê o que o sistema já gravou; não chama o Asaas). */
export async function getSplitSummary(cotacaoId: string): Promise<SplitChargeView[]> {
  if (!cotacaoId) return [];
  const logs = await sql<{ asaas_payment_id: string | null; status: string; reason: string | null; split: any; billing_role: string; id: number }[]>`
    SELECT id, asaas_payment_id, status, reason, split, billing_role
    FROM asaas_split_log
    WHERE cotacao_id = ${cotacaoId}
    ORDER BY id
  `;
  const emissions = logs.filter((l) => l.billing_role !== 'webhook' && l.asaas_payment_id);
  if (emissions.length === 0) return [];

  const inst = await sql<InstallmentRow[]>`
    SELECT external_payment_id, installment_number, due_date::text AS due_date, amount::text AS amount, status, external_installment_id
    FROM payment_installments
    WHERE cotacao_id = ${cotacaoId}
    ORDER BY installment_number NULLS LAST, id
  `;
  const instBy = new Map(inst.map((r) => [r.external_payment_id, r]));
  const emissionBy = new Map(emissions.map((l) => [l.asaas_payment_id as string, l]));
  const targets = expandInstallmentGroups(emissions.map((l) => l.asaas_payment_id as string), inst);

  const wallets = new Set<string>();
  for (const l of emissions) for (const s of Array.isArray(l.split) ? l.split : []) wallets.add(s.walletId);
  const labels = new Map<string, string>();
  if (wallets.size > 0) {
    const list = [...wallets];
    const sw = await sql<{ wallet_id: string; label: string }[]>`SELECT wallet_id, label FROM split_wallets WHERE wallet_id IN ${sql(list)}`;
    for (const r of sw) labels.set(r.wallet_id, r.label);
    const co = await sql<{ asaas_wallet_id: string; nome: string }[]>`SELECT asaas_wallet_id, COALESCE(nome_fantasia, razao_social) AS nome FROM corretoras WHERE asaas_wallet_id IN ${sql(list)}`;
    for (const r of co) if (!labels.has(r.asaas_wallet_id)) labels.set(r.asaas_wallet_id, `Corretora: ${r.nome}`);
    const pa = await sql<{ asaas_wallet_id: string; nome: string }[]>`SELECT asaas_wallet_id, COALESCE(nome_fantasia, razao_social) AS nome FROM partners WHERE asaas_wallet_id IN ${sql(list)}`;
    for (const r of pa) if (!labels.has(r.asaas_wallet_id)) labels.set(r.asaas_wallet_id, `Parceiro: ${r.nome}`);
  }

  const events = new Map<string, string[]>();
  for (const l of logs.filter((x) => x.billing_role === 'webhook' && x.asaas_payment_id)) {
    const ev = String(l.reason ?? '').split(' ')[0];
    events.set(l.asaas_payment_id as string, [...(events.get(l.asaas_payment_id as string) ?? []), ev]);
  }

  return targets.map((t) => {
    const l = emissionBy.get(t.sourcePaymentId) as (typeof emissions)[number];
    const r = instBy.get(t.paymentId);
    return buildSplitChargeView(
      {
        paymentId: t.paymentId,
        installmentNumber: r?.installment_number ?? null,
        dueDate: r?.due_date ?? null,
        amount: Number(r?.amount ?? 0),
        installmentStatus: r?.status ?? null,
        outcome: l.status as SplitChargeView['outcome'],
        reason: l.reason,
        split: Array.isArray(l.split) ? l.split : null,
        webhookEvents: events.get(t.paymentId) ?? [],
      },
      labels
    );
  });
}
