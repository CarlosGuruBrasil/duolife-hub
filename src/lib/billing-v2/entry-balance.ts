/**
 * Arquitetura v2 — Boleto parcelado: ENTRADA avulsa + PARCELAMENTO DO SALDO.
 *
 * Fluxo:
 *  1. Na contratação: grava o cronograma completo (payment_schedule_items) e cria no Asaas
 *     SOMENTE a cobrança avulsa da entrada (daysAfterDueDateToRegistrationCancellation = 2).
 *  2. Na confirmação efetiva do pagamento da entrada (webhook/conciliação): cria uma única vez o
 *     parcelamento do saldo (daysAfterDueDateToRegistrationCancellation = 20), vinculando os IDs às
 *     parcelas previstas e preservando os vencimentos originais.
 *
 * Idempotência e concorrência:
 *  - payment_orders.cotacao_id é único: a ordem é reservada no banco ANTES da chamada ao Asaas.
 *  - billing_balance_issuances (PK = ordem) funciona como trava lógica com lease (locked_until).
 *  - Resultado incerto (timeout/5xx) nunca é repetido às cegas: a próxima tentativa concilia primeiro
 *    pelas cobranças com externalReference = cotação.
 */
import { sql } from '../pg';
import { parseJsonbField } from '../json-safe';
import { logger } from '../logger';
import {
  getAsaasPayment,
  listAsaasInstallmentPayments,
  listAsaasPaymentsByExternalReference,
  updateAsaasPayment,
  type AsaasCharge,
} from '../asaas-charges';
import { createAsaasPayment, type AsaasCreateResult } from './asaas-client';
import { buildBoletoEntryBalanceSchedule, sumScheduleCents, toCents, type ScheduleItem } from './schedule';
import {
  BALANCE_REGISTRATION_CANCELLATION_DAYS,
  BILLING_MODELS,
  ENTRY_REGISTRATION_CANCELLATION_DAYS,
  entryPaymentDeadline,
  isPaidWithinDeadline,
  type CommercialTerms,
} from './rules';
import { recordFinancialOccurrence } from './support';
import { buildInstallmentDescription, relabelInstallmentCharges } from '../billing-description';
import { buildSplitForCharge, type BuildSplitResult } from '../split/builder';
import { createPaymentWithSplit, isSilentSplitReason } from '../split/create-with-split';
import { isSplitEnabled } from '../split/config';

export interface CreateEntryParams {
  cotacao: { id: string; client_id: string | null; partner_id: string; product_id: string; corretora_id?: string | null };
  clientData: Record<string, any>;
  customerId: string;
  terms: CommercialTerms;
  entryDueDate: string;
  description: string;
  /** Valor à vista do plano (premio_final da cotação permanece o valor comercial calculado). */
  premioFinal: number;
  /** Plano e total de parcelas do contrato, para o split da entrada (sem isto a entrada sai sem split). */
  splitContext?: { planCode: string | null; installments: number };
}

export interface CreateEntryResult {
  ok: boolean;
  checkoutId?: string;
  linkBoleto?: string;
  dueDate?: string;
  alreadyExisted?: boolean;
  pendingReconciliation?: boolean;
  error?: string;
}

const RECLAIMABLE_ORDER_STATUSES = ['creation_failed', 'creation_unknown'];
const CREATING_LEASE_MINUTES = 3;

function isEntryCandidate(charge: AsaasCharge, entryAmount: number): boolean {
  return (
    !charge.deleted &&
    !charge.installment &&
    String(charge.billingType).toUpperCase() === 'BOLETO' &&
    toCents(charge.value) === toCents(entryAmount)
  );
}

