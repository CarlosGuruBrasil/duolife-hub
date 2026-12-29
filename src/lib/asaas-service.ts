import { sql } from './pg';
import { getSideEffectsSuppression } from '@/lib/side-effects-guard';
import { logger } from './logger';
import { emitWhatsappEventById } from './whatsapp-events';
import { parseJsonbField } from './json-safe';
import { calcularPrecoServidor, precoEmissaoParams } from './pricing';
import { ESTADOS_TERMINAIS } from './cotacao-status';
import { getAsaasConfig } from './system-settings';
import { dispatchDomainEvent } from './triggers/dispatcher';
import {
  addBusinessDays,
  isDateBeforeToday,
  parseDateSafe,
  getTodayISODate,
  formatToISODate,
  calculateBillingDueDate,
} from './business-days';
import { deleteAsaasPayment, deleteAsaasInstallment, updateAsaasPayment } from './asaas-charges';
import {
  buildChargeBaseDescription,
  buildInstallmentDescription,
  relabelInstallmentCharges,
  resolveOfferedBillingType,
} from './billing-description';
import { isHealthQuote } from './product-schemas';
import { isBillingV2Enabled, archiveFinancialRecords } from './billing-v2/support';
import {
  BILLING_MODELS,
  ENTRY_REGISTRATION_CANCELLATION_DAYS,
  resolveCommercialTerms,
  resolveV2Route,
} from './billing-v2/rules';
import { createBoletoEntryForQuote } from './billing-v2/entry-balance';
import { buildSplitForCharge } from './split/builder';
import { assertVendaApta } from './split/gate';
import { createPaymentWithSplit, isSilentSplitReason } from './split/create-with-split';

export type BillingTypeOption = 'BOLETO' | 'PIX' | 'CREDIT_CARD' | 'UNDEFINED' | string;

export { resolveOfferedBillingType };

export interface GeneratePaymentCustomValues {
  valorTotal?: number;
  qtdParcelas?: number;
  dueDate?: string;
  billingType?: BillingTypeOption;
  description?: string;
}

export interface GeneratePaymentOptions {
  isManualAdmin?: boolean;
  customValues?: GeneratePaymentCustomValues;
  forceRecreate?: boolean;
  overrideAnachronic?: boolean;
}

export interface GeneratePaymentResult {
  ok: boolean;
  checkoutId?: string;
  linkBoleto?: string;
  dueDate?: string;
  netValue?: number;
  alreadyExisted?: boolean;
  error?: string;
}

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

/** Mapa em memória para deduplicação single-flight de requisições concorrentes imediatas */
const inFlightPaymentGenerations = new Map<string, Promise<GeneratePaymentResult>>();

/**
 * Gera ou recupera cobrança no Asaas para uma cotação.
 * Idempotente com proteção contra concorrência (Single-flight mutex + Anti-orphan cleanup).
 */
export async function generateAsaasPaymentForQuote(
  cotacaoId: string,
  options?: GeneratePaymentOptions
): Promise<GeneratePaymentResult> {
  const suppression = getSideEffectsSuppression();
  if (suppression) {
    return { ok: false, error: `Geração de cobrança suprimida: ${suppression.reason}` };
  }

  // 1. Single-flight mutex in-process: se já houver uma geração em andamento para esta mesma cotação,
  // reutiliza a promessa em voo para evitar concorrência e cobranças duplicadas no gateway
  if (!options?.forceRecreate) {
    const activePromise = inFlightPaymentGenerations.get(cotacaoId);
    if (activePromise) {
      logger.info({ cotacaoId }, 'asaas.payment.single_flight_mutex_reused');
      return await activePromise;
    }
  }

  const executionPromise = (async () => {
    try {
      return await executeGenerateAsaasPayment(cotacaoId, options);
    } finally {
      inFlightPaymentGenerations.delete(cotacaoId);
    }
  })();

  inFlightPaymentGenerations.set(cotacaoId, executionPromise);
  return await executionPromise;
}

const MSG_SEM_VALOR = 'Cotação sem valor de prêmio calculado — não é possível gerar cobrança';

interface PrecoCobranca {
  tipoDePlano: string | null;
  valorTotal: number;
  qtdParcelas: number;
  valorParcela: number;
}

