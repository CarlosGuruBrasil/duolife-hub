import { sql } from './pg';
import { BILLING_MODELS } from './billing-v2/rules';
import { reconcileBillingV2Order } from './billing-v2/reconcile';
import { archiveFinancialRecords } from './billing-v2/support';
import { logger } from './logger';
import { parseJsonbField } from './json-safe';
import {
  listAsaasChargesForClient,
  getAsaasPayment,
  listAsaasInstallmentPayments,
  AsaasCharge,
  AsaasUnavailableError,
} from './asaas-charges';
import crypto from 'node:crypto';
import {
  takeAsaasSyncSnapshot,
  recordAsaasSyncReviewIfChanged,
  type AsaasSyncSource,
} from './asaas-sync-review';
import { ensureSaleForPaidQuote } from './insurance-ops';
import { dispatchDomainEvent } from './triggers/dispatcher';
import { generateAsaasPaymentForQuote } from './asaas-service';
import {
  DELETED_INSTALLMENT_STATUS,
  INACTIVE_INSTALLMENT_STATUSES,
  PAID_INSTALLMENT_STATUSES,
} from './installment-status';

const PAID_ASAAS_STATUSES = [
  'RECEIVED',
  'CONFIRMED',
  'RECEIVED_IN_CASH',
  'received',
  'confirmed',
  'received_in_cash',
];

export interface AsaasReconcileQuoteResult {
  ok: boolean;
  cotacaoId: string;
  clientName?: string;
  statusBefore: string;
  statusAfter: string;
  updated: boolean;
  paid: boolean;
  chargesFound: number;
  paidChargeId?: string | null;
  saleId?: string | null;
  anachronicPurged?: boolean;
  message?: string;
  error?: string;
  /** true quando o Asaas não respondeu de forma confiável — nada foi gravado para esta cotação. */
  asaasUnavailable?: boolean;
  /** true quando houve alteração real nos dados locais (registrada para revisão). */
  changed?: boolean;
  reviewId?: string | null;
}

export interface AsaasBatchReconcileOptions {
  limit?: number;
  onlyPending?: boolean;
  partnerId?: string;
  /** Ignorado: o lote nunca dispara notificações. Mantido por compatibilidade. */
  skipNotifications?: boolean;
  source?: AsaasSyncSource;
  triggeredBy?: string | null;
}

export interface AsaasBatchReconcileResult {
  runId: string;
  totalSelected: number;
  totalProcessed: number;
  changed: number;
  aborted: boolean;
  abortReason?: string;
  updatedToPaid: number;
  alreadyPaid: number;
  stillPending: number;
  errors: number;
  durationMs: number;
  details: AsaasReconcileQuoteResult[];
}

export interface AsaasSyncSummary {
  totalOrders: number;
  paidOrders: number;
  pendingOrders: number;
}

/**
 * Retorna contadores agregados de ordens de pagamento no sistema.
 */
export async function getAsaasSyncStatus(): Promise<AsaasSyncSummary> {
  const [row] = await sql<Array<{ total_orders: number; paid_orders: number; pending_orders: number }>>`
    SELECT
      COUNT(*)::int AS total_orders,
      COUNT(*) FILTER (WHERE status IN ('paid', 'confirmed', 'received'))::int AS paid_orders,
      COUNT(*) FILTER (WHERE status NOT IN ('paid', 'confirmed', 'received', 'refunded', 'cancelled'))::int AS pending_orders
    FROM payment_orders
  `;

  return {
    totalOrders: row?.total_orders || 0,
    paidOrders: row?.paid_orders || 0,
    pendingOrders: row?.pending_orders || 0,
  };
}

/**
 * Reconcilia uma cotação individual consultando a API do Asaas em tempo real.
 * Se o pagamento constar como CONFIRMED (Cartão de Crédito ou Boleto/Pix compensado)
 * ou RECEIVED, atualiza payment_orders, payment_installments, emite a venda e
 * promove o status da cotação para 'aprovada'.
 */
function isChargeAnachronic(
  charge: { dateCreated?: string | null; paymentDate?: string | null; dueDate?: string | null; externalReference?: string | null },
  minTimestampMs: number,
  cotacaoId: string
): boolean {
  // Se a cobrança contiver externalReference explicitamente igual a esta cotação, foi emitida para ela
  if (charge.externalReference === cotacaoId) return false;

  // Se tiver dateCreated, valida a data de criação
  if (charge.dateCreated) {
    const t = new Date(charge.dateCreated).getTime();
    if (!isNaN(t) && t < minTimestampMs) return true;
  }

  // Se tiver paymentDate, valida pagamento
  if (charge.paymentDate) {
    const t = new Date(charge.paymentDate).getTime();
    if (!isNaN(t) && t < minTimestampMs) return true;
  }

  // Se tiver dueDate, valida vencimento
  if (charge.dueDate) {
    const t = new Date(charge.dueDate).getTime();
    if (!isNaN(t) && t < minTimestampMs) return true;
  }

  return false;
}

/**
 * Reconcilia uma cotação individual consultando a API do Asaas em tempo real.
 * Se o pagamento constar como CONFIRMED (Cartão de Crédito ou Boleto/Pix compensado)
 * ou RECEIVED, atualiza payment_orders, payment_installments, emite a venda e
 * promove o status da cotação para 'aprovada'.
 */
export interface AsaasReconcileQuoteOptions {
  skipNotifications?: boolean;
  source?: AsaasSyncSource;
  runId?: string | null;
  triggeredBy?: string | null;
}

/**
 * Reconcilia uma cotação com o Asaas e, se algo mudou nos dados locais (cotação, ordem,
 * parcelas ou venda), registra o antes/depois em `asaas_sync_reviews` para revisão manual.
 */
export async function reconcileAsaasForQuote(
  cotacaoId: string,
  options: AsaasReconcileQuoteOptions = {}
): Promise<AsaasReconcileQuoteResult> {
  const before = await takeAsaasSyncSnapshot(cotacaoId).catch((err) => {
    logger.warn({ err, cotacaoId }, 'asaas.sync.review.snapshot_before_failed');
    return null;
  });

  const result = await reconcileAsaasForQuoteCore(cotacaoId, options);

  if (before) {
    try {
      const after = await takeAsaasSyncSnapshot(cotacaoId);
      const review = await recordAsaasSyncReviewIfChanged({
        cotacaoId,
        before,
        after,
        source: options.source ?? 'manual_admin',
        runId: options.runId ?? null,
        triggeredBy: options.triggeredBy ?? null,
        result,
      });
      result.changed = review.changed;
      result.reviewId = review.reviewId;
    } catch (err) {
      logger.warn({ err, cotacaoId }, 'asaas.sync.review.record_failed');
    }
  }

  return result;
}