/** Reserva/obtém a ordem v2 da cotação. Retorna null se já houver outra criação em andamento. */
async function reserveOrder(params: CreateEntryParams, schedule: ScheduleItem[]) {
  return await sql.begin(async (tx) => {
    const inserted = await tx<{ id: string }[]>`
      INSERT INTO payment_orders (
        cotacao_id, client_id, partner_id, product_id, provider, provider_customer_id,
        billing_type, billing_model, status, amount_total, installment_count, due_date, description,
        raw_payload, updated_at
      ) VALUES (
        ${params.cotacao.id}, ${params.cotacao.client_id || null}, ${params.cotacao.partner_id},
        ${params.cotacao.product_id}, 'asaas', ${params.customerId}, 'BOLETO',
        ${BILLING_MODELS.BOLETO_ENTRY_BALANCE_V2}, 'creating', ${params.terms.contractTotal},
        ${params.terms.totalPayments}, ${params.entryDueDate}, ${params.description},
        ${JSON.stringify({ billingV2: { schedule } })}::jsonb, NOW()
      )
      ON CONFLICT (cotacao_id) DO NOTHING
      RETURNING id
    `;

    let orderId: string;
    let previousStatus: string | null = null;

    if (inserted[0]) {
      orderId = inserted[0].id;
    } else {
      const [existing] = await tx<{ id: string; status: string; billing_model: string; updated_at: Date }[]>`
        SELECT id, status, billing_model, updated_at FROM payment_orders
        WHERE cotacao_id = ${params.cotacao.id}
        FOR UPDATE
      `;
      if (!existing) return { kind: 'busy' as const };
      if (existing.billing_model !== BILLING_MODELS.BOLETO_ENTRY_BALANCE_V2) {
        return { kind: 'other_model' as const, orderId: existing.id };
      }
      const leaseExpired =
        existing.status === 'creating' &&
        Date.now() - new Date(existing.updated_at).getTime() > CREATING_LEASE_MINUTES * 60_000;
      if (!RECLAIMABLE_ORDER_STATUSES.includes(existing.status) && !leaseExpired) {
        return { kind: existing.status === 'creating' ? ('busy' as const) : ('exists' as const), orderId: existing.id };
      }
      previousStatus = leaseExpired ? 'creation_unknown' : existing.status;
      orderId = existing.id;
      await tx`UPDATE payment_orders SET status = 'creating', updated_at = NOW() WHERE id = ${orderId}`;
    }

    for (const item of schedule) {
      await tx`
        INSERT INTO payment_schedule_items (payment_order_id, cotacao_id, sequence, role, amount, due_date)
        VALUES (${orderId}, ${params.cotacao.id}, ${item.sequence}, ${item.role}, ${item.amount}, ${item.dueDate})
        ON CONFLICT (payment_order_id, sequence) DO NOTHING
      `;
    }
    await tx`
      INSERT INTO billing_balance_issuances (payment_order_id, cotacao_id, status)
      VALUES (${orderId}, ${params.cotacao.id}, 'awaiting_entry')
      ON CONFLICT (payment_order_id) DO NOTHING
    `;
    return { kind: 'reserved' as const, orderId, previousStatus };
  });
}

async function persistEntryCharge(orderId: string, params: CreateEntryParams, entry: ScheduleItem, charge: Record<string, any>) {
  const linkBoleto = charge.bankSlipUrl || charge.invoiceUrl || null;
  await sql.begin(async (tx) => {
    const [inst] = await tx<{ id: string }[]>`
      INSERT INTO payment_installments (
        payment_order_id, cotacao_id, client_id, provider, external_payment_id, external_installment_id,
        installment_number, status, billing_type, amount, net_amount, due_date, invoice_url, bank_slip_url,
        billing_role, raw_payload, updated_at
      ) VALUES (
        ${orderId}, ${params.cotacao.id}, ${params.cotacao.client_id || null}, 'asaas', ${charge.id}, NULL,
        1, ${String(charge.status || 'PENDING').toLowerCase()}, 'BOLETO', ${Number(charge.value) || entry.amount},
        ${Number(charge.netValue) || null}, ${charge.dueDate || entry.dueDate}, ${charge.invoiceUrl || null},
        ${charge.bankSlipUrl || null}, 'entry', ${JSON.stringify(charge)}::jsonb, NOW()
      )
      ON CONFLICT (provider, external_payment_id) DO UPDATE SET updated_at = NOW()
      RETURNING id
    `;
    await tx`
      UPDATE payment_schedule_items
      SET status = 'issued', payment_installment_id = ${inst.id}, external_payment_id = ${charge.id},
          asaas_due_date = ${charge.dueDate || entry.dueDate}, updated_at = NOW()
      WHERE payment_order_id = ${orderId} AND sequence = 1
    `;
    await tx`
      UPDATE payment_orders
      SET status = ${String(charge.status || 'PENDING').toLowerCase()}, external_payment_id = ${charge.id},
          invoice_url = ${charge.invoiceUrl || null}, bank_slip_url = ${charge.bankSlipUrl || null},
          updated_at = NOW()
      WHERE id = ${orderId}
    `;

    const cd = { ...params.clientData };
    cd.checkoutId = charge.id;
    cd.linkBoleto = linkBoleto;
    cd.invoiceUrl = charge.invoiceUrl || linkBoleto;
    cd.billingType = 'BOLETO';
    cd.formaPagamento = 'BOLETO';
    cd.dataVencimento = entry.dueDate;
    cd.paymentOrderId = orderId;
    cd.externalInstallmentId = null;
    cd.billingModel = BILLING_MODELS.BOLETO_ENTRY_BALANCE_V2;
    await tx`
      UPDATE cotacoes
      SET status = CASE WHEN status IN ('aprovada', 'emitida') THEN status ELSE 'pagamento_gerado' END,
          premio_final = ${params.premioFinal},
          client_data = ${JSON.stringify(cd)}::text::jsonb,
          updated_at = NOW()
      WHERE id = ${params.cotacao.id}
    `;
  });
  return linkBoleto as string | null;
}

