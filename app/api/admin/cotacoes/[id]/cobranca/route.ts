import { brParaIso } from '@/lib/format';
import { NextRequest } from 'next/server';
import { verifyAdminAuth, unauthorized } from '@/lib/auth';
import { sql } from '@/lib/pg';
import { parseJsonbField } from '@/lib/json-safe';
import { updateAsaasPayment } from '@/lib/asaas-charges';
import { generateAsaasPaymentForQuote } from '@/lib/asaas-service';
import { logger } from '@/lib/logger';
import { snapshotFromClientData } from '@/lib/pricing';
import { buildSplitForCharge } from '@/lib/split/builder';
import { getAppliedSplitForPayment } from '@/lib/split/guards';
import { recordSplitLog } from '@/lib/split/log';

export const dynamic = 'force-dynamic';

interface AlterarCobrancaBody {
  valorTotal?: number;
  qtdParcelas?: number;
  dueDate?: string;
  billingType?: 'BOLETO' | 'PIX' | 'CREDIT_CARD' | 'UNDEFINED' | string;
  description?: string;
  forceRecreate?: boolean;
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const admin = await verifyAdminAuth();
  if (!admin) return unauthorized();

  const { id } = await params;
  if (!id) {
    return Response.json({ ok: false, error: 'ID da cotação não informado' }, { status: 400 });
  }