async function reconcileAsaasForQuoteCore(
  cotacaoId: string,
  options: AsaasReconcileQuoteOptions = {}
): Promise<AsaasReconcileQuoteResult> {
  const startTime = Date.now();

  try {
    const [cotacao] = await sql<Array<{
      id: string;
      client_id: string | null;
      partner_id: string;
      product_id: string;
      client_name: string | null;
      client_cpf_cnpj: string | null;
      importancia_segurada: number | null;
      premio_final: number | null;
      premio_calculado: number | null;
      status: string;
      client_data: unknown;
      created_at: string | Date;
    }>>`
      SELECT
        id, client_id, partner_id, product_id,
        client_name, client_cpf_cnpj, importancia_segurada,
        premio_final, premio_calculado, status, client_data,
        created_at
      FROM cotacoes
      WHERE id = ${cotacaoId}
      LIMIT 1
    `;

    if (!cotacao) {
      return {
        ok: false,
        cotacaoId,
        statusBefore: 'not_found',
        statusAfter: 'not_found',
        updated: false,
        paid: false,
        chargesFound: 0,
        error: 'Cotação não encontrada',
      };
    }

    const cotacaoCreatedAtMs = new Date(cotacao.created_at).getTime();
    // Tolerância de segurança de 24h para variações de fuso horário / relógio
    const minValidChargeMs = cotacaoCreatedAtMs - (24 * 60 * 60 * 1000);

    const clientData = parseJsonbField<Record<string, unknown>>(cotacao.client_data);

    // Ordem de pagamento atual no banco local
    let [order] = await sql<Array<{
      id: string;
      status: string;
      provider_customer_id: string | null;
      external_payment_id: string | null;
      external_installment_id: string | null;
      billing_type: string | null;
      amount_total: number;
      installment_count: number;
      paid_installments: number;
      due_date: string | null;
      billing_model: string | null;
    }>>`
      SELECT
        id, status, provider_customer_id, external_payment_id,
        external_installment_id, billing_type,
        amount_total, installment_count, paid_installments,
        due_date::text AS due_date, billing_model
      FROM payment_orders
      WHERE cotacao_id = ${cotacaoId}
      ORDER BY created_at DESC
      LIMIT 1
    `;

    // Modelo entrada + saldo (v2): a lógica abaixo assume um único carnê por cotação e removeria a
    // entrada avulsa. Essas ordens usam conciliação própria, que nunca remove registros.
    if (order && order.billing_model === BILLING_MODELS.BOLETO_ENTRY_BALANCE_V2) {
      const v2 = await reconcileBillingV2Order(order.id);
      const [after] = await sql<{ status: string }[]>`SELECT status FROM cotacoes WHERE id = ${cotacaoId}`;
      return {
        ok: v2.ok,
        cotacaoId,
        clientName: cotacao.client_name || undefined,
        statusBefore: cotacao.status,
        statusAfter: after?.status || cotacao.status,
        updated: v2.updatedCharges > 0,
        paid: v2.entryPaid,
        chargesFound: v2.chargesFound,
        asaasUnavailable: v2.asaasUnavailable,
        error: v2.error,
        message: `Modelo entrada + saldo conciliado (saldo: ${v2.balanceStatus || 'aguardando entrada'}).`,
      };
    }

    // Buscar parcelas já gravadas no banco para esta cotação
    const existingInstallments = await sql<Array<{
      id: string;
      external_payment_id: string;
      external_installment_id: string | null;
      status: string;
      installment_number: number;
      due_date: string | null;
      paid_at: string | null;
    }>>`
      SELECT id, external_payment_id, external_installment_id, status, installment_number,
             due_date::text AS due_date, paid_at::text AS paid_at
      FROM payment_installments
      WHERE cotacao_id = ${cotacaoId}
      ORDER BY installment_number ASC
    `;

    // CustomerId em metadata do cliente
    let clientMetaCustomerId: string | null = null;
    let clientDoc = cotacao.client_cpf_cnpj;
    if (cotacao.client_id) {
      const [client] = await sql<Array<{ document_number: string; metadata: unknown }>>`
        SELECT document_number, metadata FROM insurance_clients WHERE id = ${cotacao.client_id} LIMIT 1
      `;
      if (client) {
        if (!clientDoc) clientDoc = client.document_number;
        const meta = parseJsonbField<Record<string, unknown>>(client.metadata);
        clientMetaCustomerId = typeof meta.asaasCustomerId === 'string' ? meta.asaasCustomerId : null;
      }
    }

    // Identificação de IDs diretos para consulta
    const directPaymentIds = new Set<string>();
    if (typeof clientData.checkoutId === 'string' && clientData.checkoutId.trim()) {
      directPaymentIds.add(clientData.checkoutId.trim());
    }
    if (order?.external_payment_id && order.external_payment_id.trim()) {
      directPaymentIds.add(order.external_payment_id.trim());
    }
    for (const inst of existingInstallments) {
      if (inst.external_payment_id && inst.external_payment_id.trim()) {
        directPaymentIds.add(inst.external_payment_id.trim());
      }
    }

    let directInstallmentId: string | null = null;
    if (typeof clientData.externalInstallmentId === 'string' && clientData.externalInstallmentId.trim()) {
      directInstallmentId = clientData.externalInstallmentId.trim();
    } else if (order?.external_installment_id && order.external_installment_id.trim()) {
      directInstallmentId = order.external_installment_id.trim();
    } else {
      for (const inst of existingInstallments) {
        if (inst.external_installment_id && inst.external_installment_id.trim()) {
          directInstallmentId = inst.external_installment_id.trim();
          break;
        }
      }
    }

    let resolvedCharges: AsaasCharge[] = [];

    // 1. Tenta consulta direta por installmentId se já conhecido
    if (directInstallmentId) {
      const instResult = await listAsaasInstallmentPayments(directInstallmentId);
      if (instResult.ok && instResult.charges.length > 0) {
        const first = instResult.charges[0];
        if (first && isChargeAnachronic(first, minValidChargeMs, cotacao.id)) {
          logger.warn(
            { cotacaoId: cotacao.id, installmentId: directInstallmentId, dateCreated: first.dateCreated },
            'asaas.sync.anachronic_installment_discarded'
          );
        } else {
          resolvedCharges = instResult.charges;
        }
      }
    }

    // 2. Tenta consulta direta pelos IDs de pagamento
    if (resolvedCharges.length === 0 && directPaymentIds.size > 0) {
      for (const payId of directPaymentIds) {
        const payRes = await getAsaasPayment(payId);
        if (payRes.ok && payRes.charge) {
          const ch = payRes.charge;

          // Se a cobrança for anacrônica (data anterior à cotação), descarta sumariamente!
          if (isChargeAnachronic(ch, minValidChargeMs, cotacao.id)) {
            logger.warn(
              { cotacaoId: cotacao.id, payId: ch.id, dateCreated: ch.dateCreated, paymentDate: ch.paymentDate },
              'asaas.sync.anachronic_direct_charge_discarded'
            );
            continue;
          }

          // Se a cobrança for parcelada, busca todas as parcelas do carnê
          if (ch.installment) {
            const instResult = await listAsaasInstallmentPayments(ch.installment);
            if (!instResult.ok) {
              // Sem a lista completa do carnê, gravar só esta parcela apagaria as demais do banco.
              throw new Error(instResult.error || `Falha ao listar parcelas do carnê ${ch.installment}`);
            }
            if (instResult.charges.length > 0) {
              const firstInst = instResult.charges[0];
              if (firstInst && !isChargeAnachronic(firstInst, minValidChargeMs, cotacao.id)) {
                resolvedCharges = instResult.charges;
                break;
              }
            }
          }
          resolvedCharges = [ch];
          break;
        }
      }
    }

    // Auto-correção e expurgo se a ordem existente no banco local era anacrônica
    let anachronicPurged = false;
    const existingOrderIsAnachronic = Boolean(
      order && (
        (order.due_date && new Date(order.due_date).getTime() < minValidChargeMs) ||
        (existingInstallments.some((inst) => inst.due_date && new Date(inst.due_date).getTime() < minValidChargeMs)) ||
        (existingInstallments.some((inst) => inst.paid_at && new Date(inst.paid_at).getTime() < minValidChargeMs)) ||
        (order.external_payment_id && directPaymentIds.has(order.external_payment_id) && resolvedCharges.length === 0)
      )
    );

    if (existingOrderIsAnachronic && order) {
      logger.warn(
        { cotacaoId: cotacao.id, orderId: order.id, externalId: order.external_payment_id },
        'asaas.sync.purging_anachronic_database_linkage'
      );

      await sql.begin(async (tx) => {
        await archiveFinancialRecords(tx, { cotacaoId: cotacao.id, reason: 'sync_purge_anachronic_linkage' });
        await tx`DELETE FROM delinquency_notifications WHERE payment_order_id = ${order!.id}`;
        await tx`DELETE FROM payment_installments WHERE cotacao_id = ${cotacao.id}`;
        await tx`DELETE FROM payment_orders WHERE id = ${order!.id}`;
        await tx`DELETE FROM sales WHERE cotacao_id = ${cotacao.id} AND (policy_number IS NULL OR policy_number LIKE 'PRE-%')`;

        delete clientData.checkoutId;
        delete clientData.linkBoleto;
        delete clientData.dataVencimento;
        delete clientData.faturaId;
        delete clientData.externalInstallmentId;
        delete clientData.paidAt;
        delete clientData.pagoEm;

        const [sigDoc] = await tx<Array<{ status: string }>>`
          SELECT status FROM signature_documents WHERE cotacao_id = ${cotacao.id} AND status = 'signed' LIMIT 1
        `;
        const restoredStatus = sigDoc ? 'assinado' : (cotacao.status === 'aprovada' ? 'contrato_gerado' : cotacao.status);

        await tx`
          UPDATE cotacoes
          SET status = ${restoredStatus},
              client_data = ${JSON.stringify(clientData)}::text::jsonb,
              updated_at = NOW()
          WHERE id = ${cotacao.id}
        `;
        cotacao.status = restoredStatus;
      });

      order = undefined as any;
      anachronicPurged = true;
    }

    // 3. Fallback: consulta cobranças no Asaas por customerId e CPF/CNPJ
    if (resolvedCharges.length === 0) {
      const lookup = await listAsaasChargesForClient({
        customerIds: [
          typeof clientData.clienteId === 'string' ? clientData.clienteId : null,
          typeof clientData.asaasCustomerId === 'string' ? clientData.asaasCustomerId : null,
          order?.provider_customer_id ?? null,
          clientMetaCustomerId,
        ],
        cpfCnpj: clientDoc,
      });
      if (!lookup.ok) {
        throw new Error(lookup.error || 'Falha ao consultar cobranças do cliente no Asaas');
      }

      // Filtra estritamente cobranças candidatas:
      // - Não deletadas
      // - Sem externalReference divergente
      // - Não anacrônicas (criadas na data da cotação vigente ou após)
      const eligibleCharges = (lookup.charges || []).filter((c) => {
        if (c.deleted) return false;
        if (c.externalReference && c.externalReference !== cotacao.id) return false;
        if (isChargeAnachronic(c, minValidChargeMs, cotacao.id)) return false;
        return true;
      });

      if (eligibleCharges.length > 0) {
        const targetValue = Number(cotacao.premio_final || cotacao.premio_calculado || order?.amount_total || 0);
        const qtdParcelas = Number(order?.installment_count) || 1;
        const targetParcelaValue = qtdParcelas > 0 ? targetValue / qtdParcelas : targetValue;

        // Prioridade 1: externalReference idêntica a esta cotação
        let matchedCharge = eligibleCharges.find((c) => c.externalReference === cotacao.id);

        // Prioridade 2: ID exato válido
        if (!matchedCharge) {
          matchedCharge = eligibleCharges.find((c) => directPaymentIds.has(c.id));
        }

        // Prioridade 3: Cobrança paga com mesmo valor ou valor de parcela
        if (!matchedCharge && targetValue > 0) {
          matchedCharge = eligibleCharges.find(
            (c) =>
              PAID_ASAAS_STATUSES.includes(c.status) &&
              (Math.abs(c.value - targetValue) < 0.15 || (qtdParcelas > 1 && Math.abs(c.value - targetParcelaValue) < 0.15))
          );
        }

        // Prioridade 4: Cobrança pendente com mesmo valor ou valor de parcela
        if (!matchedCharge && targetValue > 0) {
          matchedCharge = eligibleCharges.find(
            (c) =>
              (Math.abs(c.value - targetValue) < 0.15 || (qtdParcelas > 1 && Math.abs(c.value - targetParcelaValue) < 0.15))
          );
        }

        if (matchedCharge) {
          if (matchedCharge.installment) {
            const instResult = await listAsaasInstallmentPayments(matchedCharge.installment);
            if (!instResult.ok) {
              throw new Error(instResult.error || `Falha ao listar parcelas do carnê ${matchedCharge.installment}`);
            }
            if (instResult.charges.length > 0) {
              resolvedCharges = instResult.charges;
            } else {
              resolvedCharges = [matchedCharge];
            }
          } else {
            resolvedCharges = [matchedCharge];
          }
        }
      }
    }

    if (resolvedCharges.length === 0) {
      return {
        ok: true,
        cotacaoId,
        clientName: cotacao.client_name || undefined,
        statusBefore: cotacao.status,
        statusAfter: cotacao.status,
        updated: anachronicPurged,
        paid: false,
        chargesFound: 0,
        anachronicPurged,
        message: anachronicPurged
          ? 'Cobrança antiga histórica do cliente foi desvinculada com sucesso. Nenhuma cobrança referente a esta cotação foi localizada.'
          : undefined,
      };
    }

    // Cobranças locais que não pertencem mais ao conjunto resolvido no Asaas (deletadas no gateway
    // ou substituídas, ex.: cobrança à vista trocada por carnê) são mantidas como HISTÓRICO com
    // status 'deleted' — nunca excluídas. Parcelas pagas não são tocadas.
    const validExternalPaymentIds = resolvedCharges.map((c) => c.id).filter(Boolean);
    if (validExternalPaymentIds.length > 0) {
      await sql`
        INSERT INTO financial_record_archive (source_table, source_id, cotacao_id, reason, payload)
        SELECT 'payment_installments', pi.id, pi.cotacao_id, 'sync_purge_not_in_resolved_set', to_jsonb(pi)
        FROM payment_installments pi
        WHERE pi.cotacao_id = ${cotacao.id}
          AND pi.external_payment_id != ALL(${validExternalPaymentIds})
          AND pi.paid_at IS NULL
          AND LOWER(COALESCE(pi.status, '')) NOT IN ${sql([...PAID_INSTALLMENT_STATUSES, ...INACTIVE_INSTALLMENT_STATUSES])}
      `;
      await sql`
        UPDATE payment_installments
        SET status = ${DELETED_INSTALLMENT_STATUS}, updated_at = NOW()
        WHERE cotacao_id = ${cotacao.id}
          AND external_payment_id != ALL(${validExternalPaymentIds})
          AND paid_at IS NULL
          AND LOWER(COALESCE(status, '')) NOT IN ${sql([...PAID_INSTALLMENT_STATUSES, ...INACTIVE_INSTALLMENT_STATUSES])}
      `;
    }

    const carnetCharge = resolvedCharges.find((c) => Boolean(c.installment));
    if (carnetCharge?.installment) {
      directInstallmentId = carnetCharge.installment;
      await sql`
        INSERT INTO financial_record_archive (source_table, source_id, cotacao_id, reason, payload)
        SELECT 'payment_installments', pi.id, pi.cotacao_id, 'sync_purge_other_carnet', to_jsonb(pi)
        FROM payment_installments pi
        WHERE pi.cotacao_id = ${cotacao.id}
          AND (pi.external_installment_id IS NULL OR pi.external_installment_id != ${directInstallmentId})
          AND pi.external_payment_id != ALL(${validExternalPaymentIds})
          AND pi.paid_at IS NULL
          AND LOWER(COALESCE(pi.status, '')) NOT IN ${sql([...PAID_INSTALLMENT_STATUSES, ...INACTIVE_INSTALLMENT_STATUSES])}
      `;
      await sql`
        UPDATE payment_installments
        SET status = ${DELETED_INSTALLMENT_STATUS}, updated_at = NOW()
        WHERE cotacao_id = ${cotacao.id}
          AND (external_installment_id IS NULL OR external_installment_id != ${directInstallmentId})
          AND external_payment_id != ALL(${validExternalPaymentIds})
          AND paid_at IS NULL
          AND LOWER(COALESCE(status, '')) NOT IN ${sql([...PAID_INSTALLMENT_STATUSES, ...INACTIVE_INSTALLMENT_STATUSES])}
      `;
    }

    // Cobranças ativas (não deletadas no Asaas) — base para contagem de parcelas e status do pedido
    const activeResolvedCharges = resolvedCharges.filter((c) => !c.deleted);

    const totalApolice = Number(
      order?.amount_total || cotacao.premio_final || cotacao.premio_calculado ||
      activeResolvedCharges.reduce((acc, c) => acc + (c.value || 0), 0)
    );
    const resolvedInstallmentCount = activeResolvedCharges.length > 1
      ? activeResolvedCharges.length
      : (order?.installment_count || 1);

    const primaryCharge = activeResolvedCharges[0] || resolvedCharges[0];
    let paymentOrderId = order?.id;

    if (!paymentOrderId) {
      const [newOrder] = await sql<Array<{ id: string }>>`
        INSERT INTO payment_orders (
          cotacao_id,
          client_id,
          partner_id,
          product_id,
          provider,
          provider_customer_id,
          external_payment_id,
          external_installment_id,
          billing_type,
          status,
          amount_total,
          installment_count,
          paid_installments,
          paid_amount,
          due_date,
          invoice_url,
          bank_slip_url,
          raw_payload,
          updated_at
        )
        VALUES (
          ${cotacao.id},
          ${cotacao.client_id},
          ${cotacao.partner_id},
          ${cotacao.product_id},
          'asaas',
          ${primaryCharge.customer || null},
          ${primaryCharge.id},
          ${primaryCharge.installment || null},
          ${primaryCharge.billingType || 'UNDEFINED'},
          'pending',
          ${totalApolice},
          ${resolvedInstallmentCount},
          0,
          0,
          ${primaryCharge.dueDate ? primaryCharge.dueDate : null}::date,
          ${primaryCharge.invoiceUrl || null},
          ${primaryCharge.bankSlipUrl || null},
          ${JSON.stringify(primaryCharge)}::jsonb,
          NOW()
        )
        ON CONFLICT (cotacao_id)
        DO UPDATE SET
          provider_customer_id = COALESCE(EXCLUDED.provider_customer_id, payment_orders.provider_customer_id),
          external_payment_id = COALESCE(EXCLUDED.external_payment_id, payment_orders.external_payment_id),
          external_installment_id = COALESCE(EXCLUDED.external_installment_id, payment_orders.external_installment_id),
          updated_at = NOW()
        RETURNING id
      `;
      paymentOrderId = newOrder.id;
    }

    let paidCount = 0;
    let paidAmount = 0;
    let firstPaidCharge: AsaasCharge | undefined;

    // Sincronizar/atualizar cada registro correspondente na tabela payment_installments
    for (const charge of resolvedCharges) {
      const isPaid = PAID_ASAAS_STATUSES.includes(charge.status) && !charge.deleted;
      // Cobrança removida no Asaas: grava como histórico ('deleted'), não com o status original
      const normalizedStatus = charge.deleted
        ? DELETED_INSTALLMENT_STATUS
        : (charge.status || 'PENDING').toLowerCase();
      const paidAtVal = isPaid
        ? (charge.paymentDate ? charge.paymentDate : new Date().toISOString())
        : null;

      if (isPaid) {
        paidCount++;
        paidAmount += charge.value;
        if (!firstPaidCharge) firstPaidCharge = charge;
      }

      await sql`
        INSERT INTO payment_installments (
          payment_order_id,
          cotacao_id,
          client_id,
          provider,
          external_payment_id,
          external_installment_id,
          installment_number,
          status,
          billing_type,
          amount,
          net_amount,
          due_date,
          paid_at,
          invoice_url,
          bank_slip_url,
          raw_payload,
          updated_at
        )
        VALUES (
          ${paymentOrderId},
          ${cotacao.id},
          ${cotacao.client_id},
          'asaas',
          ${charge.id},
          ${charge.installment || null},
          ${charge.installmentNumber || 1},
          ${normalizedStatus},
          ${charge.billingType || 'UNDEFINED'},
          ${charge.value},
          ${charge.netValue != null ? charge.netValue : null},
          ${charge.dueDate ? charge.dueDate : null}::date,
          ${paidAtVal ? paidAtVal : null}::timestamptz,
          ${charge.invoiceUrl || null},
          ${charge.bankSlipUrl || null},
          ${JSON.stringify(charge)}::jsonb,
          NOW()
        )
        ON CONFLICT (provider, external_payment_id)
        DO UPDATE SET
          payment_order_id = EXCLUDED.payment_order_id,
          external_installment_id = COALESCE(EXCLUDED.external_installment_id, payment_installments.external_installment_id),
          -- Parcela já quitada localmente não perde o status de pago se o Asaas a reportar como removida
          status = CASE
            WHEN EXCLUDED.status = ${DELETED_INSTALLMENT_STATUS}
             AND (payment_installments.paid_at IS NOT NULL
                  OR LOWER(COALESCE(payment_installments.status, '')) IN ${sql([...PAID_INSTALLMENT_STATUSES])})
              THEN payment_installments.status
            ELSE EXCLUDED.status
          END,
          net_amount = EXCLUDED.net_amount,
          due_date = EXCLUDED.due_date,
          paid_at = COALESCE(EXCLUDED.paid_at, payment_installments.paid_at),
          invoice_url = COALESCE(EXCLUDED.invoice_url, payment_installments.invoice_url),
          bank_slip_url = COALESCE(EXCLUDED.bank_slip_url, payment_installments.bank_slip_url),
          raw_payload = EXCLUDED.raw_payload,
          updated_at = NOW()
      `;
    }

    const hasAtLeastOnePaid = paidCount > 0;
    const isInstallmentCarnet = resolvedInstallmentCount > 1;
    const isFullyPaid = !isInstallmentCarnet || paidCount >= resolvedInstallmentCount;
    // Sem pagamento e sem nenhuma cobrança ativa no Asaas: pedido cancelado (mesma regra do webhook PAYMENT_DELETED)
    const orderStatus = hasAtLeastOnePaid
      ? (isFullyPaid ? 'paid' : 'partially_paid')
      : (activeResolvedCharges.length === 0 ? 'cancelled' : 'pending');

    const activeCharge = firstPaidCharge || primaryCharge;

    // Data da próxima parcela pendente a vencer ou da cobrança ativa/principal
    const nextPendingCharge = resolvedCharges.find(
      (c) => !PAID_ASAAS_STATUSES.includes(c.status) && !c.deleted
    );
    const targetDueDate =
      nextPendingCharge?.dueDate || primaryCharge.dueDate || activeCharge.dueDate;

    // Atualiza a ordem de pagamento
    await sql`
      UPDATE payment_orders
      SET
        status = ${orderStatus},
        paid_installments = ${paidCount},
        paid_amount = ${paidAmount},
        amount_total = COALESCE(amount_total, ${totalApolice}),
        installment_count = ${resolvedInstallmentCount},
        external_payment_id = COALESCE(external_payment_id, ${activeCharge.id}),
        external_installment_id = COALESCE(external_installment_id, ${activeCharge.installment || null}),
        billing_type = COALESCE(${activeCharge.billingType || null}, billing_type),
        due_date = ${targetDueDate ? targetDueDate : null}::date,
        invoice_url = COALESCE(${activeCharge.invoiceUrl || null}, invoice_url),
        bank_slip_url = COALESCE(${activeCharge.bankSlipUrl || null}, bank_slip_url),
        raw_payload = ${JSON.stringify(activeCharge)}::jsonb,
        updated_at = NOW()
      WHERE id = ${paymentOrderId}
    `;

    // Atualiza client_data na cotação
    clientData.checkoutId = activeCharge.id;
    if (activeCharge.installment) clientData.externalInstallmentId = activeCharge.installment;
    if (activeCharge.invoiceUrl) clientData.linkBoleto = activeCharge.invoiceUrl;
    if (targetDueDate || activeCharge.dueDate) clientData.dataVencimento = targetDueDate || activeCharge.dueDate;

    if (!hasAtLeastOnePaid) {
      await sql`
        UPDATE cotacoes
        SET
          client_data = ${JSON.stringify(clientData)}::text::jsonb,
          updated_at = NOW()
        WHERE id = ${cotacao.id}
      `;

      return {
        ok: true,
        cotacaoId,
        clientName: cotacao.client_name || undefined,
        statusBefore: cotacao.status,
        statusAfter: cotacao.status,
        updated: false,
        paid: false,
        chargesFound: resolvedCharges.length,
      };
    }

    // Se está paga, atualiza cotação para 'aprovada' (mantendo 'emitida' se já possuir apólice emitida) e premio_final
    const nextQuoteStatus = cotacao.status === 'emitida' ? 'emitida' : 'aprovada';
    await sql`
      UPDATE cotacoes
      SET
        status = ${nextQuoteStatus},
        premio_final = ${totalApolice},
        client_data = ${JSON.stringify(clientData)}::text::jsonb,
        updated_at = NOW()
      WHERE id = ${cotacao.id}
    `;

    // Emite a venda e comissões se aplicável
    const saleResult = await ensureSaleForPaidQuote({
      cotacaoId: cotacao.id,
      clientId: cotacao.client_id,
      partnerId: cotacao.partner_id,
      productId: cotacao.product_id,
      importanciaSegurada: Number(cotacao.importancia_segurada) || 0,
      premioFinal: totalApolice,
    });

    // Se a venda foi criada pela primeira vez, despacha evento PAGAMENTO_CONFIRMADO (a menos que skipNotifications = true)
    if (saleResult.created && !options.skipNotifications) {
      try {
        const [clientRow] = cotacao.client_id
          ? await sql<{ full_name: string; email: string; document_number: string; phone: string }[]>`
              SELECT full_name, email, document_number, phone FROM insurance_clients WHERE id = ${cotacao.client_id} LIMIT 1
            `
          : [];

        const [partnerRow] = await sql<{ nome: string; email: string; codigo_venda?: string }[]>`
          SELECT
            COALESCE(p.nome_fantasia, p.razao_social) AS nome,
            COALESCE(NULLIF(p.email, ''), pu.email) AS email,
            p.metadata->'whiteLabel'->>'wixCode' AS codigo_venda
          FROM partners p
          LEFT JOIN partner_users pu ON pu.partner_id = p.id AND pu.is_active = true
          WHERE p.id = ${cotacao.partner_id}
          ORDER BY pu.created_at ASC
          LIMIT 1
        `;

        await dispatchDomainEvent('PAGAMENTO_CONFIRMADO', {
          eventType: 'PAGAMENTO_CONFIRMADO',
          contextId: cotacao.id,
          cliente: {
            nome: clientRow?.full_name,
            email: clientRow?.email,
            documento: clientRow?.document_number,
            telefone: clientRow?.phone,
          },
          parceiro: partnerRow
            ? {
                id: cotacao.partner_id,
                nome: partnerRow.nome,
                email: partnerRow.email,
                codigoVenda: partnerRow.codigo_venda,
              }
            : undefined,
          dados: {
            cotacaoId: cotacao.id,
            valor: totalApolice,
            formaPagamento: activeCharge.billingType,
            statusPagamento: activeCharge.status,
            chargeId: activeCharge.id,
          },
        });
      } catch (eventErr) {
        logger.warn({ eventErr, cotacaoId: cotacao.id }, 'asaas.reconcile.dispatch_event_failed');
      }
    } else if (saleResult.created && options.skipNotifications) {
      logger.info(
        { cotacaoId: cotacao.id },
        'reconcileAsaasForQuote: Venda criada com sucesso e notificações externas suprimidas (skipNotifications: true)'
      );
    }

    logger.info(
      { cotacaoId: cotacao.id, chargeId: activeCharge.id, durationMs: Date.now() - startTime },
      'Asaas reconcile success: quote approved and payment orders updated'
    );

    return {
      ok: true,
      cotacaoId,
      clientName: cotacao.client_name || undefined,
      statusBefore: cotacao.status,
      statusAfter: nextQuoteStatus,
      updated: true,
      paid: true,
      chargesFound: resolvedCharges.length,
      paidChargeId: activeCharge.id,
      saleId: saleResult.saleId,
    };
  } catch (err) {
    logger.error({ err, cotacaoId }, 'asaas.reconcile.failed');
    return {
      ok: false,
      cotacaoId,
      statusBefore: 'unknown',
      statusAfter: 'unknown',
      updated: false,
      paid: false,
      chargesFound: 0,
      error: err instanceof Error ? err.message : 'Erro ao reconciliar cobrança com o Asaas',
      asaasUnavailable: err instanceof AsaasUnavailableError,
    };
  }
}