/**
 * Cria a contratação boleto parcelado v2: cronograma completo interno + somente a entrada no Asaas.
 */
export async function createBoletoEntryForQuote(params: CreateEntryParams): Promise<CreateEntryResult> {
  const schedule = buildBoletoEntryBalanceSchedule({
    contractTotal: params.terms.contractTotal,
    installmentValue: params.terms.installmentValue,
    totalPayments: params.terms.totalPayments,
    entryDueDate: params.entryDueDate,
  });
  if (sumScheduleCents(schedule) !== toCents(params.terms.contractTotal)) {
    return { ok: false, error: 'Cronograma financeiro inconsistente com o total do contrato.' };
  }
  const entry = schedule[0];

  const reservation = await reserveOrder(params, schedule);
  if (reservation.kind === 'busy') {
    return { ok: false, error: 'Já existe uma emissão de cobrança em andamento para esta cotação.' };
  }
  if (reservation.kind === 'other_model' || reservation.kind === 'exists') {
    const [order] = await sql<any[]>`
      SELECT external_payment_id, invoice_url, bank_slip_url, due_date::text AS due_date
      FROM payment_orders WHERE id = ${reservation.orderId}
    `;
    return {
      ok: Boolean(order?.external_payment_id),
      alreadyExisted: true,
      checkoutId: order?.external_payment_id || undefined,
      linkBoleto: order?.bank_slip_url || order?.invoice_url || undefined,
      dueDate: order?.due_date || undefined,
      error: order?.external_payment_id ? undefined : 'Já existe uma ordem de pagamento para esta cotação.',
    };
  }

  const orderId = reservation.orderId;

  // Retomada após resultado incerto: concilia antes de criar outra cobrança.
  if (reservation.previousStatus === 'creation_unknown') {
    const lookup = await listAsaasPaymentsByExternalReference(params.cotacao.id);
    if (!lookup.ok) {
      await sql`UPDATE payment_orders SET status = 'creation_unknown', updated_at = NOW() WHERE id = ${orderId}`;
      return { ok: false, pendingReconciliation: true, error: 'Não foi possível conciliar a entrada com o Asaas; tente novamente.' };
    }
    const candidates = lookup.charges.filter((c) => isEntryCandidate(c, entry.amount));
    if (candidates.length > 1) {
      await sql`UPDATE payment_orders SET status = 'creation_unknown', updated_at = NOW() WHERE id = ${orderId}`;
      await recordFinancialOccurrence({
        type: 'saldo_divergencia_conciliacao',
        dedupKey: `entry_multiple_candidates:${orderId}`,
        cotacaoId: params.cotacao.id,
        paymentOrderId: orderId,
        severity: 'critical',
        details: { candidates: candidates.map((c) => c.id) },
      });
      return { ok: false, pendingReconciliation: true, error: 'Mais de uma cobrança de entrada encontrada no Asaas; encaminhado para análise.' };
    }
    if (candidates.length === 1) {
      const adopted = candidates[0];
      const link = await persistEntryCharge(orderId, params, entry, adopted as unknown as Record<string, any>);
      logger.info({ cotacaoId: params.cotacao.id, paymentId: adopted.id }, 'billing_v2.entry.adopted_after_unknown');
      return { ok: true, checkoutId: adopted.id, linkBoleto: link || undefined, dueDate: entry.dueDate, alreadyExisted: true };
    }
  }

  const payload = {
    customer: params.customerId,
    billingType: 'BOLETO',
    value: entry.amount,
    dueDate: entry.dueDate,
    description: buildInstallmentDescription(params.description, 1, schedule.length),
    externalReference: params.cotacao.id,
    daysAfterDueDateToRegistrationCancellation: ENTRY_REGISTRATION_CANCELLATION_DAYS,
  };

  // Split: desligado (ou sem contexto) mantém a chamada original, sem nenhuma mudança no payload.
  const splitDecision: BuildSplitResult = params.splitContext
    ? await buildSplitForCharge({
        cotacao: {
          id: params.cotacao.id,
          product_id: params.cotacao.product_id,
          corretora_id: params.cotacao.corretora_id ?? null,
          partner_id: params.cotacao.partner_id,
        },
        clientData: params.clientData,
        planCode: params.splitContext.planCode,
        installments: params.splitContext.installments,
        chargeAmount: entry.amount,
        billingType: 'BOLETO',
      })
    : { apply: false, reason: 'desligado' };
  const result: AsaasCreateResult =
    splitDecision.apply || !isSilentSplitReason(splitDecision.reason)
      ? await createPaymentWithSplit(payload, splitDecision, { cotacaoId: params.cotacao.id, billingRole: 'entry' })
      : await createAsaasPayment(payload);

  if (result.kind === 'rejected') {
    await sql`
      UPDATE payment_orders
      SET status = 'creation_failed', raw_payload = raw_payload || ${JSON.stringify({ lastError: result.error, lastRequest: payload })}::jsonb, updated_at = NOW()
      WHERE id = ${orderId}
    `;
    return { ok: false, error: `Asaas recusou a criação da entrada: ${result.error}` };
  }
  if (result.kind === 'unknown') {
    await sql`
      UPDATE payment_orders
      SET status = 'creation_unknown', raw_payload = raw_payload || ${JSON.stringify({ lastError: result.error, lastRequest: payload })}::jsonb, updated_at = NOW()
      WHERE id = ${orderId}
    `;
    return {
      ok: false,
      pendingReconciliation: true,
      error: 'Resposta do Asaas inconclusiva ao criar a entrada. A operação será conciliada antes de nova tentativa.',
    };
  }

  const link = await persistEntryCharge(orderId, params, entry, result.body);
  logger.info({ cotacaoId: params.cotacao.id, paymentId: result.body.id, orderId }, 'billing_v2.entry.created');
  return { ok: true, checkoutId: result.body.id, linkBoleto: link || undefined, dueDate: entry.dueDate };
}