// Valores e parcelamento da cobrança — recalculados no servidor ou obtidos de customValues.valorTotal.
// Erro de preço sobe (o catch geral devolve ok: false com a mensagem); nunca vira valor zero/fallback.
async function precificarCobranca(
  cotacao: any,
  clientData: Record<string, any>,
  options?: GeneratePaymentOptions
): Promise<PrecoCobranca> {
  const tipoDePlano = clientData.tipo || clientData.tipoDePlano || clientData.nomePlano || clientData.plano || null;
  let valorTotal = 0;
  let qtdParcelas = 1;
  let valorParcela = 0;

  if (options?.customValues?.valorTotal !== undefined && options.customValues.valorTotal > 0) {
    valorTotal = Math.round(options.customValues.valorTotal * 100) / 100;
    qtdParcelas = Math.max(1, Math.floor(Number(options.customValues.qtdParcelas || 1)));
    valorParcela = qtdParcelas > 1 ? Math.round((valorTotal / qtdParcelas) * 100) / 100 : valorTotal;
  } else {
    const preco = await calcularPrecoServidor({
      tipoDePlano,
      qtdParcelasSolicitada: Number(options?.customValues?.qtdParcelas || clientData.parcelasPreferidas || clientData.parcela) || 1,
      cupomCodigo: clientData.cupomCodigo || null,
      descontoManualPercent: Number(clientData.descontoManualPercent) || 0,
      flowKey: String(clientData.flowKey || cotacao.flow_key || '') || null,
      productId: cotacao.product_id || null,
      grupoTarifario: isHealthQuote(cotacao, clientData)
        ? (String(clientData.grupoTarifario || clientData.grupo || '') || null)
        : null,
      // Com snapshot: versão e desconto gravados. Sem: cálculo antigo.
      ...precoEmissaoParams(clientData),
    });

    valorTotal = preco ? Math.round(preco.valorTotal * 100) / 100 : 0;
    qtdParcelas = preco ? preco.qtdParcelas : (Number(options?.customValues?.qtdParcelas || clientData.parcelasPreferidas || clientData.parcela) || 1);
    valorParcela = preco ? Math.round(preco.valorParcela * 100) / 100 : 0;

    // Fallback de segurança para cotações com contrato já assinado no banco:
    if ((!valorTotal || valorTotal <= 0) && (cotacao.premio_final || cotacao.premio_calculado)) {
      valorTotal = Number(cotacao.premio_final || cotacao.premio_calculado);
      qtdParcelas = Number(options?.customValues?.qtdParcelas || clientData.parcelasPreferidas || clientData.parcela) || 1;
      valorParcela = qtdParcelas > 1 ? Math.round((valorTotal / qtdParcelas) * 100) / 100 : valorTotal;
    }
  }

  return { tipoDePlano, valorTotal, qtdParcelas, valorParcela };
}