/**
 * Reconcilia em lote todas as cotações pendentes com o Asaas.
 */
export async function reconcileAsaasBatch(
  options: AsaasBatchReconcileOptions = {}
): Promise<AsaasBatchReconcileResult> {
  const startTime = Date.now();
  const runId = crypto.randomUUID();
  const limit = Math.max(1, Math.min(options.limit || 50, 500));

  // Seleciona cotações pendentes que possuem checkoutId ou que estejam em status elegíveis,
  // ou todas as cotações ativas caso onlyPending === false
  const quotes = await sql<Array<{ id: string }>>`
    SELECT c.id
    FROM cotacoes c
    WHERE ${options.onlyPending !== false ? sql`(
      c.status IN ('enviada', 'rascunho', 'draft', 'pagamento_gerado', 'contrato_gerado', 'assinado', 'signed')
      OR (c.client_data->>'checkoutId' IS NOT NULL AND c.status NOT IN ('aprovada', 'approved', 'emitida'))
      OR (
        c.status IN ('aprovada', 'approved', 'emitida')
        AND EXISTS (
          SELECT 1 FROM payment_installments pi
          WHERE pi.cotacao_id = c.id
            AND LOWER(COALESCE(pi.status, '')) NOT IN ('paid', 'received', 'confirmed', 'received_in_cash', 'cancelled', 'canceled', 'deleted')
        )
      )
    )` : sql`c.status NOT IN ('cancelada', 'recusada')`}
      ${options.partnerId ? sql`AND c.partner_id = ${options.partnerId}` : sql``}
      ${options.onlyPending !== false ? sql`
        AND (
          EXISTS (
            SELECT 1 FROM payment_orders po
            WHERE po.cotacao_id = c.id
              AND po.status NOT IN ('paid', 'confirmed', 'received')
          )
          OR NOT EXISTS (
            SELECT 1 FROM payment_orders po
            WHERE po.cotacao_id = c.id
          )
          OR (c.client_data->>'checkoutId' IS NOT NULL)
          OR EXISTS (
            SELECT 1 FROM payment_installments pi
            WHERE pi.cotacao_id = c.id
              AND LOWER(COALESCE(pi.status, '')) NOT IN ('paid', 'received', 'confirmed', 'received_in_cash', 'cancelled', 'canceled', 'deleted')
          )
        )
      ` : sql``}
    ORDER BY
      COALESCE(
        CASE
          WHEN c.client_data->>'dataInicioVigencia' ~ '^\d{4}-\d{2}-\d{2}' THEN (c.client_data->>'dataInicioVigencia')::date
          WHEN c.client_data->>'dataInicioVigencia' ~ '^\d{2}/\d{2}/\d{4}' THEN to_date(c.client_data->>'dataInicioVigencia', 'DD/MM/YYYY')
          WHEN c.client_data->>'vigencia' ~ '^\d{4}-\d{2}-\d{2}' THEN (c.client_data->>'vigencia')::date
          WHEN c.client_data->>'vigencia' ~ '^\d{2}/\d{2}/\d{4}' THEN to_date(c.client_data->>'vigencia', 'DD/MM/YYYY')
          WHEN c.client_data->>'dataVigencia' ~ '^\d{4}-\d{2}-\d{2}' THEN (c.client_data->>'dataVigencia')::date
          WHEN c.client_data->>'dataVigencia' ~ '^\d{2}/\d{2}/\d{4}' THEN to_date(c.client_data->>'dataVigencia', 'DD/MM/YYYY')
          WHEN c.client_data->>'inicioVigencia' ~ '^\d{4}-\d{2}-\d{2}' THEN (c.client_data->>'inicioVigencia')::date
          WHEN c.client_data->>'inicioVigencia' ~ '^\d{2}/\d{2}/\d{4}' THEN to_date(c.client_data->>'inicioVigencia', 'DD/MM/YYYY')
          ELSE NULL
        END,
        (SELECT s.issue_date FROM sales s WHERE s.cotacao_id = c.id LIMIT 1),
        c.created_at::date
      ) DESC,
      c.created_at DESC
    LIMIT ${limit}
  `;

  let updatedToPaid = 0;
  let alreadyPaid = 0;
  let stillPending = 0;
  let errors = 0;
  let changed = 0;
  let processed = 0;
  let consecutiveUnavailable = 0;
  let aborted = false;
  let abortReason: string | undefined;
  const details: AsaasReconcileQuoteResult[] = [];

  for (const q of quotes) {
    // Lote é SEMPRE silencioso: nenhum e-mail, aviso ou cobrança nova é disparado daqui.
    const res = await reconcileAsaasForQuote(q.id, {
      skipNotifications: true,
      source: options.source ?? 'lote',
      runId,
      triggeredBy: options.triggeredBy ?? null,
    });
    details.push(res);
    processed++;
    if (res.changed) changed++;

    if (res.error) {
      errors++;
    } else if (res.updated && res.paid) {
      updatedToPaid++;
    } else if (res.paid) {
      alreadyPaid++;
    } else {
      stillPending++;
    }

    // Disjuntor: se o Asaas seguir indisponível, interrompe o lote em vez de continuar errando.
    consecutiveUnavailable = res.asaasUnavailable ? consecutiveUnavailable + 1 : 0;
    if (consecutiveUnavailable >= 3) {
      aborted = true;
      abortReason = 'Asaas indisponível ou limitando requisições (3 falhas seguidas). Lote interrompido sem alterar as cotações restantes.';
      logger.warn({ runId, processed, total: quotes.length }, 'asaas.sync.batch_aborted_unavailable');
      break;
    }

    // Throttle entre cotações para respeitar os limites de taxa da API Asaas
    await new Promise((r) => setTimeout(r, 300));
  }

  return {
    runId,
    totalSelected: quotes.length,
    totalProcessed: processed,
    changed,
    aborted,
    abortReason,
    updatedToPaid,
    alreadyPaid,
    stillPending,
    errors,
    durationMs: Date.now() - startTime,
    details,
  };
}