// =============================================================================================
// Emissão do saldo (após confirmação da entrada)
// =============================================================================================

export interface IssueBalanceResult {
  ok: boolean;
  status: 'issued' | 'already_issued' | 'in_progress' | 'not_eligible' | 'failed' | 'unknown' | 'needs_review';
  externalInstallmentId?: string;
  error?: string;
}

const ISSUANCE_LEASE_MINUTES = 5;
const MAX_REJECTED_ATTEMPTS = 3;

interface ClaimedIssuance {
  payment_order_id: string;
  cotacao_id: string;
  previous_status: string;
  attempts: number;
}

async function claimIssuance(orderId: string, entryEffectiveDate: string | null): Promise<ClaimedIssuance | null> {
  const rows = await sql<ClaimedIssuance[]>`
    WITH prev AS (
      SELECT payment_order_id, status AS previous_status FROM billing_balance_issuances
      WHERE payment_order_id = ${orderId}
      FOR UPDATE
    )
    UPDATE billing_balance_issuances b
    SET status = 'issuing',
        attempts = b.attempts + 1,
        locked_until = NOW() + make_interval(mins => ${ISSUANCE_LEASE_MINUTES}),
        requested_at = COALESCE(b.requested_at, NOW()),
        entry_paid_at = COALESCE(b.entry_paid_at, NOW()),
        entry_effective_date = COALESCE(b.entry_effective_date, ${entryEffectiveDate}::date),
        updated_at = NOW()
    FROM prev
    WHERE b.payment_order_id = prev.payment_order_id
      AND (
        b.status IN ('awaiting_entry', 'failed', 'unknown')
        OR (b.status = 'issuing' AND b.locked_until < NOW())
      )
    RETURNING b.payment_order_id, b.cotacao_id,
      CASE WHEN prev.previous_status = 'issuing' THEN 'unknown' ELSE prev.previous_status END AS previous_status,
      b.attempts
  `;
  return rows[0] || null;
}

/**
 * Split do parcelamento do saldo. Com a chave geral desligada não consulta nada (nem a cotação).
 * A distribuição vem da tabela congelada na cotação; o total de parcelas é o do cronograma (entrada + saldo).
 */
async function decideBalanceSplit(cotacaoId: string, parcelAmount: number, totalInstallments: number): Promise<BuildSplitResult> {
  if (!(await isSplitEnabled())) return { apply: false, reason: 'desligado' };
  const [cotacao] = await sql<
    { id: string; product_id: string; partner_id: string | null; corretora_id: string | null; client_data: unknown }[]
  >`SELECT id, product_id, partner_id, corretora_id, client_data FROM cotacoes WHERE id = ${cotacaoId}`;
  if (!cotacao) return { apply: false, reason: 'sem_snapshot' };
  const clientData = parseJsonbField<Record<string, any>>(cotacao.client_data);
  return buildSplitForCharge({
    cotacao,
    clientData,
    planCode: clientData.tipo || clientData.tipoDePlano || clientData.nomePlano || clientData.plano || null,
    installments: totalInstallments,
    chargeAmount: parcelAmount,
    billingType: 'BOLETO',
  });
}

