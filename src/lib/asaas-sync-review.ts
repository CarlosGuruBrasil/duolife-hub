import { sql } from './pg';
import { parseJsonbField } from './json-safe';
import type { AsaasReconcileQuoteResult } from './asaas-sync';

/**
 * Registro de revisão das sincronizações com o Asaas.
 *
 * Antes e depois de cada reconciliação tiramos uma "foto" do estado local da cotação
 * (cotação, ordem de pagamento, parcelas e venda). Se a foto mudou, gravamos o antes/depois
 * em `asaas_sync_reviews` para um desenvolvedor revisar caso a caso. Este módulo só lê e
 * grava a tabela de revisão — nunca envia e-mail, aviso ou cobrança.
 */

export type AsaasSyncSource = 'lote' | 'lote_pendencias' | 'manual_admin' | 'manual_portal';

export interface AsaasSyncSnapshot {
  cotacao: {
    status: string;
    premio_final: string | null;
    client_name: string | null;
    checkoutId: unknown;
    externalInstallmentId: unknown;
    linkBoleto: unknown;
    dataVencimento: unknown;
  } | null;
  order: Record<string, unknown> | null;
  installments: Array<Record<string, unknown>>;
  sale: Record<string, unknown> | null;
}

const EMPTY_SNAPSHOT: AsaasSyncSnapshot = { cotacao: null, order: null, installments: [], sale: null };

export interface AsaasSyncChange {
  path: string;
  before: unknown;
  after: unknown;
}

