import { NextRequest, NextResponse, after } from 'next/server';
import { ensureSchema } from '@/lib/schema';
import { sql } from '@/lib/pg';
import { logger } from '@/lib/logger';
import { ensureSaleForPaidQuote, handleAsaasPaymentRefund } from '@/lib/insurance-ops';
import { verifyWebhookToken } from '@/lib/webhook-auth';
import { notifyWorkSystemEvent } from '@/lib/worksystem-sync';
import { dispatchDomainEvent } from '@/lib/triggers/dispatcher';
import { getAsaasConfig } from '@/lib/system-settings';
import { handleSplitEvent } from '@/lib/split/webhook';
import { BILLING_MODELS, isV2Model, resolveEffectivePaymentDate, shouldKeepPaidStatus } from '@/lib/billing-v2/rules';
import { handleV2PaidEventGuard, handleV2SideEvents, issueBalanceAfterEntryPaid } from '@/lib/billing-v2/webhook-v2';
import {
  buildHeldMessage,
  getWebhookReplayCutoff,
  isBeforeReplayCutoff,
  parseAsaasEventDate,
} from '@/lib/webhook-replay-guard';

/**
 * Executa tarefas em background desacopladas da resposta HTTP ao Asaas.
 * Utiliza o hook `after` nativo do Next.js 15+ para garantir que o Asaas
 * receba HTTP 200 em < 250ms, evitando timeouts (> 5s) e interrupções da fila.
 */
function runInBackground(task: () => Promise<void>) {
  try {
    after(task);
  } catch {
    // Fallback caso executado fora do contexto de request do Next.js (ex: workers ou testes)
    setImmediate(() => {
      task().catch((err) => logger.error({ err }, 'asaas.webhook.background_task_failed'));
    });
  }
}

function normalizeAsaasStatus(value: string | null | undefined) {
  return String(value || '').toLowerCase();
}

function isPaidEvent(event: string) {
  return event === 'PAYMENT_RECEIVED' || event === 'PAYMENT_CONFIRMED';
}

function isOverdueEvent(event: string) {
  return event === 'PAYMENT_OVERDUE';
}

function isRefundedEvent(event: string) {
  return event === 'PAYMENT_REFUNDED';
}

// PAYMENT_DELETED não é estorno: o próprio sistema exclui cobranças no Asaas ao regerar a
// fatura, ao cancelar apenas a parcela vencida (inadimplência) ou pelo painel de boletos.
// Tratar como estorno cancelava a apólice inteira, estornava comissões e cancelava a cotação.
function isDeletedEvent(event: string): boolean {
  return event === 'PAYMENT_DELETED';
}

// Recalcula o pedido após exclusão de uma cobrança, ignorando parcelas canceladas.
// Retorna null para manter o status atual do pedido.
function resolveOrderStatusAfterDeletion(
  summary: { active_count: number; paid_count: number } | null | undefined
): string | null {
  if (!summary) return null;
  if (summary.active_count === 0) return 'cancelled';
  if (summary.paid_count >= summary.active_count) return 'paid';
  if (summary.paid_count > 0) return 'partially_paid';
  return null;
}

// payment.pixTransaction vem como objeto ({ encodedImage, payload, expirationDate, ... }) na
// maioria dos eventos da Asaas, não como URL — gravar o objeto direto na coluna TEXT quebraria
// o parâmetro do postgres.js. Extrai o payload (copia-e-cola do Pix) quando disponível.
function extractPixPayload(pixTransaction: unknown): string | null {
  if (!pixTransaction) return null;
  if (typeof pixTransaction === 'string') return pixTransaction;
  if (typeof pixTransaction === 'object') {
    const obj = pixTransaction as Record<string, unknown>;
    if (typeof obj.payload === 'string') return obj.payload;
    if (typeof obj.qrCode === 'string') return obj.qrCode;
  }
  return null;
}

export async function GET() {
  return NextResponse.json({
    ok: true,
    service: 'DuoLife Hub - Asaas Webhook Service',
    status: 'active',
    methodAllowed: ['POST'],
    message: 'Endpoint ativo e pronto para receber notificações de webhook do Asaas.',
    timestamp: new Date().toISOString(),
  });
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'Allow': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, asaas-access-token, Authorization',
    },
  });
}

