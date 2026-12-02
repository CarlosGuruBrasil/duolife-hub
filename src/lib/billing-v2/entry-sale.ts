/**
 * Confirmação da ENTRADA paga de um contrato boleto_entry_balance_v2 a partir da conciliação.
 *
 * O webhook é o caminho normal para transformar a entrada paga em venda. Quando ele se perde
 * (fila do Asaas interrompida, servidor fora do ar), a conciliação precisa chegar ao mesmo
 * resultado — e com as mesmas salvaguardas da v2 (handleV2PaidEventGuard): entrada paga fora do
 * prazo ou sobre contrato cancelado vira ocorrência para análise, sem venda e sem saldo.
 *
 * A emissão do saldo continua com o chamador; aqui apenas se decide se ela pode acontecer.
 */
import { sql } from '../pg';
import { logger } from '../logger';
import { ensureSaleForPaidQuote } from '../insurance-ops';
import { dispatchDomainEvent } from '../triggers/dispatcher';
import { BILLING_MODELS, PAID_STATUSES, resolveEffectivePaymentDate } from './rules';
import { handleV2PaidEventGuard } from './webhook-v2';

export interface EntrySaleResult {
  /** sale_created / sale_exists: venda garantida; held: salvaguarda segurou; skipped: sem dados. */
  action: 'sale_created' | 'sale_exists' | 'held' | 'skipped';
  /** Se o saldo pode ser emitido (decisão da salvaguarda da entrada). */
  issueBalance: boolean;
  effectivePaymentDate: string | null;
  saleId?: string;
  message?: string;
}

interface QuoteRow {
  id: string;
  client_id: string | null;
  partner_id: string;
  product_id: string;
  importancia_segurada: number | null;
  status: string;
  premio_final: number | null;
  premio_calculado: number | null;
}

export async function confirmV2EntrySale(params: {
  orderId: string;
  /** Cobrança da entrada como devolvida pelo Asaas (GET /payments/{id}). */
  entryCharge: Record<string, any>;
}): Promise<EntrySaleResult> {
  const { orderId, entryCharge } = params;
  const effectivePaymentDate = resolveEffectivePaymentDate(entryCharge);

  const [entry] = await sql<{ id: string; payment_order_id: string; cotacao_id: string; billing_role: string | null }[]>`
    SELECT id, payment_order_id, cotacao_id, billing_role
    FROM payment_installments
    WHERE payment_order_id = ${orderId} AND billing_role = 'entry'
    LIMIT 1
  `;
  if (!entry?.cotacao_id) {
    return { action: 'skipped', issueBalance: false, effectivePaymentDate, message: 'Entrada sem cotação vinculada' };
  }

  const [cotacao] = await sql<QuoteRow[]>`
    SELECT id, client_id, partner_id, product_id, importancia_segurada, status, premio_final, premio_calculado
    FROM cotacoes
    WHERE id = ${entry.cotacao_id}
    LIMIT 1
  `;
  if (!cotacao) {
    return { action: 'skipped', issueBalance: false, effectivePaymentDate, message: 'Cotação não localizada' };
  }

  const guard = await handleV2PaidEventGuard({
    cotacao: { id: cotacao.id, status: cotacao.status },
    installment: entry,
    billingModel: BILLING_MODELS.BOLETO_ENTRY_BALANCE_V2,
    payment: entryCharge,
    effectivePaymentDate,
  });
  if (!guard.proceed) {
    return { action: 'held', issueBalance: false, effectivePaymentDate, message: guard.message };
  }

  // Situação da ordem: o total esperado é o cronograma contratual completo (o saldo só existe no
  // Asaas depois da entrada), para nunca marcar a ordem como "paga" só com a entrada.
  const [order] = await sql<{ amount_total: number | null; installment_count: number | null; total_count: number; paid_count: number; paid_amount: number }[]>`
    SELECT
      po.amount_total,
      po.installment_count,
      COUNT(pi.id)::int AS total_count,
      COUNT(pi.id) FILTER (WHERE LOWER(COALESCE(pi.status, '')) IN ${sql(PAID_STATUSES)})::int AS paid_count,
      COALESCE(SUM(pi.amount) FILTER (WHERE LOWER(COALESCE(pi.status, '')) IN ${sql(PAID_STATUSES)}), 0)::numeric AS paid_amount
    FROM payment_orders po
    LEFT JOIN payment_installments pi ON pi.payment_order_id = po.id
    WHERE po.id = ${orderId}
    GROUP BY po.id, po.amount_total, po.installment_count
  `;
  if (order) {
    const expected = Math.max(Number(order.total_count) || 0, Number(order.installment_count) || 0);
    const paidCount = Number(order.paid_count) || 0;
    const orderStatus = paidCount >= expected && expected > 0 ? 'paid' : paidCount > 0 ? 'partially_paid' : null;
    if (orderStatus) {
      await sql`
        UPDATE payment_orders
        SET status = ${orderStatus},
            paid_installments = ${paidCount},
            paid_amount = ${Number(order.paid_amount) || 0},
            updated_at = NOW()
        WHERE id = ${orderId}
      `;
    }
  }

  const premioTotalApolice = Number(
    order?.amount_total || cotacao.premio_final || cotacao.premio_calculado || entryCharge.value || 0
  );
  if (!cotacao.premio_final && premioTotalApolice > 0) {
    await sql`UPDATE cotacoes SET premio_final = ${premioTotalApolice}, updated_at = NOW() WHERE id = ${cotacao.id}`;
  }

  const sale = await ensureSaleForPaidQuote({
    cotacaoId: cotacao.id,
    clientId: cotacao.client_id,
    partnerId: cotacao.partner_id,
    productId: cotacao.product_id,
    importanciaSegurada: Number(cotacao.importancia_segurada) || 0,
    premioFinal: premioTotalApolice,
  });

  logger.info(
    { cotacaoId: cotacao.id, orderId, saleId: sale.saleId, created: sale.created },
    'billing_v2.entry.sale_confirmed_by_reconcile'
  );

  if (sale.created) {
    await dispatchPagamentoConfirmado(cotacao, entryCharge, premioTotalApolice);
  }

  return {
    action: sale.created ? 'sale_created' : 'sale_exists',
    issueBalance: guard.issueBalance,
    effectivePaymentDate,
    saleId: sale.saleId,
  };
}

/** Mesmo evento que o webhook dispara ao criar a venda (e-mail de apólice ativa etc.). */
async function dispatchPagamentoConfirmado(cotacao: QuoteRow, payment: Record<string, any>, premioTotalApolice: number) {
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
        ? { id: cotacao.partner_id, nome: partnerRow.nome, email: partnerRow.email, codigoVenda: partnerRow.codigo_venda }
        : undefined,
      cotacao: {
        id: cotacao.id,
        status: 'aprovada',
        premio_final: premioTotalApolice,
        cobertura: Number(cotacao.importancia_segurada) || 0,
      },
      transacao: {
        id: payment.id,
        valor: Number(payment.value),
        vencimento: payment.dueDate,
        forma_pagamento: payment.billingType,
        link_fatura: payment.invoiceUrl,
      },
    });
  } catch (dispatchErr) {
    logger.error({ dispatchErr, cotacaoId: cotacao.id }, 'billing_v2.entry.dispatch_pagamento_confirmado_failed');
  }
}