export interface AnachronicQuoteAuditItem {
  cotacaoId: string;
  clientName: string;
  clientCpfCnpj: string;
  statusAtual: string;
  cotacaoValor: number;
  cotacaoCriadaEm: string;
  orderId: string | null;
  orderStatus: string | null;
  orderAmount: number | null;
  orderDueDate: string | null;
  orderCreatedAt: string | null;
  externalPaymentId: string | null;
  saleId: string | null;
  policyNumber: string | null;
  checkoutId: string | null;
  hasSignedContract: boolean;
  motivoAnacronismo: string[];
}

export interface AnachronicAuditResult {
  totalQuotesAudited: number;
  totalAnachronicFound: number;
  items: AnachronicQuoteAuditItem[];
}

export interface PurgeAndReconcileResult {
  totalProcessed: number;
  purgedCount: number;
  reconciledCount: number;
  errorsCount: number;
  dryRun: boolean;
  details: Array<{
    cotacaoId: string;
    clientName: string;
    statusBefore: string;
    statusAfter: string;
    purged: boolean;
    reconciled: boolean;
    newChargeFound: boolean;
    error?: string;
  }>;
}

/**
 * Realiza uma auditoria no banco de dados buscando todas as cotações
 * que possuem ordens, parcelas ou vínculos de cobranças do Asaas anacrônicos
 * (gerados antes da data de criação da cotação).
 */