async function setIssuanceStatus(orderId: string, status: string, extra: { error?: string; request?: unknown; response?: unknown } = {}) {
  await sql`
    UPDATE billing_balance_issuances
    SET status = ${status},
        locked_until = NULL,
        last_error = ${extra.error ?? null},
        last_request = COALESCE(${extra.request ? JSON.stringify(extra.request) : null}::jsonb, last_request),
        last_response = COALESCE(${extra.response ? JSON.stringify(extra.response) : null}::jsonb, last_response),
        updated_at = NOW()
    WHERE payment_order_id = ${orderId}
  `;
}

/** Agrupa cobranças de parcelamento (installment) não removidas, por id de parcelamento. */
export function groupBalanceCandidates(charges: AsaasCharge[]): Map<string, AsaasCharge[]> {
  const groups = new Map<string, AsaasCharge[]>();
  for (const c of charges) {
    if (c.deleted || !c.installment || String(c.billingType).toUpperCase() !== 'BOLETO') continue;
    const list = groups.get(c.installment) || [];
    list.push(c);
    groups.set(c.installment, list);
  }
  return groups;
}

async function linkBalanceCharges(
  order: { id: string; cotacao_id: string; client_id: string | null; description?: string | null },
  installmentGroupId: string,
  charges: AsaasCharge[],
  schedule: Array<{ sequence: number; amount: string | number; due_date: string }>
): Promise<IssueBalanceResult> {
  const balanceItems = schedule.filter((s) => s.sequence > 1).sort((a, b) => a.sequence - b.sequence);
  const sorted = [...charges].sort((a, b) => {
    const na = a.installmentNumber ?? 0;
    const nb = b.installmentNumber ?? 0;
    if (na !== nb) return na - nb;
    return String(a.dueDate).localeCompare(String(b.dueDate));
  });

  if (sorted.length !== balanceItems.length) {
    await setIssuanceStatus(order.id, 'needs_review', {
      error: `Parcelamento ${installmentGroupId} possui ${sorted.length} cobranças; esperado ${balanceItems.length}.`,
    });
    await recordFinancialOccurrence({
      type: 'saldo_divergencia_conciliacao',
      dedupKey: `balance_count_mismatch:${order.id}:${installmentGroupId}`,
      cotacaoId: order.cotacao_id,
      paymentOrderId: order.id,
      severity: 'critical',
      details: { installmentGroupId, found: sorted.length, expected: balanceItems.length },
    });
    return { ok: false, status: 'needs_review', externalInstallmentId: installmentGroupId, error: 'Quantidade de parcelas divergente.' };
  }

  await sql.begin(async (tx) => {
    for (let i = 0; i < sorted.length; i++) {
      const ch = sorted[i];
      const item = balanceItems[i];
      const [inst] = await tx<{ id: string }[]>`
        INSERT INTO payment_installments (
          payment_order_id, cotacao_id, client_id, provider, external_payment_id, external_installment_id,
          installment_number, status, billing_type, amount, net_amount, due_date, invoice_url, bank_slip_url,
          billing_role, raw_payload, updated_at
        ) VALUES (
          ${order.id}, ${order.cotacao_id}, ${order.client_id || null}, 'asaas', ${ch.id}, ${installmentGroupId},
          ${item.sequence}, ${String(ch.status || 'PENDING').toLowerCase()}, 'BOLETO', ${ch.value || Number(item.amount)},
          ${ch.netValue}, ${ch.dueDate || item.due_date}, ${ch.invoiceUrl}, ${ch.bankSlipUrl}, 'balance',
          ${JSON.stringify(ch)}::jsonb, NOW()
        )
        ON CONFLICT (provider, external_payment_id) DO UPDATE
          SET installment_number = EXCLUDED.installment_number,
              billing_role = 'balance',
              external_installment_id = EXCLUDED.external_installment_id,
              updated_at = NOW()
        RETURNING id
      `;
      await tx`
        UPDATE payment_schedule_items
        SET status = 'issued', payment_installment_id = ${inst.id}, external_payment_id = ${ch.id},
            asaas_due_date = ${ch.dueDate}, updated_at = NOW()
        WHERE payment_order_id = ${order.id} AND sequence = ${item.sequence}
      `;
    }
    await tx`
      UPDATE payment_orders SET balance_external_installment_id = ${installmentGroupId}, updated_at = NOW()
      WHERE id = ${order.id}
    `;
    await tx`
      UPDATE billing_balance_issuances
      SET status = 'issued', external_installment_id = ${installmentGroupId}, issued_at = NOW(),
          locked_until = NULL, last_error = NULL, updated_at = NOW()
      WHERE payment_order_id = ${order.id}
    `;
  });

  // Alinha vencimentos ao cronograma contratual (o Asaas calcula meses a partir da 1ª parcela do
  // saldo; a DuoLife calcula sempre a partir do vencimento da entrada, sem acumular deslocamentos).
  for (let i = 0; i < sorted.length; i++) {
    const ch = sorted[i];
    const expected = String(balanceItems[i].due_date).slice(0, 10);
    if (ch.dueDate && ch.dueDate.slice(0, 10) !== expected) {
      const upd = await updateAsaasPayment(ch.id, { dueDate: expected });
      if (upd.ok) {
        await sql`
          UPDATE payment_installments SET due_date = ${expected}, updated_at = NOW()
          WHERE provider = 'asaas' AND external_payment_id = ${ch.id}
        `;
        await sql`
          UPDATE payment_schedule_items SET asaas_due_date = ${expected}, updated_at = NOW()
          WHERE external_payment_id = ${ch.id}
        `;
      } else {
        await recordFinancialOccurrence({
          type: 'saldo_vencimento_divergente',
          dedupKey: `balance_due_mismatch:${ch.id}`,
          cotacaoId: order.cotacao_id,
          paymentOrderId: order.id,
          externalPaymentId: ch.id,
          details: { asaasDueDate: ch.dueDate, contractualDueDate: expected, error: upd.error },
        });
      }
    }
  }

  // Descrição com a numeração do contrato: o Asaas numera o parcelamento do saldo a partir de 1,
  // mas para o cliente o saldo vai da parcela 2 até a última.
  if (order.description) {
    const relabel = await relabelInstallmentCharges({
      charges: sorted.map((ch) => ({ id: ch.id, installmentNumber: ch.installmentNumber })),
      base: order.description,
      totalInstallments: schedule.length,
      firstNumber: 2,
      update: (paymentId, description) => updateAsaasPayment(paymentId, { description }),
    });
    if (relabel.failed.length > 0) {
      logger.warn({ orderId: order.id, failed: relabel.failed }, 'billing_v2.balance.relabel_failed');
    }
  }

  return { ok: true, status: 'issued', externalInstallmentId: installmentGroupId };
}