export async function POST(req: NextRequest) {
  let webhookEventId: string | null = null;
  try {
    await ensureSchema();
    const rawAuthHeader = req.headers.get('asaas-access-token');
    const asaasCfg = await getAsaasConfig();
    const secret = asaasCfg.webhookSecret || process.env.ASAAS_WEBHOOK_SECRET;

    const requestHeaders: Record<string, string> = {};
    req.headers.forEach((val, key) => {
      if (!['authorization', 'asaas-access-token'].includes(key.toLowerCase())) {
        requestHeaders[key] = val;
      }
    });

    const payload = await req.json().catch(() => ({}));
    const event = payload?.event;
    const payment = payload?.payment;

    // Fail-closed com auditoria explícita:
    // Sem secret configurado ou token divergente, rejeita com 401 e audita em webhook_events
    if (!verifyWebhookToken(rawAuthHeader, secret)) {
      const reason = !secret
        ? 'Secret do webhook não configurado no DuoLife Hub (ASAAS_WEBHOOK_SECRET ausente no banco e no ambiente)'
        : !rawAuthHeader
          ? 'Cabeçalho asaas-access-token ausente na requisição'
          : 'Token do cabeçalho asaas-access-token não confere com o segredo configurado';

      logger.warn(
        {
          ip: req.headers.get('x-forwarded-for') || req.headers.get('cf-connecting-ip'),
          hasSecretConfigured: Boolean(secret),
          hasHeaderProvided: Boolean(rawAuthHeader),
          reason,
        },
        'Asaas Webhook unauthorized attempt'
      );

      // Grava tentativa não autorizada na auditoria para visibilidade imediata no painel admin
      try {
        await sql`
          INSERT INTO webhook_events (
            provider,
            event_type,
            external_id,
            signature_valid,
            payload,
            request_headers,
            processed,
            error_message
          )
          VALUES (
            'asaas',
            ${event || 'UNAUTHORIZED_ATTEMPT'},
            ${payment?.id ? String(payment.id) : null},
            false,
            ${JSON.stringify(payload)}::jsonb,
            ${JSON.stringify(requestHeaders)}::jsonb,
            false,
            ${reason}
          )
        `;
      } catch (auditErr) {
        logger.error({ auditErr }, 'Falha ao registrar tentativa não autorizada na auditoria');
      }

      return NextResponse.json({ error: 'Unauthorized', message: reason }, { status: 401 });
    }

    if (!payment || !payment.id) {
      logger.info({ event, payload }, 'Asaas Webhook ping/teste recebido sem payment');
      return NextResponse.json({ ok: true, ignored: true, message: 'Ping ou evento de teste reconhecido com sucesso' });
    }

    const eventKey = payload.id ? String(payload.id) : `${event}:${payment.id}:${payment.status || ''}`;

    // Proteção Anti-Replay / Idempotência:
    // Se o evento exato já foi processado com sucesso, descarta reprocessamento duplicado
    const [existingProcessed] = await sql<{ id: string }[]>`
      SELECT id FROM webhook_events
      WHERE provider = 'asaas' AND external_id = ${eventKey} AND processed = true
      LIMIT 1
    `;
    if (existingProcessed) {
      logger.info({ eventKey }, 'Asaas Webhook replay descartado (evento já processado)');
      return NextResponse.json({ ok: true, ignored: true, message: 'Evento já processado com sucesso' });
    }

    // Trava de reexecução: eventos ocorridos antes do marco da correção dos webhooks (falharam
    // com 500 e voltam ao reativar a fila do Asaas) são apenas registrados, nunca executados.
    const replayCutoff = await getWebhookReplayCutoff();
    const eventDate = parseAsaasEventDate(payload?.dateCreated);
    const heldMessage =
      eventDate && replayCutoff && isBeforeReplayCutoff(eventDate, replayCutoff)
        ? buildHeldMessage(eventDate, replayCutoff)
        : null;

    const [webhookEvent] = await sql<{ id: string }[]>`
      INSERT INTO webhook_events (
        provider,
        event_type,
        external_id,
        signature_valid,
        payload,
        request_headers,
        processed,
        error_message
      )
      VALUES (
        'asaas',
        ${event},
        ${eventKey},
        true,
        ${JSON.stringify(payload)}::jsonb,
        ${JSON.stringify(requestHeaders)}::jsonb,
        false,
        ${heldMessage}
      )
      -- O índice único idx_webhook_events_provider_external_id é PARCIAL (WHERE external_id IS NOT NULL):
      -- sem o mesmo predicado aqui, o PostgreSQL não infere o índice e o INSERT falha (42P10).
      ON CONFLICT (provider, external_id) WHERE external_id IS NOT NULL DO NOTHING
      RETURNING id
    `;

    if (!webhookEvent) {
      logger.info({ eventKey }, 'Asaas Webhook replay concorrente descartado via unique constraint');
      return NextResponse.json({ ok: true, ignored: true, message: 'Evento já registrado ou em processamento' });
    }

    webhookEventId = webhookEvent.id;

    if (heldMessage) {
      logger.warn(
        { eventKey, event, paymentId: payment.id, eventDate, replayCutoff },
        'asaas.webhook.held_before_cutoff'
      );
      return NextResponse.json({ ok: true, held: true, message: heldMessage });
    }

    // Eventos de split (PAYMENT_SPLIT_*): só registram no log do split; nunca alteram fatura, cotação ou venda.
    if (typeof event === 'string' && event.startsWith('PAYMENT_SPLIT_')) {
      if (await handleSplitEvent(event, payment, { ...payload, ...(payload?.additionalInfo && typeof payload.additionalInfo === 'object' ? payload.additionalInfo : {}) })) {
        await sql`
          UPDATE webhook_events
          SET processed = true, error_message = NULL
          WHERE id = ${webhookEventId}
        `.catch(() => null);
        return NextResponse.json({ ok: true, split: true });
      }
    }

    const paymentStatus = normalizeAsaasStatus(payment.status);

    const installments = await sql<{
      id: string;
      payment_order_id: string;
      cotacao_id: string;
      client_id: string | null;
      external_installment_id: string | null;
      installment_number: number;
      status: string | null;
      billing_role: string | null;
      billing_model: string | null;
      order_installment_count: number | null;
    }[]>`
      SELECT
        pi.id,
        pi.payment_order_id,
        pi.cotacao_id,
        pi.client_id,
        pi.external_installment_id,
        pi.installment_number,
        pi.status,
        pi.billing_role,
        po.billing_model,
        po.installment_count AS order_installment_count
      FROM payment_installments pi
      LEFT JOIN payment_orders po ON po.id = pi.payment_order_id
      WHERE pi.provider = 'asaas'
        AND pi.external_payment_id = ${payment.id}
      LIMIT 1
    `;

    const installment = installments[0];
    // Arquitetura v2 (mesmas regras de webhook-processor.ts): decisões pelo billing_model persistido.
    const billingModel = installment?.billing_model || BILLING_MODELS.LEGACY;
    // Cobrança já paga só deixa de ser paga por estorno/chargeback, nunca por OVERDUE/UPDATED atrasado.
    const keepPaidStatus = Boolean(installment && shouldKeepPaidStatus(installment.status, event));
    const effectivePaymentDate = isPaidEvent(event) ? resolveEffectivePaymentDate(payment) : null;
    const isBankSlipCancelled = event === 'PAYMENT_BANK_SLIP_CANCELLED';

    if (installment) {
      await sql`
        UPDATE payment_installments
        SET
          status = CASE
            WHEN ${isDeletedEvent(event)} AND LOWER(COALESCE(status, '')) IN ('received', 'confirmed', 'received_in_cash', 'paid') THEN status
            WHEN ${isDeletedEvent(event)} THEN 'cancelled'
            WHEN ${keepPaidStatus} THEN status
            WHEN ${isBankSlipCancelled} THEN status
            ELSE ${paymentStatus || normalizeAsaasStatus(event)}
          END,
          effective_payment_date = COALESCE(${effectivePaymentDate}::date, effective_payment_date),
          bank_slip_cancelled_at = CASE WHEN ${isBankSlipCancelled} THEN COALESCE(bank_slip_cancelled_at, NOW()) ELSE bank_slip_cancelled_at END,
          net_amount = COALESCE(${Number(payment.netValue) || null}, net_amount),
          due_date = COALESCE(${payment.dueDate || null}, due_date),
          paid_at = CASE
            WHEN ${isPaidEvent(event)} THEN COALESCE(paid_at, NOW())
            ELSE paid_at
          END,
          invoice_url = COALESCE(${payment.invoiceUrl || null}, invoice_url),
          bank_slip_url = COALESCE(${payment.bankSlipUrl || null}, bank_slip_url),
          pix_qr_code_url = COALESCE(${extractPixPayload(payment.pixTransaction)}, pix_qr_code_url),
          raw_payload = ${JSON.stringify(payment)}::jsonb,
          updated_at = NOW()
        WHERE id = ${installment.id}
      `;

      const [summary] = await sql<{
        total_count: number;
        active_count: number;
        paid_count: number;
        paid_amount: number;
        latest_due_date: string | null;
      }[]>`
        SELECT
          COUNT(*)::int AS total_count,
          COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) NOT IN ('cancelled', 'canceled', 'deleted'))::int AS active_count,
          COUNT(*) FILTER (WHERE LOWER(status) IN ('received', 'confirmed', 'received_in_cash', 'paid'))::int AS paid_count,
          COALESCE(SUM(amount) FILTER (WHERE LOWER(status) IN ('received', 'confirmed', 'received_in_cash', 'paid')), 0)::numeric AS paid_amount,
          MAX(due_date)::text AS latest_due_date
        FROM payment_installments
        WHERE payment_order_id = ${installment.payment_order_id}
      `;

      // No modelo entrada + saldo o total esperado é o cronograma completo (o saldo só existe no
      // Asaas após a entrada), para não marcar a ordem como "paga" com apenas a entrada.
      const expectedTotal =
        billingModel === BILLING_MODELS.BOLETO_ENTRY_BALANCE_V2
          ? Math.max(summary.total_count, Number(installment.order_installment_count) || 0)
          : summary.total_count;

      const orderStatus: string | null = isDeletedEvent(event)
        ? resolveOrderStatusAfterDeletion(summary)
        : isRefundedEvent(event)
        ? 'refunded'
        : isOverdueEvent(event) && !keepPaidStatus
          ? 'overdue'
          : summary.paid_count >= expectedTotal
            ? 'paid'
            : summary.paid_count > 0
              ? 'partially_paid'
              : paymentStatus || 'pending';

      await sql`
        UPDATE payment_orders
        SET
          status = COALESCE(${orderStatus}, status),
          paid_installments = ${summary.paid_count},
          paid_amount = ${Number(summary.paid_amount) || 0},
          due_date = COALESCE(${payment.dueDate || summary.latest_due_date || null}, due_date),
          invoice_url = COALESCE(${payment.invoiceUrl || null}, invoice_url),
          bank_slip_url = COALESCE(${payment.bankSlipUrl || null}, bank_slip_url),
          pix_qr_code_url = COALESCE(${extractPixPayload(payment.pixTransaction)}, pix_qr_code_url),
          raw_payload = ${JSON.stringify(payment)}::jsonb,
          updated_at = NOW()
        WHERE id = ${installment.payment_order_id}
      `;
    }

    // Eventos complementares (todos os modelos): chargeback, estornos parciais, análise de risco,
    // cancelamento do registro bancário. Apenas registram ocorrências — nunca cancelam contratos.
    await handleV2SideEvents({ event, payment, installment: installment || null, billingModel });

    // Modelos v2: estorno total NÃO cancela o contrato automaticamente; fica registrado para análise.
    // Contratos legados preservam o comportamento anterior (handleAsaasPaymentRefund abaixo).
    if (isRefundedEvent(event) && isV2Model(billingModel)) {
      if (webhookEventId) {
        await sql`
          UPDATE webhook_events
          SET processed = true, error_message = NULL
          WHERE id = ${webhookEventId}
        `.catch(() => null);
      }
      return NextResponse.json({ success: true, message: 'Estorno registrado e encaminhado para análise administrativa' });
    }

    // Tratamento prioritário de estorno/devolução (somente PAYMENT_REFUNDED; PAYMENT_DELETED não cancela a apólice)
    if (isRefundedEvent(event)) {
      const refundCotacaoId =
        installment?.cotacao_id ||
        (payment.externalReference && /^[0-9a-f-]{36}$/i.test(payment.externalReference)
          ? payment.externalReference
          : null);

      if (refundCotacaoId) {
        await handleAsaasPaymentRefund(refundCotacaoId, event);

        if (webhookEventId) {
          await sql`
            UPDATE webhook_events
            SET processed = true, error_message = NULL
            WHERE id = ${webhookEventId}
          `.catch(() => null);
        }

        return NextResponse.json({ success: true, refunded: true, cotacaoId: refundCotacaoId });
      }
    }

    // Apenas nos importamos com pagamentos confirmados ou recebidos
    if (isPaidEvent(event)) {
      
      // 1. Encontra a cotação vinculada a este pagamento
      let cotacao: {
        id: string;
        client_id: string | null;
        partner_id: string;
        product_id: string;
        importancia_segurada: number;
        status: string;
        premio_final: number | null;
        premio_calculado: number | null;
      } | undefined;

      // Se já temos a cotação identificada pela parcela, busca diretamente por ID
      if (installment?.cotacao_id) {
        const [directCotacao] = await sql<{
          id: string;
          client_id: string | null;
          partner_id: string;
          product_id: string;
          importancia_segurada: number;
          status: string;
          premio_final: number | null;
          premio_calculado: number | null;
          created_at: string | Date;
        }[]>`
          SELECT id, client_id, partner_id, product_id, importancia_segurada, status, premio_final, premio_calculado, created_at 
          FROM cotacoes 
          WHERE id = ${installment.cotacao_id}
          LIMIT 1
        `;
        cotacao = directCotacao;
      }

      // Se há externalReference, busca prioritariamente pela cotação exata
      if (!cotacao && payment.externalReference) {
        const [refCotacao] = await sql<{
          id: string;
          client_id: string | null;
          partner_id: string;
          product_id: string;
          importancia_segurada: number;
          status: string;
          premio_final: number | null;
          premio_calculado: number | null;
          created_at: string | Date;
        }[]>`
          SELECT id, client_id, partner_id, product_id, importancia_segurada, status, premio_final, premio_calculado, created_at 
          FROM cotacoes 
          WHERE id = ${payment.externalReference}
          LIMIT 1
        `;
        if (refCotacao) {
          cotacao = refCotacao;
        }
      }

      // Se não encontrou por parcela ou externalReference, busca por checkoutId, parcelamento ou ordens
      if (!cotacao) {
        const [matchingCotacao] = await sql<{
          id: string;
          client_id: string | null;
          partner_id: string;
          product_id: string;
          importancia_segurada: number;
          status: string;
          premio_final: number | null;
          premio_calculado: number | null;
          created_at: string | Date;
        }[]>`
          SELECT id, client_id, partner_id, product_id, importancia_segurada, status, premio_final, premio_calculado, created_at 
          FROM cotacoes 
          WHERE (
            client_data->>'checkoutId' = ${payment.id}
            OR client_data->>'externalInstallmentId' = ${payment.installment || null}
            OR EXISTS (
              SELECT 1
              FROM payment_orders po
              WHERE po.cotacao_id = cotacoes.id
                AND (
                  po.external_payment_id = ${payment.id}
                  OR po.external_installment_id = ${payment.installment || null}
                )
            )
          )
          LIMIT 1
        `;
        cotacao = matchingCotacao;
      }

      // Validação temporal: se cotação foi localizada, confirma que a cobrança não foi criada antes dela
      if (cotacao && payment.dateCreated) {
        const paymentCreatedMs = new Date(payment.dateCreated).getTime();
        const quoteCreatedMs = new Date((cotacao as any).created_at || 0).getTime();
        if (quoteCreatedMs > 0 && paymentCreatedMs < quoteCreatedMs - (24 * 60 * 60 * 1000)) {
          logger.warn(
            { paymentId: payment.id, paymentDateCreated: payment.dateCreated, cotacaoId: cotacao.id },
            'Asaas Webhook: Pagamento descartado por ter sido criado antes da cotação vigente'
          );
          if (webhookEventId) {
            await sql`
              UPDATE webhook_events
              SET processed = true, error_message = 'Ignorado: Cobrança criada antes da proposta'
              WHERE id = ${webhookEventId}
            `.catch(() => null);
          }
          return NextResponse.json({ ok: true, ignored: true, reason: 'Charge created before quote' });
        }
      }

      // Fallback estrito: se não encontrou cotação pelo ID exato da cobrança,
      // busca pela identificação do cliente no Asaas (customer ID) ou documento,
      // exigindo que a cotação tenha sido criada na mesma época e tenha valor compatível.
      const customerId = payment.customer || null;
      const cpfCnpj = payment.cpfCnpj || null;
      const cleanCpfCnpj = cpfCnpj ? String(cpfCnpj).replace(/\D/g, '') : null;

      if (!cotacao && (customerId || cpfCnpj)) {
        const [fallbackCotacao] = await sql<{
          id: string;
          client_id: string | null;
          partner_id: string;
          product_id: string;
          importancia_segurada: number;
          status: string;
          premio_final: number | null;
          premio_calculado: number | null;
          created_at: string | Date;
        }[]>`
          SELECT c.id, c.client_id, c.partner_id, c.product_id, c.importancia_segurada, c.status, c.premio_final, c.premio_calculado, c.created_at
          FROM cotacoes c
          LEFT JOIN insurance_clients ic ON ic.id = c.client_id
          LEFT JOIN payment_orders po ON po.cotacao_id = c.id
          WHERE (
            (${customerId}::text IS NOT NULL AND (
              c.client_data->>'clienteId' = ${customerId}
              OR c.client_data->>'asaasCustomerId' = ${customerId}
              OR po.provider_customer_id = ${customerId}
              OR ic.metadata->>'asaasCustomerId' = ${customerId}
            ))
            OR (${cpfCnpj}::text IS NOT NULL AND (
              c.client_cpf_cnpj = ${cpfCnpj}
              OR ic.document_number = ${cpfCnpj}
              OR (${cleanCpfCnpj}::text IS NOT NULL AND regexp_replace(c.client_cpf_cnpj, '\\D', '', 'g') = ${cleanCpfCnpj})
            ))
          )
          AND (
            c.status IN ('pagamento_gerado', 'assinado', 'contrato_gerado', 'enviada', 'rascunho')
            OR (c.status = 'aprovada' AND NOT EXISTS (SELECT 1 FROM sales s WHERE s.cotacao_id = c.id))
          )
          AND c.created_at <= (COALESCE(${payment.dateCreated}::timestamptz, NOW()) + interval '24 hours')
          ORDER BY c.created_at DESC
          LIMIT 1
        `;

        if (fallbackCotacao) {
          const quoteVal = Number(fallbackCotacao.premio_final || fallbackCotacao.premio_calculado || 0);
          const payVal = Number(payment.value || 0);
          const isTotalMatch = Math.abs(payVal - quoteVal) < 0.15;
          const isInstMatch = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].some(
            (n) => Math.abs(payVal - (quoteVal / n)) < 0.15
          );

          if (quoteVal > 0 && payVal > 0 && (isTotalMatch || isInstMatch)) {
            cotacao = fallbackCotacao;
            logger.info({ paymentId: payment.id, cotacaoId: cotacao.id, customer: payment.customer }, 'Asaas Webhook: cotação localizada por fallback com validação de valor e data');
          } else {
            logger.warn({ paymentId: payment.id, payVal, quoteVal }, 'Asaas Webhook: fallback descartado por incompatibilidade de valor');
          }
        }
      }

      if (!cotacao) {
        logger.warn({ paymentId: payment.id }, 'Asaas webhook: Nenhuma cotação associada a este pagamento confirmado');
        if (webhookEventId) {
          await sql`
            UPDATE webhook_events
            SET processed = false, error_message = 'Pendente: Cotação não localizada para pagamento confirmado'
            WHERE id = ${webhookEventId}
          `.catch(() => null);
        }
        return NextResponse.json(
          { success: false, error: 'Cotação não localizada para pagamento confirmado' },
          { status: 422 }
        );
      }

      // Pagamento sobre contrato cancelado (todos os modelos) ou entrada v2 fora do prazo: registra,
      // sinaliza e NÃO reativa automaticamente. Entrada v2 paga no prazo e confirmada depois é
      // validada contra o Asaas e pode ter o estado administrativo corrigido.
      const guard = await handleV2PaidEventGuard({
        cotacao: { id: cotacao.id, status: cotacao.status },
        installment: installment || null,
        billingModel,
        payment,
        effectivePaymentDate,
      });
      if (!guard.proceed) {
        if (webhookEventId) {
          await sql`
            UPDATE webhook_events
            SET processed = true, error_message = ${guard.message || null}
            WHERE id = ${webhookEventId}
          `.catch(() => null);
        }
        return NextResponse.json({ success: true, held: true, message: guard.message });
      }

      // Garante que a ordem de pagamento reflita a situação real de quitação (sem forçar quitação total em carnê parcelado)
      const [orderSummary] = await sql<{
        id: string;
        installment_count: number;
        paid_count: number;
        paid_amount: number;
        amount_total: number;
      }[]>`
        SELECT
          po.id,
          COALESCE(po.installment_count, 1)::int AS installment_count,
          COUNT(pi.id) FILTER (WHERE LOWER(pi.status) IN ('received', 'confirmed', 'received_in_cash', 'paid'))::int AS paid_count,
          COALESCE(SUM(pi.amount) FILTER (WHERE LOWER(pi.status) IN ('received', 'confirmed', 'received_in_cash', 'paid')), 0)::numeric AS paid_amount,
          COALESCE(po.amount_total, 0)::numeric AS amount_total
        FROM payment_orders po
        LEFT JOIN payment_installments pi ON pi.payment_order_id = po.id
        WHERE po.cotacao_id = ${cotacao.id}
        GROUP BY po.id, po.installment_count, po.amount_total
        LIMIT 1
      `;

      if (orderSummary) {
        const isInstallment = orderSummary.installment_count > 1;
        const paidCount = Math.max(orderSummary.paid_count, 1);
        const isFullyPaid = !isInstallment || paidCount >= orderSummary.installment_count;
        const newOrderStatus = isFullyPaid ? 'paid' : 'partially_paid';
        const paidAmountVal = isInstallment
          ? (Number(orderSummary.paid_amount) || Number(payment.value) || 0)
          : (Number(orderSummary.amount_total) || Number(payment.value) || 0);

        await sql`
          UPDATE payment_orders
          SET
            status = ${newOrderStatus},
            billing_type = COALESCE(${payment.billingType || null}, billing_type),
            paid_installments = ${isInstallment ? paidCount : 1},
            paid_amount = ${paidAmountVal},
            external_payment_id = COALESCE(external_payment_id, ${payment.id}),
            updated_at = NOW()
          WHERE id = ${orderSummary.id}
        `;
      }

      // Obtém o valor total da apólice (nunca apenas da parcela individual)
      const [orderRow] = await sql<{ amount_total: number }[]>`
        SELECT amount_total FROM payment_orders
        WHERE cotacao_id = ${cotacao.id}
        LIMIT 1
      `;

      const premioTotalApolice = Number(
        orderRow?.amount_total || cotacao.premio_final || cotacao.premio_calculado || payment.value
      );

      // Garante premio_final na cotação se estiver nulo (sem alterar status prematuramente antes da transação de venda)
      if (!cotacao.premio_final) {
        await sql`
          UPDATE cotacoes
          SET premio_final = ${premioTotalApolice}, updated_at = NOW()
          WHERE id = ${cotacao.id}
        `;
      }

      try {
        const sale = await ensureSaleForPaidQuote({
          cotacaoId: cotacao.id,
          clientId: cotacao.client_id,
          partnerId: cotacao.partner_id,
          productId: cotacao.product_id,
          importanciaSegurada: Number(cotacao.importancia_segurada) || 0,
          premioFinal: premioTotalApolice,
        });

        logger.info({ cotacaoId: cotacao.id, saleId: sale.saleId, created: sale.created }, 'Sale processed from webhook');

        // Modelo entrada + saldo: a confirmação da entrada aciona a emissão do saldo (idempotente;
        // falhas ficam para a rotina de recuperação do cron e nunca derrubam o webhook).
        if (guard.issueBalance && installment) {
          await issueBalanceAfterEntryPaid(installment.payment_order_id, effectivePaymentDate);
        }

        // Dispara gatilhos da árvore de decisão de forma assíncrona (background) para responder ao Asaas em < 250ms
        // e evitar timeouts (> 5s) e interrupção automática da fila no gateway.
        if (sale.created) {
          runInBackground(async () => {
            try {
              const [clientRow] = cotacao.client_id ? await sql<{ full_name: string; email: string; document_number: string; phone: string }[]>`
                SELECT full_name, email, document_number, phone FROM insurance_clients WHERE id = ${cotacao.client_id} LIMIT 1
              ` : [];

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
                parceiro: partnerRow ? {
                  id: cotacao.partner_id,
                  nome: partnerRow.nome,
                  email: partnerRow.email,
                  codigoVenda: partnerRow.codigo_venda,
                } : undefined,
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
              logger.error({ dispatchErr, cotacaoId: cotacao.id }, 'Falha ao despachar gatilhos para pagamento confirmado em background');
            }

            void notifyWorkSystemEvent({
              event: 'payment_confirmed',
              cotacao: { ...cotacao, status: 'aprovada' },
              linkBoleto: payment.invoiceUrl || payment.bankSlipUrl || null,
            });
          });
        }
      } catch (err) {
        logger.error({ err, cotacaoId: cotacao.id }, 'Error saving sale data from webhook');
        if (webhookEventId) {
          await sql`
            UPDATE webhook_events
            SET error_message = ${err instanceof Error ? err.message : 'Falha ao salvar dados de venda'}
            WHERE id = ${webhookEventId}
          `.catch(() => null);
        }
        return NextResponse.json({ error: 'Failed to process sale' }, { status: 500 });
      }
    } else if (isOverdueEvent(event) && installment?.cotacao_id) {
      // Dispara gatilho de fatura vencida em background para responder imediatamente ao Asaas
      runInBackground(async () => {
        try {
          const [cotacao] = await sql<any[]>`
            SELECT id, partner_id, client_id, client_name, client_email, client_cpf_cnpj, client_phone,
                   partner_user_id, premio_final, importancia_segurada, client_data
            FROM cotacoes
            WHERE id = ${installment.cotacao_id}
            LIMIT 1
          `;

          let clientRow: any = null;
          if (cotacao?.client_id) {
            const [c] = await sql<any[]>`
              SELECT full_name, email, document_number, phone
              FROM insurance_clients
              WHERE id = ${cotacao.client_id}
              LIMIT 1
            `;
            clientRow = c;
          }

          let partnerRow: any = null;
          if (cotacao?.partner_id) {
            const [p] = await sql<any[]>`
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
            partnerRow = p;
          }

          let vendedorRow: any = null;
          if (cotacao?.partner_user_id) {
            const [v] = await sql<any[]>`
              SELECT id, name AS nome, email
              FROM partner_users
              WHERE id = ${cotacao.partner_user_id}
              LIMIT 1
            `;
            vendedorRow = v;
          }

          const [saleRow] = await sql<any[]>`
            SELECT policy_number FROM sales WHERE cotacao_id = ${installment.cotacao_id} LIMIT 1
          `;

          const clientData = (cotacao?.client_data as Record<string, any>) || {};
          const clientName = clientRow?.full_name || cotacao?.client_name || clientData.nome || 'Cliente';
          const clientEmail = clientRow?.email || cotacao?.client_email || clientData.email;
          const clientDoc = clientRow?.document_number || cotacao?.client_cpf_cnpj || clientData.cpf || clientData.cnpj || '';
          const clientPhone = clientRow?.phone || cotacao?.client_phone || clientData.celular || clientData.telefone || '';

          await dispatchDomainEvent('FATURA_VENCIDA', {
            eventType: 'FATURA_VENCIDA',
            contextId: installment.cotacao_id,
            cliente: {
              nome: clientName,
              email: clientEmail,
              documento: clientDoc,
              telefone: clientPhone,
            },
            parceiro: partnerRow ? {
              id: cotacao.partner_id,
              nome: partnerRow.nome,
              email: partnerRow.email,
              codigoVenda: partnerRow.codigo_venda,
            } : undefined,
            vendedor: vendedorRow ? {
              id: vendedorRow.id,
              nome: vendedorRow.nome,
              email: vendedorRow.email,
            } : undefined,
            cotacao: cotacao ? {
              id: cotacao.id,
              premio_final: Number(cotacao.premio_final) || undefined,
              cobertura: Number(cotacao.importancia_segurada) || undefined,
              produto_nome: 'Seguro RC Profissional',
            } : undefined,
            transacao: {
              id: payment.id,
              valor: Number(payment.value) || 0,
              vencimento: payment.dueDate,
              forma_pagamento: payment.billingType,
              link_fatura: payment.invoiceUrl,
            },
            dados: {
              apolice_numero: saleRow?.policy_number,
            },
          });
        } catch (overdueErr) {
          logger.error({ overdueErr }, 'Falha ao despachar gatilho para fatura vencida em background');
        }
      });
    }

    await sql`
      UPDATE webhook_events
      SET processed = true, error_message = NULL
      WHERE id = ${webhookEvent.id}
    `;

    return NextResponse.json({ success: true });
  } catch (err) {
    if (webhookEventId) {
      await sql`
        UPDATE webhook_events
        SET error_message = ${err instanceof Error ? err.message : 'Internal Server Error'}
        WHERE id = ${webhookEventId}
      `.catch(() => null);
    }
    logger.error({ err }, 'asaas.webhook.failed');
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