export async function auditAnachronicQuotes(): Promise<AnachronicAuditResult> {
  const [{ totalCount }] = await sql<Array<{ totalCount: number }>>`
    SELECT COUNT(*)::int AS "totalCount" FROM cotacoes
  `;

  const rows = await sql<Array<{
    cotacao_id: string;
    client_name: string | null;
    client_cpf_cnpj: string | null;
    status_atual: string;
    cotacao_valor: number | null;
    cotacao_criada_em: string;
    payment_order_id: string | null;
    order_status: string | null;
    order_amount: number | null;
    order_due_date: string | null;
    order_created_at: string | null;
    external_payment_id: string | null;
    sale_id: string | null;
    policy_number: string | null;
    checkout_id: string | null;
    link_boleto: string | null;
    json_vencimento: string | null;
    json_paid_at: string | null;
    json_pago_em: string | null;
    has_signed_contract: boolean;
    is_order_due_anachronic: boolean;
    is_order_created_anachronic: boolean;
    has_anachronic_installments: boolean;
    is_json_vencimento_anachronic: boolean;
    is_json_paid_anachronic: boolean;
  }>>`
    SELECT
      c.id AS cotacao_id,
      c.client_name,
      c.client_cpf_cnpj,
      c.status AS status_atual,
      COALESCE(c.premio_final, c.premio_calculado) AS cotacao_valor,
      c.created_at::text AS cotacao_criada_em,
      po.id AS payment_order_id,
      po.status AS order_status,
      po.amount_total AS order_amount,
      po.due_date::text AS order_due_date,
      po.created_at::text AS order_created_at,
      po.external_payment_id,
      s.id AS sale_id,
      s.policy_number,
      c.client_data->>'checkoutId' AS checkout_id,
      c.client_data->>'linkBoleto' AS link_boleto,
      c.client_data->>'dataVencimento' AS json_vencimento,
      c.client_data->>'paidAt' AS json_paid_at,
      c.client_data->>'pagoEm' AS json_pago_em,
      EXISTS(SELECT 1 FROM signature_documents sd WHERE sd.cotacao_id = c.id AND sd.status = 'signed') AS has_signed_contract,
      (po.due_date IS NOT NULL AND po.due_date < (c.created_at - INTERVAL '24 hours')::date) AS is_order_due_anachronic,
      (po.created_at IS NOT NULL AND po.created_at < (c.created_at - INTERVAL '24 hours')) AS is_order_created_anachronic,
      EXISTS (
        SELECT 1 FROM payment_installments pi
        WHERE pi.cotacao_id = c.id
          AND (
            (pi.due_date IS NOT NULL AND pi.due_date < (c.created_at - INTERVAL '24 hours')::date)
            OR (pi.paid_at IS NOT NULL AND pi.paid_at < (c.created_at - INTERVAL '24 hours'))
            OR (
              pi.raw_payload->>'dateCreated' IS NOT NULL 
              AND (pi.raw_payload->>'dateCreated')::timestamptz < (c.created_at - INTERVAL '24 hours')
            )
          )
      ) AS has_anachronic_installments,
      (
        c.client_data->>'dataVencimento' IS NOT NULL 
        AND (c.client_data->>'dataVencimento')::date < (c.created_at - INTERVAL '24 hours')::date
      ) AS is_json_vencimento_anachronic,
      (
        (c.client_data->>'paidAt' IS NOT NULL AND (c.client_data->>'paidAt')::timestamptz < (c.created_at - INTERVAL '24 hours'))
        OR (c.client_data->>'pagoEm' IS NOT NULL AND (c.client_data->>'pagoEm')::timestamptz < (c.created_at - INTERVAL '24 hours'))
      ) AS is_json_paid_anachronic
    FROM cotacoes c
    LEFT JOIN payment_orders po ON po.cotacao_id = c.id
    LEFT JOIN sales s ON s.cotacao_id = c.id
    WHERE (
      (po.due_date IS NOT NULL AND po.due_date < (c.created_at - INTERVAL '24 hours')::date)
      OR (po.created_at IS NOT NULL AND po.created_at < (c.created_at - INTERVAL '24 hours'))
      OR EXISTS (
        SELECT 1 FROM payment_installments pi
        WHERE pi.cotacao_id = c.id
          AND (
            (pi.due_date IS NOT NULL AND pi.due_date < (c.created_at - INTERVAL '24 hours')::date)
            OR (pi.paid_at IS NOT NULL AND pi.paid_at < (c.created_at - INTERVAL '24 hours'))
            OR (
              pi.raw_payload->>'dateCreated' IS NOT NULL 
              AND (pi.raw_payload->>'dateCreated')::timestamptz < (c.created_at - INTERVAL '24 hours')
            )
          )
      )
      OR (
        c.client_data->>'dataVencimento' IS NOT NULL 
        AND (c.client_data->>'dataVencimento')::date < (c.created_at - INTERVAL '24 hours')::date
      )
      OR (
        c.client_data->>'paidAt' IS NOT NULL 
        AND (c.client_data->>'paidAt')::timestamptz < (c.created_at - INTERVAL '24 hours')
      )
      OR (
        c.client_data->>'pagoEm' IS NOT NULL 
        AND (c.client_data->>'pagoEm')::timestamptz < (c.created_at - INTERVAL '24 hours')
      )
    )
    ORDER BY c.created_at DESC
  `;

  const items: AnachronicQuoteAuditItem[] = rows.map((r) => {
    const motivos: string[] = [];
    if (r.is_order_due_anachronic) motivos.push('Vencimento da ordem anterior à cotação');
    if (r.is_order_created_anachronic) motivos.push('Ordem criada no banco/Asaas antes da cotação');
    if (r.has_anachronic_installments) motivos.push('Parcelas vinculadas com datas anteriores à cotação');
    if (r.is_json_vencimento_anachronic) motivos.push('Vencimento em metadados anterior à cotação');
    if (r.is_json_paid_anachronic) motivos.push('Data de pagamento em metadados anterior à cotação');

    return {
      cotacaoId: r.cotacao_id,
      clientName: r.client_name || 'Não informado',
      clientCpfCnpj: r.client_cpf_cnpj || 'Não informado',
      statusAtual: r.status_atual,
      cotacaoValor: Number(r.cotacao_valor || 0),
      cotacaoCriadaEm: r.cotacao_criada_em,
      orderId: r.payment_order_id,
      orderStatus: r.order_status,
      orderAmount: r.order_amount ? Number(r.order_amount) : null,
      orderDueDate: r.order_due_date,
      orderCreatedAt: r.order_created_at,
      externalPaymentId: r.external_payment_id,
      saleId: r.sale_id,
      policyNumber: r.policy_number,
      checkoutId: r.checkout_id,
      hasSignedContract: Boolean(r.has_signed_contract),
      motivoAnacronismo: motivos,
    };
  });

  return {
    totalQuotesAudited: Number(totalCount || 0),
    totalAnachronicFound: items.length,
    items,
  };
}