/**
 * Emite (uma única vez) o parcelamento do saldo de uma ordem boleto_entry_balance_v2 cuja entrada
 * já foi confirmada. Seguro para chamadas repetidas e concorrentes (webhooks duplicados, cron, sync).
 */
export async function issueBalanceForOrder(
  orderId: string,
  opts: { entryEffectiveDate?: string | null } = {}
): Promise<IssueBalanceResult> {
  const [order] = await sql<Array<{
    id: string; cotacao_id: string; client_id: string | null; billing_model: string;
    provider_customer_id: string | null; description: string | null;
  }>>`
    SELECT id, cotacao_id, client_id, billing_model, provider_customer_id, description
    FROM payment_orders WHERE id = ${orderId}
  `;
  if (!order || order.billing_model !== BILLING_MODELS.BOLETO_ENTRY_BALANCE_V2) {
    return { ok: false, status: 'not_eligible', error: 'Ordem não pertence ao modelo entrada + saldo.' };
  }

  // Pré-condição: entrada efetivamente paga (consultada no banco, nunca presumida).
  const [entry] = await sql<{ status: string; external_payment_id: string; effective_payment_date: string | null }[]>`
    SELECT status, external_payment_id, effective_payment_date::text AS effective_payment_date
    FROM payment_installments
    WHERE payment_order_id = ${orderId} AND billing_role = 'entry'
    LIMIT 1
  `;
  if (!entry || !['received', 'confirmed', 'received_in_cash', 'paid'].includes(String(entry.status).toLowerCase())) {
    return { ok: false, status: 'not_eligible', error: 'Entrada ainda não confirmada como paga.' };
  }

  const [quote] = await sql<{ status: string }[]>`SELECT status FROM cotacoes WHERE id = ${order.cotacao_id}`;
  if (!quote || quote.status === 'cancelada' || quote.status === 'recusada') {
    return { ok: false, status: 'not_eligible', error: 'Contrato cancelado: o saldo não é emitido automaticamente.' };
  }

  // A entrada precisa ter sido paga dentro do prazo (vencimento + 2 dias úteis), pela data efetiva.
  const [entryItem] = await sql<{ due_date: string }[]>`
    SELECT due_date::text AS due_date FROM payment_schedule_items WHERE payment_order_id = ${orderId} AND sequence = 1
  `;
  let effective = opts.entryEffectiveDate || entry.effective_payment_date;
  if (!effective && entry.external_payment_id) {
    const remote = await getAsaasPayment(entry.external_payment_id).catch(() => null);
    effective = remote?.ok && remote.charge?.paymentDate ? remote.charge.paymentDate.slice(0, 10) : null;
  }
  if (!entryItem || !effective || !isPaidWithinDeadline(effective, entryPaymentDeadline(entryItem.due_date))) {
    await sql`
      UPDATE billing_balance_issuances
      SET status = 'needs_review', last_error = ${effective ? 'entrada_paga_apos_prazo' : 'data_efetiva_indisponivel'}, updated_at = NOW()
      WHERE payment_order_id = ${orderId} AND status IN ('awaiting_entry', 'failed', 'unknown')
    `;
    await recordFinancialOccurrence({
      type: 'pagamento_entrada_apos_prazo',
      dedupKey: `entry_paid_late:${entry.external_payment_id}`,
      cotacaoId: order.cotacao_id,
      paymentOrderId: orderId,
      externalPaymentId: entry.external_payment_id,
      severity: 'critical',
      details: { effectivePaymentDate: effective, entryDueDate: entryItem?.due_date },
    });
    return { ok: false, status: 'needs_review', error: 'Entrada paga fora do prazo ou sem data efetiva: encaminhada para análise.' };
  }

  const claimed = await claimIssuance(orderId, opts.entryEffectiveDate || null);
  if (!claimed) {
    const [state] = await sql<{ status: string; external_installment_id: string | null }[]>`
      SELECT status, external_installment_id FROM billing_balance_issuances WHERE payment_order_id = ${orderId}
    `;
    if (state?.status === 'issued') return { ok: true, status: 'already_issued', externalInstallmentId: state.external_installment_id || undefined };
    if (state?.status === 'issuing') return { ok: false, status: 'in_progress' };
    return { ok: false, status: 'not_eligible', error: `Emissão do saldo em estado ${state?.status || 'inexistente'}.` };
  }

  const schedule = await sql<Array<{ sequence: number; amount: string; due_date: string }>>`
    SELECT sequence, amount, due_date::text AS due_date FROM payment_schedule_items
    WHERE payment_order_id = ${orderId} ORDER BY sequence ASC
  `;
  const balanceItems = schedule.filter((s) => s.sequence > 1);
  if (balanceItems.length === 0) {
    await setIssuanceStatus(orderId, 'needs_review', { error: 'Cronograma sem parcelas de saldo.' });
    return { ok: false, status: 'needs_review', error: 'Cronograma sem parcelas de saldo.' };
  }

  try {
    // 1. Conciliação prévia SEMPRE (barata e protege contra duplicidade em qualquer cenário).
    const lookup = await listAsaasPaymentsByExternalReference(order.cotacao_id);
    if (!lookup.ok) {
      await setIssuanceStatus(orderId, 'unknown', { error: lookup.error || 'Falha ao conciliar com o Asaas' });
      return { ok: false, status: 'unknown', error: lookup.error };
    }
    const groups = groupBalanceCandidates(lookup.charges);
    if (groups.size > 1) {
      await setIssuanceStatus(orderId, 'needs_review', { error: `Mais de um parcelamento encontrado: ${[...groups.keys()].join(', ')}` });
      await recordFinancialOccurrence({
        type: 'saldo_divergencia_conciliacao',
        dedupKey: `balance_multiple_groups:${orderId}`,
        cotacaoId: order.cotacao_id,
        paymentOrderId: orderId,
        severity: 'critical',
        details: { groups: [...groups.keys()] },
      });
      return { ok: false, status: 'needs_review', error: 'Mais de um parcelamento de saldo no Asaas.' };
    }
    if (groups.size === 1) {
      const [groupId, charges] = [...groups.entries()][0];
      logger.warn({ orderId, groupId }, 'billing_v2.balance.adopting_existing_installment');
      return await linkBalanceCharges(order, groupId, charges, schedule);
    }

    // 2. Criação do parcelamento do saldo.
    if (!order.provider_customer_id) {
      await setIssuanceStatus(orderId, 'needs_review', { error: 'Ordem sem cliente Asaas vinculado.' });
      return { ok: false, status: 'needs_review', error: 'Ordem sem cliente Asaas vinculado.' };
    }
    const first = balanceItems[0];
    const payload = {
      customer: order.provider_customer_id,
      billingType: 'BOLETO',
      dueDate: first.due_date,
      value: Number(first.amount),
      installmentCount: balanceItems.length,
      installmentValue: Number(first.amount),
      // Só a base: a numeração contratual (Parcela 2 de Y ...) é gravada em cada cobrança depois.
      description: order.description || 'Seguro',
      externalReference: order.cotacao_id,
      daysAfterDueDateToRegistrationCancellation: BALANCE_REGISTRATION_CANCELLATION_DAYS,
    };

    const splitDecision = await decideBalanceSplit(order.cotacao_id, Number(first.amount), schedule.length);
    const result =
      splitDecision.apply || !isSilentSplitReason(splitDecision.reason)
        ? await createPaymentWithSplit(payload, splitDecision, { cotacaoId: order.cotacao_id, billingRole: 'balance' })
        : await createAsaasPayment(payload);
    if (result.kind === 'unknown') {
      await setIssuanceStatus(orderId, 'unknown', { error: result.error, request: payload });
      return { ok: false, status: 'unknown', error: result.error };
    }
    if (result.kind === 'rejected') {
      const finalStatus = claimed.attempts >= MAX_REJECTED_ATTEMPTS ? 'needs_review' : 'failed';
      await setIssuanceStatus(orderId, finalStatus, { error: result.error, request: payload, response: result.body });
      if (finalStatus === 'needs_review') {
        await recordFinancialOccurrence({
          type: 'saldo_falha_emissao',
          dedupKey: `balance_rejected:${orderId}`,
          cotacaoId: order.cotacao_id,
          paymentOrderId: orderId,
          severity: 'critical',
          details: { error: result.error, attempts: claimed.attempts },
        });
      }
      return { ok: false, status: finalStatus === 'needs_review' ? 'needs_review' : 'failed', error: result.error };
    }

    const groupId: string | undefined = result.body.installment;
    if (!groupId) {
      await setIssuanceStatus(orderId, 'unknown', { error: 'Asaas não retornou o id do parcelamento', request: payload, response: result.body });
      return { ok: false, status: 'unknown', error: 'Resposta sem id de parcelamento.' };
    }
    const children = await listAsaasInstallmentPayments(groupId);
    if (!children.ok || children.charges.length === 0) {
      await setIssuanceStatus(orderId, 'unknown', { error: children.error || 'Parcelas não listadas', request: payload, response: result.body });
      return { ok: false, status: 'unknown', error: 'Parcelamento criado, mas parcelas não puderam ser listadas; será conciliado.' };
    }
    return await linkBalanceCharges(order, groupId, children.charges, schedule);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err, orderId }, 'billing_v2.balance.issue_failed');
    await setIssuanceStatus(orderId, 'unknown', { error: message });
    return { ok: false, status: 'unknown', error: message };
  }
}