  try {
    const body = (await req.json().catch(() => ({}))) as AlterarCobrancaBody;

function toIsoDateString(val: unknown): string {
  if (!val) return '';
  if (val instanceof Date) {
    if (isNaN(val.getTime())) return '';
    const y = val.getUTCFullYear();
    const m = String(val.getUTCMonth() + 1).padStart(2, '0');
    const d = String(val.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const s = brParaIso(String(val));
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    return s.slice(0, 10);
  }
  const parsed = new Date(s);
  if (!isNaN(parsed.getTime())) {
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, '0');
    const d = String(parsed.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return s.slice(0, 10);
}

    // 1. Busca a ordem de pagamento atual da cotação
    const [order] = await sql<
      Array<{
        id: string;
        cotacao_id: string;
        external_payment_id: string | null;
        external_installment_id: string | null;
        billing_type: string;
        status: string;
        amount_total: string;
        installment_count: number;
        due_date: string | Date | null;
        description: string | null;
      }>
    >`
      SELECT
        id,
        cotacao_id,
        external_payment_id,
        external_installment_id,
        billing_type,
        status,
        amount_total,
        installment_count,
        due_date::text AS due_date,
        description
      FROM payment_orders
      WHERE cotacao_id = ${id}
      ORDER BY created_at DESC
      LIMIT 1
    `;

    if (!order) {
      return Response.json(
        {
          ok: false,
          error: 'Nenhuma cobrança encontrada para esta cotação. Utilize a opção "Criar Cobrança".',
        },
        { status: 404 }
      );
    }

    const isPaid = ['paid', 'received', 'confirmed', 'RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'].includes(
      order.status
    );
    if (isPaid) {
      return Response.json(
        {
          ok: false,
          error: 'Esta cobrança já foi compensada/paga no Asaas e não pode ter suas informações alteradas.',
        },
        { status: 400 }
      );
    }

    const currentTotal = parseFloat(order.amount_total) || 0;
    const currentParcelas = order.installment_count || 1;
    const currentDue = toIsoDateString(order.due_date);
    const currentDesc = order.description || '';

    const newTotal =
      body.valorTotal !== undefined && body.valorTotal > 0
        ? Math.round(Number(body.valorTotal) * 100) / 100
        : currentTotal;
    const newParcelas =
      body.qtdParcelas !== undefined && body.qtdParcelas > 0
        ? Math.floor(Number(body.qtdParcelas))
        : currentParcelas;
    const newDue = body.dueDate ? toIsoDateString(body.dueDate) : currentDue;
    const newDesc = body.description !== undefined ? String(body.description).trim() : currentDesc;
    const newBillingType = String(body.billingType || order.billing_type || 'UNDEFINED').toUpperCase();
    const currentBillingType = String(order.billing_type || 'UNDEFINED').toUpperCase();
    const billingTypeChanged = Boolean(body.billingType && newBillingType !== currentBillingType);

    const parcelasChanged = newParcelas !== currentParcelas;
    const totalChanged = Math.abs(newTotal - currentTotal) > 0.009;
    const dueChanged = newDue !== currentDue;
    const descChanged = newDesc !== currentDesc;

    // Se o usuário já confirmou a substituição forçada (após impedimento do Asaas)
    if (body.forceRecreate) {
      // Cotação com preço congelado (snapshot) sem valor explícito do admin: não repassa o total da cobrança atual
      // (dividido pelas novas parcelas ele ignora os juros da tabela); a geração reprecifica pelo snapshot. O modal
      // sempre envia valorTotal pré-preenchido com o total atual: até 0,01 de diferença dele não conta como explícito.
      const [cot] = await sql<Array<{ client_data: unknown }>>`SELECT client_data FROM cotacoes WHERE id = ${id} LIMIT 1`;
      const temSnapshot = Boolean(cot && snapshotFromClientData(parseJsonbField<Record<string, any>>(cot.client_data)));
      const valorInformado = body.valorTotal !== undefined && Number(body.valorTotal) > 0 ? Number(body.valorTotal) : null;
      const valorExplicito = valorInformado !== null && Math.abs(valorInformado - currentTotal) > 0.01 + 1e-9;
      const reprecificarPeloSnapshot = temSnapshot && !valorExplicito;
      const recResult = await generateAsaasPaymentForQuote(id, {
        isManualAdmin: true,
        forceRecreate: true,
        customValues: {
          ...(reprecificarPeloSnapshot ? {} : { valorTotal: newTotal }),
          qtdParcelas: newParcelas,
          dueDate: newDue,
          billingType: newBillingType,
          description: newDesc,
        },
      });

      if (!recResult.ok) {
        return Response.json(
          { ok: false, error: recResult.error || 'Falha ao substituir cobrança no Asaas' },
          { status: 400 }
        );
      }

      await sql`
        UPDATE cotacoes
        SET
          status = CASE
            WHEN status IN ('aprovada', 'emitida') THEN status
            ELSE 'pagamento_gerado'
          END,
          updated_at = NOW()
        WHERE id = ${id}
      `;

      return Response.json({
        ok: true,
        recreated: true,
        message: 'Cobrança anterior cancelada e nova cobrança gerada com sucesso!',
        checkoutId: recResult.checkoutId,
        linkBoleto: recResult.linkBoleto,
        dueDate: recResult.dueDate,
      });
    }

    // Caso 1: Houve alteração no número de parcelas.
    // O Asaas NÃO permite alterar a quantidade de parcelas de uma cobrança já existente.
    if (parcelasChanged) {
      return Response.json({
        ok: false,
        requiresRecreate: true,
        reason: `A quantidade de parcelas foi alterada de ${currentParcelas}x para ${newParcelas}x. O Asaas não permite alterar o parcelamento de uma cobrança já emitida.`,
      });
    }

    // Caso 2: Cobrança parcelada existente onde o valor total foi alterado.
    // O Asaas não permite alterar o valor global de um carnê sem recriá-lo.
    if (currentParcelas > 1 && totalChanged) {
      return Response.json({
        ok: false,
        requiresRecreate: true,
        reason: 'O Asaas não permite alterar o valor total de uma cobrança parcelada sem recriar as parcelas.',
      });
    }

    // Caso 3: Houve alteração na forma de pagamento (billingType).
    // O Asaas NÃO permite alterar a modalidade de uma cobrança já existente.
    if (billingTypeChanged) {
      const getLabel = (t: string) => {
        switch (t.toUpperCase()) {
          case 'BOLETO': return 'Boleto Bancário (com PIX)';
          case 'PIX': return 'PIX Direto';
          case 'CREDIT_CARD': return 'Cartão de Crédito';
          case 'UNDEFINED': return 'Fatura (Cliente escolhe)';
          default: return t;
        }
      };
      return Response.json({
        ok: false,
        requiresRecreate: true,
        reason: `A forma de pagamento foi alterada de "${getLabel(currentBillingType)}" para "${getLabel(newBillingType)}". O Asaas não permite alterar a forma de pagamento de uma cobrança já gerada sem cancelá-la e emitir uma nova.`,
      });
    }

    // Caso 3: Tentativa de alteração direta via API do Asaas.
    if (!order.external_payment_id) {
      return Response.json({
        ok: false,
        requiresRecreate: true,
        reason: 'Cobrança não possui ID externo do Asaas registrado localmente.',
      });
    }

    const updatesToAsaas: { dueDate?: string; value?: number; description?: string; split?: Array<{ walletId: string; fixedValue: number }> } = {};
    if (dueChanged) updatesToAsaas.dueDate = newDue;
    if (totalChanged && currentParcelas === 1) updatesToAsaas.value = newTotal;
    if (descChanged) updatesToAsaas.description = newDesc;

    if (Object.keys(updatesToAsaas).length === 0) {
      return Response.json({ ok: true, message: 'Nenhuma alteração detectada' });
    }

    // Split: se a cobrança já tem split aplicado e o valor mudou, o repasse é recalculado e enviado junto do novo valor.
    // Se o split não se aplica mais ao novo valor, não mexemos no Asaas: o caminho é recriar a cobrança.
    let splitRecalculado = false;
    if (updatesToAsaas.value !== undefined && (await getAppliedSplitForPayment(order.external_payment_id))) {
      const [cotSplit] = await sql<Array<{ product_id: string; corretora_id: string | null; partner_id: string | null; client_data: unknown }>>`
        SELECT product_id, corretora_id, partner_id, client_data FROM cotacoes WHERE id = ${id} LIMIT 1
      `;
      const cd = parseJsonbField<Record<string, any>>(cotSplit?.client_data);
      const decision = cotSplit
        ? await buildSplitForCharge({
            cotacao: { id, product_id: cotSplit.product_id, corretora_id: cotSplit.corretora_id, partner_id: cotSplit.partner_id },
            clientData: cd,
            planCode: cd.tipo || cd.tipoDePlano || cd.nomePlano || cd.plano || null,
            installments: 1,
            chargeAmount: newTotal,
            billingType: currentBillingType,
          })
        : ({ apply: false, reason: 'sem_cotacao' } as const);
      if (!decision.apply) {
        return Response.json({
          ok: false,
          requiresRecreate: true,
          reason: `Com o novo valor o split desta cobrança não pode ser recalculado (${decision.reason}). Cancele e gere a cobrança novamente.`,
        });
      }
      updatesToAsaas.split = decision.split;
      splitRecalculado = true;
    }

    const asaasRes = await updateAsaasPayment(order.external_payment_id, updatesToAsaas);

    if (!asaasRes.ok) {
      // O Asaas recusou a alteração direta (impedimento de negócio/bancário)
      logger.warn(
        { cotacaoId: id, orderId: order.id, error: asaasRes.error },
        'api.admin.cotacoes.cobranca.asaas_impediment'
      );
      return Response.json({
        ok: false,
        requiresRecreate: true,
        reason: asaasRes.error || 'O Asaas não permitiu alterar esta cobrança diretamente.',
      });
    }

    if (splitRecalculado && updatesToAsaas.split) {
      await recordSplitLog({
        cotacaoId: id,
        asaasPaymentId: order.external_payment_id,
        billingRole: 'single',
        status: 'aplicado',
        reason: 'valor_editado',
        split: updatesToAsaas.split,
      });
    }

    // Sucesso na alteração direta no Asaas -> Atualiza no banco local
    await sql`
      UPDATE payment_orders
      SET
        amount_total = ${newTotal},
        due_date = ${newDue},
        description = ${newDesc},
        updated_at = NOW()
      WHERE id = ${order.id}
    `;

    // Atualiza a parcela correspondente
    await sql`
      UPDATE payment_installments
      SET
        amount = ${newTotal},
        due_date = ${newDue},
        updated_at = NOW()
      WHERE payment_order_id = ${order.id} AND external_payment_id = ${order.external_payment_id}
    `;

    // Atualiza dados na cotação
    const [c] = await sql<Array<{ client_data: unknown }>>`
      SELECT client_data FROM cotacoes WHERE id = ${id} LIMIT 1
    `;
    if (c) {
      const clientData = parseJsonbField<Record<string, unknown>>(c.client_data);
      clientData.dataVencimento = newDue;
      if (currentParcelas === 1) {
        clientData.valor = newTotal;
      }
      await sql`
        UPDATE cotacoes
        SET
          status = CASE
            WHEN status IN ('aprovada', 'emitida') THEN status
            ELSE 'pagamento_gerado'
          END,
          client_data = ${JSON.stringify(clientData)}::text::jsonb,
          updated_at = NOW()
        WHERE id = ${id}
      `;
    }

    return Response.json({
      ok: true,
      recreated: false,
      message: 'Cobrança atualizada com sucesso no Asaas e no sistema!',
      dueDate: newDue,
      amountTotal: newTotal,
    });
  } catch (err) {
    logger.error({ err, cotacaoId: id }, 'api.admin.cotacoes.cobranca.patch_failed');
    return Response.json(
      {
        ok: false,
        error: 'Erro interno ao atualizar cobrança',
      },
      { status: 500 }
    );
  }
}