/**
 * Executa a limpeza e reconciliação em lote para as cotações com cobrança anacrônica.
 */
export async function purgeAndReconcileAnachronicBatch(options: {
  ids?: string[];
  dryRun?: boolean;
} = {}): Promise<PurgeAndReconcileResult> {
  const isDryRun = options.dryRun !== false;

  // Primeiro faz a auditoria
  const audit = await auditAnachronicQuotes();
  let targetItems = audit.items;

  if (options.ids && options.ids.length > 0) {
    const idSet = new Set(options.ids);
    targetItems = targetItems.filter((i) => idSet.has(i.cotacaoId));
  }

  let purgedCount = 0;
  let reconciledCount = 0;
  let errorsCount = 0;
  const details: PurgeAndReconcileResult['details'] = [];

  for (const item of targetItems) {
    if (isDryRun) {
      details.push({
        cotacaoId: item.cotacaoId,
        clientName: item.clientName,
        statusBefore: item.statusAtual,
        statusAfter: item.hasSignedContract ? 'assinado' : 'contrato_gerado',
        purged: true,
        reconciled: false,
        newChargeFound: false,
      });
      purgedCount++;
      continue;
    }

    try {
      // 1. Limpeza Atômica no Banco
      await sql.begin(async (tx) => {
        const [modelRow] = await tx<{ billing_model: string | null }[]>`
          SELECT billing_model FROM payment_orders WHERE cotacao_id = ${item.cotacaoId} LIMIT 1
        `;
        if (modelRow?.billing_model === BILLING_MODELS.BOLETO_ENTRY_BALANCE_V2) {
          throw new Error('Ordem no modelo entrada + saldo não pode ser expurgada automaticamente.');
        }
        await archiveFinancialRecords(tx, { cotacaoId: item.cotacaoId, reason: 'anachronic_batch_purge' });
        await tx`DELETE FROM delinquency_notifications WHERE cotacao_id = ${item.cotacaoId}`;
        if (item.orderId) {
          await tx`DELETE FROM delinquency_notifications WHERE payment_order_id = ${item.orderId}`;
        }
        await tx`DELETE FROM payment_installments WHERE cotacao_id = ${item.cotacaoId}`;
        await tx`DELETE FROM payment_orders WHERE cotacao_id = ${item.cotacaoId}`;
        
        // Remove venda espúria que não tenha apólice formal definitiva
        await tx`
          DELETE FROM sales
          WHERE cotacao_id = ${item.cotacaoId}
            AND (policy_number IS NULL OR policy_number LIKE 'PRE-%')
        `;

        const [quoteRow] = await tx<Array<{ client_data: unknown }>>`
          SELECT client_data FROM cotacoes WHERE id = ${item.cotacaoId}
        `;
        const cData = parseJsonbField<Record<string, unknown>>(quoteRow?.client_data);
        delete cData.checkoutId;
        delete cData.linkBoleto;
        delete cData.dataVencimento;
        delete cData.faturaId;
        delete cData.externalInstallmentId;
        delete cData.paidAt;
        delete cData.pagoEm;

        const [sigDoc] = await tx<Array<{ status: string }>>`
          SELECT status FROM signature_documents WHERE cotacao_id = ${item.cotacaoId} AND status = 'signed' LIMIT 1
        `;
        const restoredStatus = sigDoc
          ? 'assinado'
          : (['aprovada', 'emitida', 'pagamento_gerado'].includes(item.statusAtual) ? 'contrato_gerado' : item.statusAtual);

        await tx`
          UPDATE cotacoes
          SET status = ${restoredStatus},\n              client_data = ${JSON.stringify(cData)}::text::jsonb,\n              updated_at = NOW()
          WHERE id = ${item.cotacaoId}
        `;
      });

      purgedCount++;

      // 2. Tenta reconciliar cobrança legítima com Asaas pós-criação da proposta
      const syncResult = await reconcileAsaasForQuote(item.cotacaoId);
      const isReconciled = syncResult.ok && syncResult.updated;
      if (isReconciled) {
        reconciledCount++;
      }

      details.push({
        cotacaoId: item.cotacaoId,
        clientName: item.clientName,
        statusBefore: item.statusAtual,
        statusAfter: syncResult.statusAfter || 'assinado',
        purged: true,
        reconciled: isReconciled,
        newChargeFound: syncResult.chargesFound > 0,
      });

      // Throttle de segurança para o Asaas
      await new Promise((r) => setTimeout(r, 150));
    } catch (err) {
      errorsCount++;
      details.push({
        cotacaoId: item.cotacaoId,
        clientName: item.clientName,
        statusBefore: item.statusAtual,
        statusAfter: item.statusAtual,
        purged: false,
        reconciled: false,
        newChargeFound: false,
        error: err instanceof Error ? err.message : 'Erro ao processar',
      });
    }
  }

  return {
    totalProcessed: targetItems.length,
    purgedCount,
    reconciledCount,
    errorsCount,
    dryRun: isDryRun,
    details,
  };
}