/**
 * Recuperação periódica: reprocessa emissões de saldo pendentes cuja entrada já foi paga
 * (falhas temporárias não fazem a oportunidade se perder).
 */
export async function runBalanceIssuanceRecovery(options: { dryRun?: boolean; limit?: number } = {}) {
  const rows = await sql<{ payment_order_id: string; status: string }[]>`
    SELECT b.payment_order_id, b.status
    FROM billing_balance_issuances b
    JOIN payment_installments pi ON pi.payment_order_id = b.payment_order_id AND pi.billing_role = 'entry'
    WHERE (b.status IN ('awaiting_entry', 'failed', 'unknown') OR (b.status = 'issuing' AND b.locked_until < NOW()))
      AND LOWER(COALESCE(pi.status, '')) IN ('received', 'confirmed', 'received_in_cash', 'paid')
    ORDER BY b.updated_at ASC
    LIMIT ${options.limit ?? 50}
  `;
  const result = { candidates: rows.length, issued: 0, failed: 0, errors: [] as string[] };
  if (options.dryRun) return result;
  for (const row of rows) {
    const r = await issueBalanceForOrder(row.payment_order_id).catch((err) => ({
      ok: false,
      status: 'unknown' as const,
      error: err instanceof Error ? err.message : String(err),
    }));
    if (r.ok) result.issued++;
    else {
      result.failed++;
      if (r.error) result.errors.push(`${row.payment_order_id}: ${r.error}`);
    }
  }
  return result;
}