async function executeGenerateAsaasPayment(
  cotacaoId: string,
  options?: GeneratePaymentOptions
): Promise<GeneratePaymentResult> {
  try {
    // 1. Busca a cotação no banco
    const [cotacao] = await sql<any[]>`
      SELECT * FROM cotacoes WHERE id = ${cotacaoId} LIMIT 1
    `;

    if (!cotacao) {
      return { ok: false, error: 'Cotação não encontrada' };
    }

    if (cotacao.status === 'pendente_duplicidade') {
      return {
        ok: false,
        error: 'Esta cotação possui duplicidade cadastral pendente. É obrigatório resolver o conflito antes de gerar cobrança.',
      };
    }

    if (
      ESTADOS_TERMINAIS.includes(cotacao.status) &&
      cotacao.status !== 'assinado' &&
      cotacao.status !== 'pagamento_gerado' &&
      !options?.isManualAdmin
    ) {
      return {
        ok: false,
        error: `Cotação já está em estado final (${cotacao.status}) — não é possível gerar cobrança`,
      };
    }

    // Se já houver apólice emitida em sales, não permitir recriação acidental (a menos que seja override de cobrança anacrônica pelo Admin)
    const [existingSale] = await sql<any[]>`
      SELECT id, status, policy_number FROM sales WHERE cotacao_id = ${cotacao.id} LIMIT 1
    `;
    if (existingSale && !options?.isManualAdmin && !options?.overrideAnachronic) {
      return {
        ok: false,
        error: 'Esta cotação já possui apólice/venda emitida e não pode ter a cobrança regerada.',
      };
    }

    // Porta de venda do split: corretora/parceiro sem carteira não vendem produto com split (só com "exigir carteira" ligado).
    const vendaApta = await assertVendaApta({
      productId: cotacao.product_id,
      corretoraId: cotacao.corretora_id ?? null,
      partnerId: cotacao.partner_id ?? null,
    });
    if (!vendaApta.ok) return { ok: false, error: vendaApta.error };

    const clientData = parseJsonbField<Record<string, any>>(cotacao.client_data);

    // Recriação forçada: precifica ANTES de cancelar a cobrança existente. Erro de preço (tabela indisponível,
    // regra de parcelamento) ou valor inválido nunca deixa a cotação sem cobrança.
    let precoCobranca: PrecoCobranca | null = null;
    if (options?.forceRecreate) {
      precoCobranca = await precificarCobranca(cotacao, clientData, options);
      if (!precoCobranca.valorTotal || precoCobranca.valorTotal <= 0) {
        logger.error({ cotacaoId: cotacao.id, tipoDePlano: precoCobranca.tipoDePlano }, 'asaas.payment.valor_invalido');
        return { ok: false, error: MSG_SEM_VALOR };
      }
    }

    // 2. Tratamento de recriação forçada (cancelando cobrança anterior no Asaas e banco)
    if (options?.forceRecreate) {
      const [existingOrderToCancel] = await sql<any[]>`
        SELECT id, status, external_payment_id, external_installment_id, billing_model
        FROM payment_orders
        WHERE cotacao_id = ${cotacao.id}
        LIMIT 1
      `;
      if (existingOrderToCancel && existingOrderToCancel.billing_model === BILLING_MODELS.BOLETO_ENTRY_BALANCE_V2) {
        // Ordens entrada + saldo preservam cronograma e histórico: substituição deve ocorrer pelo
        // fluxo de troca de modalidade/análise administrativa, nunca por exclusão e recriação.
        return {
          ok: false,
          error: 'Cobrança no modelo entrada + saldo não pode ser regerada por substituição. Utilize o fluxo de análise administrativa.',
        };
      }
      if (existingOrderToCancel) {
        const isPaid = ['paid', 'received', 'confirmed', 'RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'].includes(
          existingOrderToCancel.status
        );
        if (isPaid) {
          if (options?.overrideAnachronic && options?.isManualAdmin) {
            // Desvinculação forçada de cobrança indevida/anacrônica:
            // Não tenta cancelar no Asaas (pois a cobrança histórica não pertence a esta cotação),
            // mas limpa registros locais espúrios vinculados a esta cotação!
            await sql.begin(async (tx) => {
              await archiveFinancialRecords(tx, { cotacaoId: cotacao.id, orderId: existingOrderToCancel.id, reason: 'force_recreate_anachronic_unlink' });
              await tx`DELETE FROM delinquency_notifications WHERE payment_order_id = ${existingOrderToCancel.id}`;
              await tx`DELETE FROM payment_installments WHERE payment_order_id = ${existingOrderToCancel.id}`;
              await tx`DELETE FROM payment_orders WHERE id = ${existingOrderToCancel.id}`;
              await tx`DELETE FROM sales WHERE cotacao_id = ${cotacao.id} AND (policy_number IS NULL OR policy_number LIKE 'PRE-%')`;
            });

            delete clientData.checkoutId;
            delete clientData.linkBoleto;
            delete clientData.dataVencimento;
            delete clientData.faturaId;
            delete clientData.externalInstallmentId;
            delete clientData.paidAt;
            delete clientData.pagoEm;
          } else {
            return {
              ok: false,
              error: 'Esta cobrança já foi compensada/paga no Asaas e não pode ser cancelada ou substituída.',
            };
          }
        } else {
          // Deleta cobrança pendente/não paga no Asaas
          if (existingOrderToCancel.external_installment_id) {
            await deleteAsaasInstallment(existingOrderToCancel.external_installment_id).catch(() => {});
          } else if (existingOrderToCancel.external_payment_id) {
            await deleteAsaasPayment(existingOrderToCancel.external_payment_id).catch(() => {});
          }

          // Limpa registros locais vinculados
          await sql.begin(async (tx) => {
            await archiveFinancialRecords(tx, { cotacaoId: cotacao.id, orderId: existingOrderToCancel.id, reason: 'force_recreate_replace_unpaid' });
            await tx`DELETE FROM delinquency_notifications WHERE payment_order_id = ${existingOrderToCancel.id}`;
            await tx`DELETE FROM payment_installments WHERE payment_order_id = ${existingOrderToCancel.id}`;
            await tx`DELETE FROM payment_orders WHERE id = ${existingOrderToCancel.id}`;
          });

          delete clientData.checkoutId;
          delete clientData.linkBoleto;
          delete clientData.dataVencimento;
          delete clientData.faturaId;
          delete clientData.externalInstallmentId;
        }
      }
    } else if (
      !options?.customValues ||
      (options.customValues.valorTotal === undefined &&
        options.customValues.qtdParcelas === undefined &&
        options.customValues.dueDate === undefined)
    ) {
      // Idempotência padrão: reaproveita cobrança existente se não houver alteração substancial de valores/parcelas/vencimento
      if (clientData.checkoutId && clientData.linkBoleto) {
        await sql`
          UPDATE cotacoes
          SET
            status = CASE
              WHEN status IN ('rascunho', 'enviada', 'contrato_gerado', 'assinado') THEN 'pagamento_gerado'
              ELSE status
            END,
            updated_at = NOW()
          WHERE id = ${cotacao.id}
        `;
        return {
          ok: true,
          checkoutId: clientData.checkoutId,
          linkBoleto: clientData.linkBoleto,
          dueDate: clientData.dataVencimento,
          alreadyExisted: true,
        };
      }

      const [existingOrder] = await sql<any[]>`
        SELECT external_payment_id, invoice_url, bank_slip_url, due_date::text AS due_date
        FROM payment_orders
        WHERE cotacao_id = ${cotacao.id}
        LIMIT 1
      `;
      if (existingOrder && (existingOrder.bank_slip_url || existingOrder.invoice_url)) {
        const existingLink = existingOrder.bank_slip_url || existingOrder.invoice_url;
        clientData.checkoutId = existingOrder.external_payment_id;
        clientData.linkBoleto = existingLink;
        clientData.dataVencimento = existingOrder.due_date;
        await sql`
          UPDATE cotacoes
          SET
            status = CASE
              WHEN status IN ('rascunho', 'enviada', 'contrato_gerado', 'assinado') THEN 'pagamento_gerado'
              ELSE status
            END,
            client_data = ${JSON.stringify(clientData)}::text::jsonb,
            updated_at = NOW()
          WHERE id = ${cotacao.id}
        `;
        return {
          ok: true,
          checkoutId: existingOrder.external_payment_id,
          linkBoleto: existingLink,
          dueDate: existingOrder.due_date,
          alreadyExisted: true,
        };
      }
    } else {
      // Quando customValues substanciais são fornecidos sem forceRecreate, verifica se já existe cobrança ativa
      const [existingOrder] = await sql<any[]>`
        SELECT external_payment_id, invoice_url, bank_slip_url, due_date::text AS due_date, status
        FROM payment_orders
        WHERE cotacao_id = ${cotacao.id}
        LIMIT 1
      `;
      if (existingOrder && (existingOrder.external_payment_id || clientData.checkoutId)) {
        const isPaid = ['paid', 'received', 'confirmed', 'RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'].includes(
          existingOrder.status
        );
        if (isPaid && !options?.overrideAnachronic) {
          return {
            ok: false,
            error: 'Esta cotação já possui uma cobrança com pagamento confirmado/pago.',
            alreadyExisted: true,
          };
        }
        return {
          ok: false,
          error: 'Já existe uma cobrança gerada para esta cotação. Confirme a substituição para cancelar a anterior e emitir a nova.',
          checkoutId: existingOrder.external_payment_id || clientData.checkoutId,
          linkBoleto: existingOrder.bank_slip_url || existingOrder.invoice_url || clientData.linkBoleto,
          dueDate: existingOrder.due_date || clientData.dataVencimento,
          alreadyExisted: true,
        };
      }
    }

    // 3. Obtém configurações ativas do Asaas (banco system_settings com fallback em env)
    const { apiKey, baseUrl } = await getAsaasConfig();

    if (!apiKey) {
      logger.error({ cotacaoId }, 'asaas.payment.missing_api_key');
      return { ok: false, error: 'Chave da API do Asaas não configurada no sistema' };
    }

    let clienteId = clientData.clienteId;

    // 4. Cadastra ou recupera o cliente no Asaas se ainda não existir ID
    if (!clienteId) {
      const cleanDoc = String(cotacao.client_cpf_cnpj).replace(/\D/g, '');
      const rawPhone = clientData.celular || clientData.telefone || cotacao.client_phone || '';
      const cleanPhone = rawPhone ? String(rawPhone).replace(/\D/g, '') : '';
      const cleanCep = clientData.cep ? String(clientData.cep).replace(/\D/g, '') : '';

      // Verifica se o cliente já existe no Asaas antes de tentar criar
      if (cleanDoc) {
        try {
          const findCustRes = await fetch(`${baseUrl}/customers?cpfCnpj=${cleanDoc}`, {
            headers: { 'access_token': apiKey },
          });
          if (findCustRes.ok) {
            const findCustJson = await findCustRes.json();
            if (findCustJson.data && findCustJson.data.length > 0 && findCustJson.data[0]?.id) {
              clienteId = findCustJson.data[0].id;
              clientData.clienteId = clienteId;
            }
          }
        } catch (findErr) {
          logger.warn({ findErr, cotacaoId: cotacao.id }, 'asaas.payment.find_customer_warn');
        }
      }

      if (!clienteId) {
        const clientPayload = {
          name: cotacao.client_name,
          cpfCnpj: cleanDoc,
          email: cotacao.client_email || clientData.email || 'suporte@duolife.net.br',
          mobilePhone: cleanPhone,
          address: clientData.logradouro || '',
          addressNumber: String(clientData.numero || ''),
          complement: clientData.complemento || '',
          province: clientData.bairro || '',
          postalCode: cleanCep,
          notificationDisabled: true, // Notificações gerenciadas pelo motor DuoLife
        };

        const clientRes = await fetch(`${baseUrl}/customers`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'access_token': apiKey,
          },
          body: JSON.stringify(clientPayload),
        });

        const clientResText = await clientRes.text();

        if (!clientRes.ok) {
          logger.error({ status: clientRes.status, body: clientResText }, 'asaas.payment.customer_failed');
          return { ok: false, error: `Falha ao cadastrar cliente no Asaas: ${clientResText}` };
        }

        const clientJson = JSON.parse(clientResText);
        clienteId = clientJson.id;
        if (!clienteId) {
          logger.error({ cotacaoId: cotacao.id, body: clientResText }, 'asaas.payment.customer_sem_id');
          return { ok: false, error: 'Resposta inesperada da Asaas ao cadastrar cliente' };
        }
        clientData.clienteId = clienteId;
      }
    }

    // 5. Valores e parcelamento (na recriação forçada já calculados antes de cancelar a cobrança anterior)
    if (!precoCobranca) {
      precoCobranca = await precificarCobranca(cotacao, clientData, options);
      if (!precoCobranca.valorTotal || precoCobranca.valorTotal <= 0) {
        logger.error({ cotacaoId: cotacao.id, tipoDePlano: precoCobranca.tipoDePlano }, 'asaas.payment.valor_invalido');
        return { ok: false, error: MSG_SEM_VALOR };
      }
    }
    const { tipoDePlano, valorTotal, qtdParcelas, valorParcela } = precoCobranca;

    // Regra de Data de Vencimento e Permissão:
    let dueDateStr: string;

    if (options?.customValues?.dueDate) {
      const cleanDue = String(options.customValues.dueDate).trim().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDue)) {
        return { ok: false, error: 'Data de vencimento inválida. Use o formato AAAA-MM-DD.' };
      }
      dueDateStr = cleanDue;
    } else {
      let rawAssinatura = clientData.assinadoEm || clientData.dataAssinatura || clientData.signedAt;
      if (!rawAssinatura) {
        const [sigDoc] = await sql<{ signed_at: string | Date | null }[]>`
          SELECT signed_at
          FROM signature_documents
          WHERE cotacao_id = ${cotacao.id} AND provider = 'zapsign' AND signed_at IS NOT NULL
          ORDER BY created_at DESC
          LIMIT 1
        `;
        if (sigDoc?.signed_at) {
          rawAssinatura = sigDoc.signed_at;
        }
      }

      const dueDateCalc = calculateBillingDueDate({
        rawVigencia: clientData.dataInicioVigencia || clientData.vigencia || clientData.dataVigencia,
        rawAssinatura,
        createdAt: cotacao.created_at,
        isManualAdmin: options?.isManualAdmin,
      });

      if (!dueDateCalc.ok || !dueDateCalc.dueDate) {
        if (options?.isManualAdmin) {
          dueDateStr = addBusinessDays(getTodayISODate(), 2);
        } else {
          logger.warn(
            {
              cotacaoId: cotacao.id,
              vigencia: dueDateCalc.vigenciaIso,
              assinatura: dueDateCalc.assinaturaIso,
              reason: dueDateCalc.reason,
            },
            'asaas.payment.blocked_by_due_date_rule'
          );
          return {
            ok: false,
            error: dueDateCalc.error || 'Não foi possível calcular a data de vencimento da cobrança.',
          };
        }
      } else {
        dueDateStr = dueDateCalc.dueDate;
      }
    }

    // Vendas novas só oferecem Boleto (à vista ou entrada + parcelas) e Cartão de crédito. Vale a
    // primeira forma informada (admin > preferência do cliente > dados da proposta); 'UNDEFINED'
    // conta como não informada. Fatura aberta e Pix gravados em cotações antigas viram Boleto (o
    // boleto do Asaas também traz QR Code Pix).
    const billingType = resolveOfferedBillingType(
      options?.customValues?.billingType,
      clientData.formaPagamentoPreferida,
      clientData.billingType,
      clientData.formaPagamento
    );

    // Descrição padrão: "Parcela X de Y. Seguro RC Advogado - Plano A - Corretora: NOME".
    // A corretora é o parceiro da venda (NET4LIFE quando não há parceiro). A descrição é sempre a
    // padrão, mesmo quando o admin envia outra, para que o nome da corretora nunca falte.
    const isMedProduct = isHealthQuote(cotacao, clientData);
    const [brokerRow] = cotacao.partner_id
      ? await sql<{ nome: string | null }[]>`
          SELECT COALESCE(NULLIF(TRIM(nome_fantasia), ''), NULLIF(TRIM(razao_social), '')) AS nome
          FROM partners
          WHERE id = ${cotacao.partner_id}
          LIMIT 1
        `
      : [];
    const descricaoBase = buildChargeBaseDescription({
      isHealthProduct: isMedProduct,
      plano: tipoDePlano,
      brokerName: brokerRow?.nome,
    });

    // Disparo do evento FATURA_GERADA (e-mail ao cliente), compartilhado pelos fluxos legado e v2.
    const dispatchFaturaGerada = async (checkoutId: string, linkBoleto: string) => {
      // Único ponto por boleto novo (legado e v2), após a gravação de linkBoleto; ignora alreadyExisted.
      void emitWhatsappEventById('payment_generated', String(cotacao.id));
      try {
        const [clientRow] = cotacao.client_id
          ? await sql<{ full_name: string; email: string; document_number: string; phone: string }[]>`
              SELECT full_name, email, document_number, phone FROM insurance_clients WHERE id = ${cotacao.client_id} LIMIT 1
            `
          : [];

        const [partnerRow] = cotacao.partner_id
          ? await sql<{ nome: string; email: string; codigo_venda?: string }[]>`
              SELECT
                COALESCE(p.nome_fantasia, p.razao_social) AS nome,
                COALESCE(NULLIF(p.email, ''), pu.email) AS email,
                p.metadata->'whiteLabel'->>'wixCode' AS codigo_venda
              FROM partners p
              LEFT JOIN partner_users pu ON pu.partner_id = p.id AND pu.is_active = true
              WHERE p.id = ${cotacao.partner_id}
              ORDER BY pu.created_at ASC
              LIMIT 1
            `
          : [];

        // Busca vendedor responsável pela proposta (partner_users)
        const [vendedorRow] = cotacao.partner_user_id
          ? await sql<{ id: string; nome: string; email: string }[]>`
              SELECT id, name AS nome, email
              FROM partner_users
              WHERE id = ${cotacao.partner_user_id}
              LIMIT 1
            `
          : [];

        const formattedDueDate = dueDateStr.split('-').reverse().join('/');

        const formaPagamentoNome = billingType === 'CREDIT_CARD' ? 'Cartão de Crédito' : 'Boleto Bancário (com PIX)';

        await dispatchDomainEvent('FATURA_GERADA', {
          eventType: 'FATURA_GERADA',
          contextId: cotacao.id,
          cliente: {
            nome: clientRow?.full_name || cotacao.client_name,
            email: clientRow?.email || cotacao.client_email || clientData.email,
            documento: clientRow?.document_number || cotacao.client_cpf_cnpj,
            telefone: clientRow?.phone || clientData.celular || cotacao.client_phone,
          },
          cotacao: {
            id: cotacao.id,
            status: 'pagamento_gerado',
            premio_final: Number(valorTotal) || 0,
            cobertura: Number(cotacao.importancia_segurada) || 0,
            produto_nome: 'Seguro RC Profissional',
          },
          transacao: {
            id: checkoutId,
            link_fatura: linkBoleto,
            vencimento: formattedDueDate,
            valor: valorTotal,
            forma_pagamento: billingType,
            status: 'PENDING',
          },
          vendedor: vendedorRow
            ? {
                id: vendedorRow.id,
                nome: vendedorRow.nome,
                email: vendedorRow.email,
              }
            : partnerRow
            ? {
                id: cotacao.partner_user_id || cotacao.partner_id,
                nome: partnerRow.nome,
                email: partnerRow.email,
              }
            : undefined,
          parceiro: partnerRow ? {
            id: cotacao.partner_id,
            nome: partnerRow.nome,
            email: partnerRow.email,
            codigoVenda: partnerRow.codigo_venda,
          } : undefined,
          dados: {
            checkoutId,
            link_fatura: linkBoleto,
            vencimento: formattedDueDate,
            valor: valorTotal.toLocaleString('pt-BR', { minimumFractionDigits: 2 }),
            qtdParcelas,
            valorParcela: valorParcela.toLocaleString('pt-BR', { minimumFractionDigits: 2 }),
            forma_pagamento: billingType,
            forma_pagamento_texto: formaPagamentoNome,
          },
        });
      } catch (dispatchErr) {
        logger.error({ dispatchErr, cotacaoId: cotacao.id }, 'asaas.payment.dispatch_event_failed');
      }
    };

    // 5.1 Arquitetura v2 (somente novas contratações, quando habilitada). Ordens existentes e
    // modalidade UNDEFINED seguem integralmente o fluxo legado abaixo.
    let v2ModelTag: string = BILLING_MODELS.LEGACY;
    const v2Route = resolveV2Route({
      enabled: await isBillingV2Enabled(),
      billingType,
      totalPayments: qtdParcelas,
      forceRecreate: options?.forceRecreate,
    });

    if (v2Route.route === 'reject') {
      return { ok: false, error: v2Route.error };
    }

    // v2: não oferecer condição inexistente. O motor de preço reduz para 1x quando a quantidade
    // pedida não está cadastrada; na v2 isso é recusado em vez de converter silenciosamente.
    if (v2Route.route !== 'legacy' && !options?.customValues?.valorTotal) {
      const requestedQtd =
        Math.floor(Number(options?.customValues?.qtdParcelas || clientData.parcelasPreferidas || clientData.parcela) || 1);
      if (requestedQtd !== qtdParcelas) {
        return {
          ok: false,
          error: `Condição de pagamento em ${requestedQtd}x não está disponível para este plano (disponível: ${qtdParcelas}x).`,
        };
      }
    }

    if (v2Route.route === 'boleto_entry_balance') {
      const terms = resolveCommercialTerms({ valorTotal, valorParcela, qtdParcelas });
      const v2Result = await createBoletoEntryForQuote({
        cotacao: {
          id: cotacao.id,
          client_id: cotacao.client_id || null,
          partner_id: cotacao.partner_id,
          product_id: cotacao.product_id,
          corretora_id: cotacao.corretora_id ?? null,
        },
        clientData,
        splitContext: { planCode: tipoDePlano, installments: qtdParcelas },
        customerId: clienteId,
        terms,
        entryDueDate: dueDateStr,
        description: descricaoBase,
        premioFinal: valorTotal,
      });
      if (v2Result.ok && !v2Result.alreadyExisted && v2Result.checkoutId) {
        await dispatchFaturaGerada(v2Result.checkoutId, v2Result.linkBoleto || '');
      }
      return {
        ok: v2Result.ok,
        checkoutId: v2Result.checkoutId,
        linkBoleto: v2Result.linkBoleto,
        dueDate: v2Result.dueDate,
        alreadyExisted: v2Result.alreadyExisted,
        error: v2Result.error,
      };
    }

    if (v2Route.route === 'single') v2ModelTag = BILLING_MODELS.SINGLE_V2;
    if (v2Route.route === 'card_native') v2ModelTag = BILLING_MODELS.CARD_NATIVE_V2;

    // 6. Cria a cobrança ou parcelamento no Asaas. No parcelamento vai só a base: a numeração de
    // cada parcela é gravada logo depois, cobrança a cobrança.
    const descricao = qtdParcelas > 1 ? descricaoBase : buildInstallmentDescription(descricaoBase, 1, 1);
    let paymentPayload: Record<string, any> = {
      customer: clienteId,
      billingType,
      dueDate: dueDateStr,
      description: descricao,
      externalReference: cotacao.id,
    };

    if (qtdParcelas > 1) {
      paymentPayload = {
        ...paymentPayload,
        value: valorParcela,
        installmentCount: qtdParcelas,
        installmentValue: valorParcela,
      };
    } else {
      paymentPayload = {
        ...paymentPayload,
        value: valorTotal,
      };
    }

    // v2: boleto à vista recebe a mesma tolerância bancária da entrada (D+2 após o vencimento).
    // Cobranças legadas não recebem nenhuma configuração bancária nova.
    if (v2ModelTag === BILLING_MODELS.SINGLE_V2 && billingType === 'BOLETO') {
      paymentPayload.daysAfterDueDateToRegistrationCancellation = ENTRY_REGISTRATION_CANCELLATION_DAYS;
    }

    // Split de pagamento: com a chave geral desligada (ou cotação sem split) segue o caminho original, sem nenhuma
    // mudança no que é enviado ao Asaas. Parcelamento: fixedValue por parcela (chargeAmount = valor da parcela).
    const splitDecision = await buildSplitForCharge({
      cotacao: {
        id: cotacao.id,
        product_id: cotacao.product_id,
        corretora_id: cotacao.corretora_id ?? null,
        partner_id: cotacao.partner_id ?? null,
      },
      clientData,
      planCode: tipoDePlano,
      installments: qtdParcelas,
      chargeAmount: qtdParcelas > 1 ? valorParcela : valorTotal,
      billingType,
      manualValue: Boolean(options?.customValues?.valorTotal),
    });

    let paymentOk: boolean;
    let paymentStatus: number;
    let paymentResText: string;
    if (splitDecision.apply || !isSilentSplitReason(splitDecision.reason)) {
      const created = await createPaymentWithSplit(paymentPayload, splitDecision, {
        cotacaoId: cotacao.id,
        billingRole: 'single',
      });
      paymentOk = created.kind === 'created';
      paymentStatus = created.status;
      paymentResText = JSON.stringify(
        created.kind === 'unknown' ? { message: created.error } : created.body
      );
    } else {
      const paymentRes = await fetch(`${baseUrl}/payments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'access_token': apiKey,
        },
        body: JSON.stringify(paymentPayload),
      });
      paymentOk = paymentRes.ok;
      paymentStatus = paymentRes.status;
      paymentResText = await paymentRes.text();
    }

    if (!paymentOk) {
      logger.error({ status: paymentStatus, body: paymentResText }, 'asaas.payment.payment_failed');
      let errorMsg = `Falha ao gerar cobrança no Asaas (HTTP ${paymentStatus})`;
      try {
        const errJson = JSON.parse(paymentResText);
        if (Array.isArray(errJson.errors) && errJson.errors.length > 0) {
          errorMsg = errJson.errors[0]?.description || errJson.errors[0]?.message || errorMsg;
        } else if (errJson.message) {
          errorMsg = String(errJson.message);
        }
      } catch {}
      return { ok: false, error: errorMsg };
    }

    const paymentJson = JSON.parse(paymentResText);

    // Se for parcelado, buscamos as cobranças filhas
    let checkoutId = paymentJson.id;
    // Para CREDIT_CARD, bankSlipUrl é null e a URL de pagamento é invoiceUrl
    let linkBoleto =
      billingType === 'CREDIT_CARD'
        ? paymentJson.invoiceUrl || paymentJson.bankSlipUrl
        : paymentJson.bankSlipUrl || paymentJson.invoiceUrl;
    let netValue = paymentJson.netValue;
    let installmentsPayload = [paymentJson];
    let externalInstallmentId = paymentJson.installment || null;

    if (qtdParcelas > 1 && paymentJson.installment) {
      externalInstallmentId = paymentJson.installment;
      checkoutId = paymentJson.id;

      try {
        const listRes = await fetch(`${baseUrl}/payments?installment=${paymentJson.installment}`, {
          headers: { 'access_token': apiKey },
        });
        if (listRes.ok) {
          const listJson = await listRes.json();
          if (listJson.data && listJson.data.length > 0) {
            const sorted = listJson.data.sort(
              (a: any, b: any) => (a.installmentNumber || 0) - (b.installmentNumber || 0)
            );
            installmentsPayload = sorted;
            linkBoleto =
              billingType === 'CREDIT_CARD'
                ? sorted[0].invoiceUrl || sorted[0].bankSlipUrl
                : sorted[0].bankSlipUrl || sorted[0].invoiceUrl;
            checkoutId = sorted[0].id || checkoutId;
            netValue = sorted.reduce((sum: number, item: any) => sum + (Number(item.netValue) || 0), 0);

            const relabel = await relabelInstallmentCharges({
              charges: sorted.map((item: any) => ({ id: String(item.id || ''), installmentNumber: Number(item.installmentNumber) || null })),
              base: descricaoBase,
              totalInstallments: qtdParcelas,
              update: (paymentId, description) => updateAsaasPayment(paymentId, { description }),
            });
            if (relabel.failed.length > 0) {
              logger.warn({ cotacaoId: cotacao.id, failed: relabel.failed }, 'asaas.payment.relabel_installments_failed');
            }
          }
        }
      } catch (err) {
        logger.error({ err }, 'asaas.payment.fetch_installments_failed');
      }
    }

    // Calcula o valor cobrado total (com juros de parcelamento se aplicável - ISSUE-009)
    const valorCobradoTotal = qtdParcelas > 1
      ? Math.round(valorParcela * qtdParcelas * 100) / 100
      : valorTotal;

    // 7. Grava a ordem de pagamento, parcelas e atualiza a cotação de forma atômica
    let paymentOrderId: string | null = null;
    let isConflict = false;

    await sql.begin(async (tx) => {
      let paymentOrder: { id: string } | undefined;

      if (options?.forceRecreate) {
        const rows = await tx<{ id: string }[]>`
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
            billing_model,
            status,
            amount_total,
            installment_count,
            due_date,
            invoice_url,
            bank_slip_url,
            description,
            raw_payload,
            updated_at
          )
          VALUES (
            ${cotacao.id},
            ${cotacao.client_id || null},
            ${cotacao.partner_id},
            ${cotacao.product_id},
            'asaas',
            ${clienteId},
            ${paymentJson.id || null},
            ${externalInstallmentId},
            ${paymentJson.billingType || 'BOLETO'},
            ${v2ModelTag},
            ${String(paymentJson.status || 'PENDING').toLowerCase()},
            ${valorCobradoTotal},
            ${qtdParcelas},
            ${dueDateStr},
            ${paymentJson.invoiceUrl || null},
            ${paymentJson.bankSlipUrl || null},
            ${descricao},
            ${JSON.stringify(paymentJson)}::jsonb,
            NOW()
          )
          ON CONFLICT (cotacao_id)
          DO UPDATE SET
            provider_customer_id = EXCLUDED.provider_customer_id,
            external_payment_id = EXCLUDED.external_payment_id,
            external_installment_id = EXCLUDED.external_installment_id,
            billing_type = EXCLUDED.billing_type,
            status = EXCLUDED.status,
            amount_total = EXCLUDED.amount_total,
            installment_count = EXCLUDED.installment_count,
            due_date = EXCLUDED.due_date,
            invoice_url = EXCLUDED.invoice_url,
            bank_slip_url = EXCLUDED.bank_slip_url,
            description = EXCLUDED.description,
            raw_payload = EXCLUDED.raw_payload,
            updated_at = NOW()
          RETURNING id
        `;
        paymentOrder = rows[0];
      } else {
        const rows = await tx<{ id: string }[]>`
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
            billing_model,
            status,
            amount_total,
            installment_count,
            due_date,
            invoice_url,
            bank_slip_url,
            description,
            raw_payload,
            updated_at
          )
          VALUES (
            ${cotacao.id},
            ${cotacao.client_id || null},
            ${cotacao.partner_id},
            ${cotacao.product_id},
            'asaas',
            ${clienteId},
            ${paymentJson.id || null},
            ${externalInstallmentId},
            ${paymentJson.billingType || 'BOLETO'},
            ${v2ModelTag},
            ${String(paymentJson.status || 'PENDING').toLowerCase()},
            ${valorCobradoTotal},
            ${qtdParcelas},
            ${dueDateStr},
            ${paymentJson.invoiceUrl || null},
            ${paymentJson.bankSlipUrl || null},
            ${descricao},
            ${JSON.stringify(paymentJson)}::jsonb,
            NOW()
          )
          ON CONFLICT (cotacao_id) DO NOTHING
          RETURNING id
        `;
        paymentOrder = rows[0];
        if (!paymentOrder) {
          isConflict = true;
        }
      }

      paymentOrderId = paymentOrder?.id || null;

      if (paymentOrderId) {
        for (const installment of installmentsPayload) {
          if (!installment.id) {
            logger.error({ installment, cotacaoId: cotacao.id }, 'asaas.payment.installment_sem_id');
            continue;
          }
          await tx`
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
              invoice_url,
              bank_slip_url,
              pix_qr_code_url,
              billing_role,
              raw_payload,
              updated_at
            )
            VALUES (
              ${paymentOrderId},
              ${cotacao.id},
              ${cotacao.client_id || null},
              'asaas',
              ${installment.id},
              ${installment.installment || paymentJson.installment || null},
              ${Number(installment.installmentNumber) || 1},
              ${String(installment.status || 'PENDING').toLowerCase()},
              ${installment.billingType || paymentJson.billingType || 'BOLETO'},
              ${Number(installment.value) || valorParcela},
              ${Number(installment.netValue) || null},
              ${installment.dueDate || dueDateStr},
              ${installment.invoiceUrl || null},
              ${installment.bankSlipUrl || null},
              ${extractPixPayload(installment.pixTransaction) || installment.pixQrCodeUrl || null},
              ${v2ModelTag === BILLING_MODELS.SINGLE_V2 ? 'single' : v2ModelTag === BILLING_MODELS.CARD_NATIVE_V2 ? 'card' : null},
              ${JSON.stringify(installment)}::jsonb,
              NOW()
            )
            ON CONFLICT (provider, external_payment_id)
            DO UPDATE SET
              status = EXCLUDED.status,
              net_amount = EXCLUDED.net_amount,
              due_date = EXCLUDED.due_date,
              invoice_url = EXCLUDED.invoice_url,
              bank_slip_url = EXCLUDED.bank_slip_url,
              pix_qr_code_url = EXCLUDED.pix_qr_code_url,
              raw_payload = EXCLUDED.raw_payload,
              updated_at = NOW()
          `;
        }

        // 8. Atualiza a cotação no Banco
        clientData.checkoutId = checkoutId;
        clientData.linkBoleto = linkBoleto;
        clientData.invoiceUrl = paymentJson.invoiceUrl || linkBoleto;
        clientData.billingType = paymentJson.billingType || billingType;
        clientData.formaPagamento = paymentJson.billingType || billingType;
        clientData.dataVencimento = dueDateStr;
        clientData.paymentOrderId = paymentOrderId || null;
        clientData.externalInstallmentId = externalInstallmentId;

        await tx`
          UPDATE cotacoes
          SET
            status = CASE
              WHEN status IN ('aprovada', 'emitida') THEN status
              ELSE 'pagamento_gerado'
            END,
            premio_final = ${valorTotal},
            client_data = ${JSON.stringify(clientData)}::text::jsonb,
            updated_at = NOW()
          WHERE id = ${cotacao.id}
        `;
      }
    });

    // Se houve conflito concorrente de inserção (outra requisição gerou pagamento no mesmo instante):
    if (isConflict) {
      logger.warn(
        { cotacaoId: cotacao.id, redundantPaymentId: paymentJson.id },
        'asaas.payment.concurrent_race_detected_cleaning_up_redundant_charge'
      );

      // Limpa a cobrança duplicada imediatamente no Asaas para não gerar cobrança fantasma
      if (externalInstallmentId) {
        await deleteAsaasInstallment(externalInstallmentId).catch(() => {});
      } else if (paymentJson.id) {
        await deleteAsaasPayment(paymentJson.id).catch(() => {});
      }

      // Recupera e retorna a ordem vencedora que já foi salva no banco
      const [winnerOrder] = await sql<any[]>`
        SELECT external_payment_id, invoice_url, bank_slip_url, due_date::text AS due_date, status
        FROM payment_orders
        WHERE cotacao_id = ${cotacao.id}
        LIMIT 1
      `;

      if (winnerOrder) {
        return {
          ok: true,
          checkoutId: winnerOrder.external_payment_id,
          linkBoleto: winnerOrder.bank_slip_url || winnerOrder.invoice_url,
          dueDate: winnerOrder.due_date,
          alreadyExisted: true,
        };
      }
    }

    // 9. Dispara evento de domínio FATURA_GERADA para envio de e-mail ao cliente
    await dispatchFaturaGerada(checkoutId, linkBoleto);

    return {
      ok: true,
      checkoutId,
      linkBoleto,
      dueDate: dueDateStr,
      netValue,
    };
  } catch (err: unknown) {
    logger.error({ err, cotacaoId }, 'asaas.payment.unexpected_failed');
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Erro interno ao gerar cobrança no Asaas',
    };
  }
}