export interface SignedWithoutInvoiceAuditItem {
  cotacaoId: string;
  clientName: string;
  clientCpfCnpj: string;
  clientEmail: string | null;
  clientPhone: string | null;
  status: string;
  valor: number;
  cotacaoCriadaEm: string;
  assinadoEm: string | null;
  externalDocumentId: string | null;
  signUrl: string | null;
  signedFileUrl: string | null;
  partnerName: string | null;
}

export interface SignedWithoutInvoiceAuditResult {
  totalQuotesAudited: number;
  totalSignedWithoutInvoice: number;
  items: SignedWithoutInvoiceAuditItem[];
}

export interface GenerateInvoicesBatchResult {
  totalProcessed: number;
  generatedCount: number;
  errorsCount: number;
  details: Array<{
    cotacaoId: string;
    clientName: string;
    ok: boolean;
    checkoutId?: string;
    linkBoleto?: string;
    dueDate?: string;
    error?: string;
  }>;
}

/**
 * Audita o banco de dados em busca de cotações com contrato formalmente assinado
 * (via ZapSign ou metadados de assinatura), mas que ainda não possuem fatura/ordem
 * de pagamento gerada no Asaas.
 */
export async function auditSignedQuotesWithoutInvoice(): Promise<SignedWithoutInvoiceAuditResult> {
  const [{ totalCount }] = await sql<Array<{ totalCount: number }>>`
    SELECT COUNT(*)::int AS "totalCount" FROM cotacoes
  `;

  const rows = await sql<Array<{
    cotacao_id: string;
    client_name: string | null;
    client_cpf_cnpj: string | null;
    client_email: string | null;
    client_phone: string | null;
    status: string;
    valor: number | null;
    cotacao_criada_em: string;
    assinado_em: string | null;
    external_document_id: string | null;
    sign_url: string | null;
    signed_file_url: string | null;
    partner_name: string | null;
  }>>`
    SELECT
      c.id AS cotacao_id,
      c.client_name,
      c.client_cpf_cnpj,
      c.client_email,
      c.client_phone,
      c.status,
      COALESCE(c.premio_final, c.premio_calculado) AS valor,
      c.created_at::text AS cotacao_criada_em,
      COALESCE(
        sd.signed_at::text,
        c.client_data->>'assinadoEm',
        c.client_data->>'signedAt'
      ) AS assinado_em,
      sd.external_document_id,
      sd.sign_url,
      COALESCE(sd.signed_file_url, c.client_data->>'signedFileUrl', c.client_data->>'contratoPdf') AS signed_file_url,
      COALESCE(part.nome_fantasia, part.razao_social) AS partner_name
    FROM cotacoes c
    JOIN partners part ON part.id = c.partner_id
    LEFT JOIN signature_documents sd ON sd.cotacao_id = c.id AND sd.status = 'signed'
    WHERE (
      -- Contrato assinado (status 'assinado' ou documento ZapSign 'signed' ou data de assinatura)
      c.status = 'assinado'
      OR sd.status = 'signed'
      OR c.client_data->>'assinadoEm' IS NOT NULL
      OR c.client_data->>'signedFileUrl' IS NOT NULL
    )
    -- Exclui status de cancelamento/desistência ou já quitadas/emitidas
    AND c.status NOT IN ('recusada', 'expirada', 'aprovada', 'emitida', 'ativa', 'active')
    -- NÃO possui ordem de pagamento quitada ou ativa
    AND NOT EXISTS (
      SELECT 1 FROM payment_orders po
      WHERE po.cotacao_id = c.id
        AND po.status IN ('paid', 'confirmed', 'received')
    )
    -- E NÃO possui checkoutId ativo registrado
    AND (
      c.client_data->>'checkoutId' IS NULL 
      OR c.client_data->>'checkoutId' = ''
    )
    -- E não possui parcelas ativas gravadas
    AND NOT EXISTS (
      SELECT 1 FROM payment_installments pi
      WHERE pi.cotacao_id = c.id
    )
    ORDER BY c.created_at DESC
  `;

  const items: SignedWithoutInvoiceAuditItem[] = rows.map((r) => ({
    cotacaoId: r.cotacao_id,
    clientName: r.client_name || 'Não informado',
    clientCpfCnpj: r.client_cpf_cnpj || 'Não informado',
    clientEmail: r.client_email,
    clientPhone: r.client_phone,
    status: r.status,
    valor: Number(r.valor || 0),
    cotacaoCriadaEm: r.cotacao_criada_em,
    assinadoEm: r.assinado_em,
    externalDocumentId: r.external_document_id,
    signUrl: r.sign_url,
    signedFileUrl: r.signed_file_url,
    partnerName: r.partner_name,
  }));

  return {
    totalQuotesAudited: Number(totalCount || 0),
    totalSignedWithoutInvoice: items.length,
    items,
  };
}

/**
 * Gera as faturas no Asaas em lote para cotações que possuem contrato assinado
 * mas que ainda não tiveram suas cobranças emitidas.
 */