function asJson<T>(value: unknown, fallback: T): T {
  if (value && typeof value === 'object') return value as T;
  if (typeof value === 'string' && value.trim()) {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

const toText = (v: unknown) => (v === null || v === undefined ? null : String(v));

export async function takeAsaasSyncSnapshot(cotacaoId: string): Promise<AsaasSyncSnapshot> {
  const [cotacao] = await sql<Array<{ status: string; premio_final: unknown; client_name: string | null; client_data: unknown }>>`
    SELECT status, premio_final, client_name, client_data FROM cotacoes WHERE id = ${cotacaoId} LIMIT 1
  `;

  const [order] = await sql<Array<Record<string, unknown>>>`
    SELECT id, status, external_payment_id, external_installment_id, billing_type,
           amount_total::text AS amount_total, installment_count, paid_installments,
           paid_amount::text AS paid_amount, due_date::text AS due_date
    FROM payment_orders
    WHERE cotacao_id = ${cotacaoId}
    ORDER BY created_at DESC
    LIMIT 1
  `;

  const installments = await sql<Array<Record<string, unknown>>>`
    SELECT external_payment_id, external_installment_id, installment_number, status,
           amount::text AS amount, due_date::text AS due_date, paid_at::text AS paid_at
    FROM payment_installments
    WHERE cotacao_id = ${cotacaoId}
    ORDER BY installment_number ASC, external_payment_id ASC
  `;

  const [sale] = await sql<Array<Record<string, unknown>>>`
    SELECT id, status, policy_number, premio_total::text AS premio_total
    FROM sales
    WHERE cotacao_id = ${cotacaoId}
    ORDER BY created_at DESC
    LIMIT 1
  `;

  const cd = cotacao ? parseJsonbField<Record<string, unknown>>(cotacao.client_data) : {};

  return {
    cotacao: cotacao
      ? {
          status: cotacao.status,
          premio_final: toText(cotacao.premio_final),
          client_name: cotacao.client_name,
          checkoutId: cd.checkoutId ?? null,
          externalInstallmentId: cd.externalInstallmentId ?? null,
          linkBoleto: cd.linkBoleto ?? null,
          dataVencimento: cd.dataVencimento ?? null,
        }
      : null,
    order: order ? { ...order } : null,
    installments: installments.map((i) => ({ ...i })),
    sale: sale ? { ...sale } : null,
  };
}

function flattenSnapshot(snap: AsaasSyncSnapshot): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const put = (prefix: string, obj: Record<string, unknown> | null) => {
    if (!obj) {
      out.set(prefix, null);
      return;
    }
    for (const [k, v] of Object.entries(obj)) {
      if (k === 'client_name') continue;
      out.set(`${prefix}.${k}`, v ?? null);
    }
  };

  put('cotacao', snap.cotacao as Record<string, unknown> | null);
  put('ordem', snap.order);
  put('venda', snap.sale);
  for (const inst of snap.installments) {
    const key = String(inst.external_payment_id ?? inst.installment_number ?? '?');
    const label = `parcela[${inst.installment_number ?? '?'}:${key}]`;
    put(label, inst);
  }
  return out;
}

export function diffAsaasSyncSnapshots(before: AsaasSyncSnapshot, after: AsaasSyncSnapshot): AsaasSyncChange[] {
  const a = flattenSnapshot(before);
  const b = flattenSnapshot(after);
  const keys = new Set([...a.keys(), ...b.keys()]);
  const changes: AsaasSyncChange[] = [];

  for (const key of keys) {
    const va = a.has(key) ? a.get(key) : undefined;
    const vb = b.has(key) ? b.get(key) : undefined;
    if (JSON.stringify(va ?? null) !== JSON.stringify(vb ?? null)) {
      changes.push({ path: key, before: va ?? null, after: vb ?? null });
    }
  }

  // Um objeto que deixou de existir aparece como "prefixo = null"; evita duplicar com os campos.
  return changes
    .filter((c) => !(c.path.includes('.') === false && changes.some((o) => o.path.startsWith(`${c.path}.`))))
    .sort((x, y) => x.path.localeCompare(y.path));
}

export async function recordAsaasSyncReviewIfChanged(input: {
  cotacaoId: string;
  before: AsaasSyncSnapshot;
  after: AsaasSyncSnapshot;
  source: AsaasSyncSource;
  runId: string | null;
  triggeredBy: string | null;
  result: AsaasReconcileQuoteResult;
}): Promise<{ changed: boolean; reviewId: string | null }> {
  const changes = diffAsaasSyncSnapshots(input.before, input.after);
  if (changes.length === 0) return { changed: false, reviewId: null };

  const { details: _ignored, ...resultSummary } = input.result as AsaasReconcileQuoteResult & { details?: unknown };

  const [row] = await sql<Array<{ id: string }>>`
    INSERT INTO asaas_sync_reviews (
      cotacao_id, client_name, source, run_id, triggered_by,
      status_before, status_after, changes, snapshot_before, snapshot_after, result
    ) VALUES (
      ${input.cotacaoId},
      ${input.after.cotacao?.client_name ?? input.before.cotacao?.client_name ?? null},
      ${input.source},
      ${input.runId},
      ${input.triggeredBy},
      ${input.before.cotacao?.status ?? null},
      ${input.after.cotacao?.status ?? null},
      ${JSON.stringify(changes)}::jsonb,
      ${JSON.stringify(input.before)}::jsonb,
      ${JSON.stringify(input.after)}::jsonb,
      ${JSON.stringify(resultSummary)}::jsonb
    )
    RETURNING id
  `;

  return { changed: true, reviewId: row?.id ?? null };
}

export interface AsaasSyncReviewRow {
  id: string;
  cotacao_id: string;
  client_name: string | null;
  source: AsaasSyncSource;
  run_id: string | null;
  triggered_by: string | null;
  status_before: string | null;
  status_after: string | null;
  changes: AsaasSyncChange[];
  snapshot_before: AsaasSyncSnapshot;
  snapshot_after: AsaasSyncSnapshot;
  result: Record<string, unknown>;
  created_at: string;
  reviewed_at: string | null;
  reviewed_by: string | null;
  review_outcome: 'ok' | 'problema' | null;
  review_note: string | null;
}

export async function listAsaasSyncReviews(params: {
  status: 'pendente' | 'revisado' | 'todos';
  source?: string | null;
  runId?: string | null;
  search?: string | null;
  page: number;
  pageSize: number;
}): Promise<{ items: AsaasSyncReviewRow[]; total: number; pendingTotal: number }> {
  const offset = (params.page - 1) * params.pageSize;
  const search = params.search?.trim() ? `%${params.search.trim()}%` : null;

  const where = sql`
    WHERE 1 = 1
    ${params.status === 'pendente' ? sql`AND reviewed_at IS NULL` : sql``}
    ${params.status === 'revisado' ? sql`AND reviewed_at IS NOT NULL` : sql``}
    ${params.source ? sql`AND source = ${params.source}` : sql``}
    ${params.runId ? sql`AND run_id = ${params.runId}` : sql``}
    ${search ? sql`AND (client_name ILIKE ${search} OR cotacao_id ILIKE ${search})` : sql``}
  `;

  const items = await sql<AsaasSyncReviewRow[]>`
    SELECT id, cotacao_id, client_name, source, run_id, triggered_by, status_before, status_after,
           changes, snapshot_before, snapshot_after, result,
           created_at::text AS created_at, reviewed_at::text AS reviewed_at,
           reviewed_by, review_outcome, review_note
    FROM asaas_sync_reviews
    ${where}
    ORDER BY created_at DESC
    LIMIT ${params.pageSize} OFFSET ${offset}
  `;

  const [{ total }] = await sql<Array<{ total: number }>>`
    SELECT COUNT(*)::int AS total FROM asaas_sync_reviews ${where}
  `;
  const [{ pending }] = await sql<Array<{ pending: number }>>`
    SELECT COUNT(*)::int AS pending FROM asaas_sync_reviews WHERE reviewed_at IS NULL
  `;

  return {
    items: items.map((r) => ({
      ...r,
      changes: asJson<AsaasSyncChange[]>(r.changes, []),
      snapshot_before: asJson<AsaasSyncSnapshot>(r.snapshot_before, EMPTY_SNAPSHOT),
      snapshot_after: asJson<AsaasSyncSnapshot>(r.snapshot_after, EMPTY_SNAPSHOT),
      result: asJson<Record<string, unknown>>(r.result, {}),
    })),
    total,
    pendingTotal: pending,
  };
}

export async function setAsaasSyncReviewStatus(input: {
  id: string;
  reviewed: boolean;
  outcome?: 'ok' | 'problema' | null;
  note?: string | null;
  reviewer: string;
}): Promise<boolean> {
  const rows = input.reviewed
    ? await sql`
        UPDATE asaas_sync_reviews
        SET reviewed_at = NOW(),
            reviewed_by = ${input.reviewer},
            review_outcome = ${input.outcome ?? 'ok'},
            review_note = ${input.note ?? null}
        WHERE id = ${input.id}
        RETURNING id
      `
    : await sql`
        UPDATE asaas_sync_reviews
        SET reviewed_at = NULL, reviewed_by = NULL, review_outcome = NULL, review_note = NULL
        WHERE id = ${input.id}
        RETURNING id
      `;
  return rows.length > 0;
}