export async function generateInvoicesForSignedQuotesBatch(options: {
  ids?: string[];
} = {}): Promise<GenerateInvoicesBatchResult> {
  const audit = await auditSignedQuotesWithoutInvoice();
  let targetItems = audit.items;

  if (options.ids && options.ids.length > 0) {
    const idSet = new Set(options.ids);
    targetItems = targetItems.filter((i) => idSet.has(i.cotacaoId));
  }

  let generatedCount = 0;
  let errorsCount = 0;
  const details: GenerateInvoicesBatchResult['details'] = [];

  for (const item of targetItems) {
    try {
      const result = await generateAsaasPaymentForQuote(item.cotacaoId, {
        isManualAdmin: true,
      });

      if (result.ok && result.checkoutId) {
        generatedCount++;
        details.push({
          cotacaoId: item.cotacaoId,
          clientName: item.clientName,
          ok: true,
          checkoutId: result.checkoutId,
          linkBoleto: result.linkBoleto,
          dueDate: result.dueDate,
        });
      } else {
        errorsCount++;
        details.push({
          cotacaoId: item.cotacaoId,
          clientName: item.clientName,
          ok: false,
          error: result.error || 'Falha ao emitir cobrança no Asaas',
        });
      }

      // Throttle de segurança de 200ms entre as requisições para o Asaas
      await new Promise((r) => setTimeout(r, 200));
    } catch (err) {
      errorsCount++;
      details.push({
        cotacaoId: item.cotacaoId,
        clientName: item.clientName,
        ok: false,
        error: err instanceof Error ? err.message : 'Erro interno ao gerar cobrança',
      });
    }
  }

  return {
    totalProcessed: targetItems.length,
    generatedCount,
    errorsCount,
    details,
  };
}

export interface SanitizeOrphanInstallmentsOptions {
  cotacaoId?: string;
  limit?: number;
}

export interface SanitizeOrphanInstallmentsDetail {
  cotacaoId: string;
  clientName?: string;
  motivo: string;
  installmentsBefore: number;
  installmentsAfter: number;
  purgedInstallmentsCount: number;
  reconcileResult: AsaasReconcileQuoteResult;
  ok: boolean;
  error?: string;
}

export interface SanitizeOrphanInstallmentsResult {
  totalProcessed: number;
  totalPurged: number;
  errorsCount: number;
  durationMs: number;
  details: SanitizeOrphanInstallmentsDetail[];
}

/**
 * Saneia parcelas órfãs ou duplicadas no banco de dados.
 * Varre cotações que possuem mais de uma parcela com installment_number = 1,
 * soma de parcelas divergente do valor total esperado ou parcelas adicionais espúrias,
 * invocando `reconcileAsaasForQuote` para reconciliar com o Asaas e expurgar as parcelas fantasmas.
 */
export async function sanitizeAllOrphanInstallments(
  options: SanitizeOrphanInstallmentsOptions = {}
): Promise<SanitizeOrphanInstallmentsResult> {
  const startTime = Date.now();
  const limit = Math.max(1, Math.min(options.limit || 100, 200));

  const targetQuotes = await sql<Array<{
    cotacao_id: string;
    client_name: string | null;
    total_installments: number;
    count_inst_1: number;
    expected_total: number;
    sum_installments: number;
    installment_count: number | null;
    distinct_carnets: number;
    has_null_carnet: boolean;
  }>>`
    SELECT
      c.id AS cotacao_id,
      c.client_name,
      COUNT(pi.id)::int AS total_installments,
      COUNT(*) FILTER (WHERE pi.installment_number = 1)::int AS count_inst_1,
      COALESCE(po.amount_total, c.premio_final, c.premio_calculado, 0)::float AS expected_total,
      COALESCE(SUM(pi.amount), 0)::float AS sum_installments,
      po.installment_count,
      COUNT(DISTINCT pi.external_installment_id)::int AS distinct_carnets,
      EXISTS(SELECT 1 FROM payment_installments pi2 WHERE pi2.cotacao_id = c.id AND pi2.external_installment_id IS NULL) AS has_null_carnet
    FROM cotacoes c
    JOIN payment_installments pi ON pi.cotacao_id = c.id AND pi.provider = 'asaas'
    LEFT JOIN payment_orders po ON po.cotacao_id = c.id
    WHERE 1=1
      -- Modelo entrada + saldo tem, por definição, entrada avulsa + carnê: não é "órfã".
      AND COALESCE(po.billing_model, 'legacy') <> 'boleto_entry_balance_v2'
      ${options.cotacaoId ? sql`AND c.id = ${options.cotacaoId}` : sql``}
    GROUP BY c.id, c.client_name, po.amount_total, c.premio_final, c.premio_calculado, po.installment_count
    HAVING
      -- Mais de uma parcela com installment_number = 1
      COUNT(*) FILTER (WHERE pi.installment_number = 1) > 1
      -- Ou quantidade de parcelas maior que a contagem configurada na ordem
      OR (po.installment_count IS NOT NULL AND po.installment_count > 0 AND COUNT(pi.id) > po.installment_count)
      -- Ou soma de valores das parcelas divergente do valor total esperado da apólice
      OR (
        COUNT(pi.id) > 1
        AND COALESCE(po.amount_total, c.premio_final, c.premio_calculado, 0) > 0
        AND ABS(SUM(pi.amount) - COALESCE(po.amount_total, c.premio_final, c.premio_calculado, 0)) > 1.00
      )
      -- Ou múltiplos carnês distintos vinculados à mesma cotação
      OR (COUNT(DISTINCT pi.external_installment_id) > 1)
      -- Ou coexistência de carnê parcelado com cobrança avulsa (external_installment_id IS NULL)
      OR (
        COUNT(DISTINCT pi.external_installment_id) >= 1
        AND COUNT(*) FILTER (WHERE pi.external_installment_id IS NULL) > 0
        AND COUNT(pi.id) > 1
      )
    ORDER BY c.created_at DESC
    LIMIT ${limit}
  `;

  let totalPurged = 0;
  let errorsCount = 0;
  const details: SanitizeOrphanInstallmentsDetail[] = [];

  for (const row of targetQuotes) {
    const motivos: string[] = [];
    if (row.count_inst_1 > 1) {
      motivos.push(`Mais de uma parcela com número 1 (${row.count_inst_1} parcelas)`);
    }
    if (row.installment_count && row.total_installments > row.installment_count) {
      motivos.push(`Total de ${row.total_installments} parcelas excede o esperado (${row.installment_count})`);
    }
    if (row.expected_total > 0 && Math.abs(row.sum_installments - row.expected_total) > 1.00) {
      motivos.push(`Soma das parcelas (R$ ${row.sum_installments.toFixed(2)}) diverge do valor esperado (R$ ${row.expected_total.toFixed(2)})`);
    }
    if (row.distinct_carnets > 1) {
      motivos.push(`Múltiplos identificadores de carnê no Asaas (${row.distinct_carnets})`);
    }
    if (row.has_null_carnet && row.distinct_carnets >= 1 && row.total_installments > 1) {
      motivos.push('Cobrança avulsa prévia coexistindo com carnê parcelado');
    }

    try {
      const reconcileResult = await reconcileAsaasForQuote(row.cotacao_id);

      const [afterRow] = await sql<Array<{ count: number }>>`
        SELECT COUNT(*)::int AS count
        FROM payment_installments
        WHERE cotacao_id = ${row.cotacao_id}
      `;
      const installmentsAfter = afterRow?.count ?? 0;
      const purged = Math.max(0, row.total_installments - installmentsAfter);

      if (purged > 0) {
        totalPurged += purged;
      }

      details.push({
        cotacaoId: row.cotacao_id,
        clientName: row.client_name || undefined,
        motivo: motivos.join('; ') || 'Divergência detectada nas parcelas',
        installmentsBefore: row.total_installments,
        installmentsAfter,
        purgedInstallmentsCount: purged,
        reconcileResult,
        ok: reconcileResult.ok,
        error: reconcileResult.error,
      });

      if (!reconcileResult.ok) {
        errorsCount++;
      }

      // Throttle de segurança de 150ms para chamadas de API Asaas
      await new Promise((r) => setTimeout(r, 150));
    } catch (err) {
      errorsCount++;
      const errorMessage = err instanceof Error ? err.message : 'Erro ao sanear parcelas';
      logger.error({ err, cotacaoId: row.cotacao_id }, 'asaas.sanitize_orphan_installments.error');

      details.push({
        cotacaoId: row.cotacao_id,
        clientName: row.client_name || undefined,
        motivo: motivos.join('; ') || 'Divergência detectada nas parcelas',
        installmentsBefore: row.total_installments,
        installmentsAfter: row.total_installments,
        purgedInstallmentsCount: 0,
        reconcileResult: {
          ok: false,
          cotacaoId: row.cotacao_id,
          statusBefore: 'unknown',
          statusAfter: 'unknown',
          updated: false,
          paid: false,
          chargesFound: 0,
          error: errorMessage,
        },
        ok: false,
        error: errorMessage,
      });
    }
  }

  logger.info(
    {
      totalProcessed: targetQuotes.length,
      totalPurged,
      errorsCount,
      durationMs: Date.now() - startTime,
    },
    'asaas.sanitize_orphan_installments.finished'
  );

  return {
    totalProcessed: targetQuotes.length,
    totalPurged,
    errorsCount,
    durationMs: Date.now() - startTime,
    details,
  };
}
