import { NextRequest } from 'next/server';
import { verifyAuth, unauthorized, isInternalUser, canApplyManualDiscount } from '@/lib/auth';
import { getAccessibleQuoteById } from '@/lib/access';
import { upsertInsuranceClient } from '@/lib/insurance-ops';
import { parseJsonbField } from '@/lib/json-safe';
import { calcularPrecoServidor, isWixQuote, opcoesPagamentoDoSnapshot, precoErrorResponse, snapshotFields, snapshotFromClientData, stripSnapshotKeys, type OpcaoPagamentoCongelada, type PrecoCalculado } from '@/lib/pricing';
import { parseCurrencyToNumber, sanitizePlanFinancials, calculatePolicyExpiryDate } from '@/lib/format';
import { parseAtuacaoList } from '@/lib/atuacao';
import { buildClientePerfil } from '@/lib/client-perfil';
import { sql } from '@/lib/pg';
import { logger } from '@/lib/logger';
import { isHealthQuote } from '@/lib/product-schemas';
import {
  isContratoAssinadoPeloCliente,
  normalizarMotivoCorrecao,
  podeCorrigirFinanceiroPosAssinatura,
  possuiPagamentoRecebido,
  cancelarCobrancasPendentes,
  anexarHistoricoCorrecao,
  auditarCorrecaoContrato,
  MENSAGEM_MOTIVO_OBRIGATORIO,
  type RegistroCorrecaoContrato,
} from '@/lib/contrato-correcao';
import { parseDateInput } from '@/lib/client-data-atividade';

// Opções de parcelamento da etapa de pagamento de uma cotação com snapshot (tabela, desconto e juro congelados).
// Sem snapshot (ou venda do site Wix): null, a tela segue com a grade de hoje. Falha de leitura: null.
async function gradePagamentoDaCotacao(c: Record<string, any>): Promise<OpcaoPagamentoCongelada[] | null> {
  try {
    const cd = parseJsonbField<Record<string, any>>(c.client_data);
    const snapshot = snapshotFromClientData(cd);
    if (!snapshot || isWixQuote({ flow_type: c.flow_type, client_data: cd })) return null;
    return await opcoesPagamentoDoSnapshot(snapshot, cd.tipo || cd.tipoDePlano || cd.nomePlano || cd.plano || null);
  } catch (err) {
    logger.error({ err, cotacaoId: c.id }, 'api.cotacoes.grade_pagamento.failed');
    return null;
  }
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const publicToken = req.headers.get('x-public-token');
  const { id } = await params;
  // A etapa de pagamento pede as opções congeladas da cotação (mesma autorização da leitura da cotação).
  const pedeGradePagamento = new URL(req.url).searchParams.get('gradePagamento') === '1';
  const comGrade = async (c: Record<string, any>) =>
    pedeGradePagamento ? { gradePagamento: await gradePagamentoDaCotacao(c) } : {};

  try {
    if (publicToken) {
      const [link] = await sql`
        SELECT partner_id FROM public_sale_links
        WHERE token = ${publicToken} AND status IN ('active', 'used') AND (expires_at IS NULL OR expires_at > NOW())
      `;
      if (!link) return Response.json({ error: 'Token público inválido' }, { status: 401 });

      const [cotacao] = await sql`
        SELECT * FROM cotacoes
        WHERE id = ${id} AND source_token = ${publicToken} AND partner_id = ${link.partner_id}
        LIMIT 1
      `;
      if (!cotacao) return Response.json({ error: 'Cotação não encontrada' }, { status: 404 });
      return Response.json({ ok: true, cotacao, ...(await comGrade(cotacao)) });
    }

    const user = await verifyAuth();
    if (!user) return unauthorized();

    const accessible = await getAccessibleQuoteById(id, user);
    if (!accessible) {
      return Response.json({ error: 'Cotação não encontrada ou acesso negado' }, { status: 404 });
    }

    const [cotacao] = await sql`
      SELECT
        c.*,
        p.name AS product_name,
        p.flow_key AS product_flow_key,
        part.nome_fantasia AS partner_name,
        part.razao_social AS partner_razao_social
      FROM cotacoes c
      LEFT JOIN products p ON p.id = c.product_id
      LEFT JOIN partners part ON part.id = c.partner_id
      WHERE c.id = ${id}
      LIMIT 1
    `;

    return Response.json({ ok: true, cotacao: cotacao || accessible, ...(await comGrade(cotacao || accessible)) });
  } catch (err) {
    logger.error({ err, id }, 'api.cotacoes.get_by_id.failed');
    return Response.json({ error: 'Erro interno ao buscar cotação' }, { status: 500 });
  }
}

function parseBirthDateInput(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;

  let y: string, m: string, d: string;
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(trimmed)) {
    [d, m, y] = trimmed.split('/');
  } else if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    [y, m, d] = trimmed.slice(0, 10).split('-');
  } else {
    return null;
  }

  const yearNum = parseInt(y, 10);
  const monthNum = parseInt(m, 10);
  const dayNum = parseInt(d, 10);
  if (isNaN(yearNum) || isNaN(monthNum) || isNaN(dayNum)) return null;
  if (yearNum < 1900 || yearNum > 2100 || monthNum < 1 || monthNum > 12 || dayNum < 1 || dayNum > 31) {
    return null;
  }

  return `${yearNum}-${String(monthNum).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
}

// Campos de preço do client_data preservados quando a edição não muda nenhuma entrada de preço.
const CAMPOS_PRECO_CLIENT_DATA = [
  'valor',
  'premioFinal',
  'valorTotal',
  'valorParcela',
  'valorOriginal',
  'valorDesconto',
  'descontoPercentual',
  'descontoManualPercent',
  'parcela',
  'qtdParcelas',
] as const;

function pickField<T = unknown>(key: string, ...sources: (Record<string, unknown> | undefined | null)[]): T | undefined {
  for (const src of sources) {
    if (src && src[key] !== undefined && src[key] !== null) {
      return src[key] as T;
    }
  }
  return undefined;
}

function normalizeSimNao(val: unknown): 'Sim' | 'Não' | undefined {
  if (val === undefined || val === null) return undefined;
  if (typeof val === 'boolean') return val ? 'Sim' : 'Não';
  if (typeof val === 'number') return val === 1 ? 'Sim' : 'Não';
  const s = String(val).trim().toLowerCase();
  if (['sim', 's', 'true', '1'].includes(s)) return 'Sim';
  if (['nao', 'não', 'n', 'false', '0'].includes(s)) return 'Não';
  return undefined;
}

function cleanString(val: unknown): string | undefined {
  if (val === undefined || val === null) return undefined;
  const s = String(val).trim();
  return s.length > 0 ? s : undefined;
}

function cleanUf(val: unknown): string | undefined {
  if (val === undefined || val === null) return undefined;
  const s = String(val).trim().toUpperCase();
  return s ? s.slice(0, 2) : undefined;
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  try {
    const user = await verifyAuth();
    if (!user) return unauthorized();

    const cotacao = await getAccessibleQuoteById(id, user);
    if (!cotacao) {
      return Response.json({ error: 'Cotação não encontrada ou acesso negado' }, { status: 404 });
    }

    const payload = await req.json();

    const currentClientData = parseJsonbField<Record<string, unknown>>(cotacao.client_data);
    const inputClientData = parseJsonbField<Record<string, unknown>>(payload.client_data);

    // Normalização dos dados cadastrais do cliente (aceita camelCase ou snake_case)
    const rawClientName = payload.clientName ?? payload.client_name ?? inputClientData.nome;
    const clientName = rawClientName !== undefined
      ? String(rawClientName).trim()
      : cotacao.client_name;

    let clientCpfCnpj = cotacao.client_cpf_cnpj;
    const rawCpfCnpj = payload.clientCpfCnpj ?? payload.client_cpf_cnpj ?? inputClientData.cpfCnpj;
    if (rawCpfCnpj !== undefined) {
      const normalizedDoc = String(rawCpfCnpj).replace(/\D/g, '');
      if (normalizedDoc) {
        if (normalizedDoc.length !== 11 && normalizedDoc.length !== 14) {
          return Response.json({ error: 'CPF deve conter 11 dígitos ou CNPJ deve conter 14 dígitos' }, { status: 400 });
        }
        clientCpfCnpj = normalizedDoc;
      }
    }

    const rawEmail = payload.clientEmail ?? payload.client_email ?? inputClientData.email;
    const clientEmail = rawEmail !== undefined
      ? (rawEmail ? String(rawEmail).trim().toLowerCase() : null)
      : cotacao.client_email;

    const rawPhone = payload.clientPhone ?? payload.client_phone ?? inputClientData.celular ?? inputClientData.telefone;
    const clientPhone = rawPhone !== undefined
      ? (rawPhone ? String(rawPhone).trim() : null)
      : cotacao.client_phone;

    // Data de nascimento
    let birthDate: string | null = null;
    const rawBirthDate = payload.birthDate ?? payload.birth_date ?? inputClientData.dataNascto ?? inputClientData.birth_date;
    if (rawBirthDate !== undefined) {
      birthDate = parseBirthDateInput(rawBirthDate);
    } else if (currentClientData.dataNascto) {
      birthDate = parseBirthDateInput(String(currentClientData.dataNascto));
    }

    // Endereço (aceita payload.address ou campos diretos em payload.client_data ou cotacao.client_data)
    const currentAddress = {
      cep: String(inputClientData.cep || currentClientData.cep || ''),
      logradouro: String(inputClientData.logradouro || inputClientData.rua || currentClientData.logradouro || currentClientData.rua || ''),
      numero: String(inputClientData.numero || currentClientData.numero || ''),
      complemento: String(inputClientData.complemento || currentClientData.complemento || ''),
      bairro: String(inputClientData.bairro || currentClientData.bairro || ''),
      cidade: String(inputClientData.cidade || currentClientData.cidade || ''),
      uf: String(inputClientData.uf || currentClientData.uf || ''),
    };

    const updatedAddress = payload.address ? {
      cep: payload.address.cep !== undefined ? String(payload.address.cep).trim() : currentAddress.cep,
      logradouro: payload.address.logradouro !== undefined ? String(payload.address.logradouro).trim() : currentAddress.logradouro,
      numero: payload.address.numero !== undefined ? String(payload.address.numero).trim() : currentAddress.numero,
      complemento: payload.address.complemento !== undefined ? String(payload.address.complemento).trim() : currentAddress.complemento,
      bairro: payload.address.bairro !== undefined ? String(payload.address.bairro).trim() : currentAddress.bairro,
      cidade: payload.address.cidade !== undefined ? String(payload.address.cidade).trim() : currentAddress.cidade,
      uf: payload.address.uf !== undefined ? String(payload.address.uf).trim().toUpperCase() : currentAddress.uf,
    } : currentAddress;

    // Lista de campos protegidos do sistema que nunca podem ser sobrescritos pelo cliente via PATCH
    const PROTECTED_CLIENT_DATA_KEYS = [
      'contratoToken',
      'docToken',
      'signUrl',
      'sign_url',
      'contratoGeradoEm',
      'clienteAssinou',
      'corretoraAssinou',
      'statusAssinatura',
      'historicoCorrecoesContrato',
      'checkoutId',
      'asaasCustomerId',
      'asaasPaymentId',
      'asaasPaymentStatus',
      'asaasSubscriptionId',
      'asaasInvoiceUrl',
      'asaasBankSlipUrl',
      'asaasPixQrCode',
      'asaasPixCopiaECola',
      'status',
      'partnerId',
      'partner_id',
      'clientId',
      'client_id',
    ];

    // Snapshot do preço (priceTableId, semJuros, cupomCodigo...) só o servidor grava: remove o que veio do cliente.
    // O cupom pedido na edição é lido de inputClientData abaixo, antes de ser removido aqui.
    const sanitizedInputClientData: Record<string, unknown> = stripSnapshotKeys(inputClientData);
    for (const key of PROTECTED_CLIENT_DATA_KEYS) {
      delete sanitizedInputClientData[key];
    }

    // Status rascunho, enviada ou contrato_gerado (aguardando assinatura):
    // Permite atualizar campos de proposta e recalcular prêmio. Caso a cotação já possua
    // minuta gerada, a alteração marcará a minuta como desatualizada para que o operador possa regerá-la na ZapSign.
    // Status assinado, pagamento_gerado, aprovada, emitida:
    // Preserva os valores financeiros originais da cotação para integridade com os títulos já assinados/gerados.
    let isFinancialMutable = ['rascunho', 'enviada', 'contrato_gerado'].includes(cotacao.status);

    // Correção financeira após assinatura (ex.: desconto esquecido). Permitida ao gestor do
    // vendedor, diretor, gestão da corretora e admin, com motivo obrigatório e sem nenhum
    // pagamento recebido. Cancela a cobrança pendente e o contrato volta a aguardar assinatura.
    const correcaoSolicitada = (payload.correcaoPosAssinatura || null) as { tipo?: string; motivo?: unknown } | null;
    const contratoAssinadoAtual = isContratoAssinadoPeloCliente(cotacao.status, currentClientData as Record<string, any>);
    let correcaoFinanceira: { motivo: string } | null = null;
    if (correcaoSolicitada?.tipo === 'financeira' && contratoAssinadoAtual) {
      if (!podeCorrigirFinanceiroPosAssinatura(user)) {
        return Response.json(
          { error: 'Correção de valores após a assinatura só pode ser feita pelo gestor do vendedor, diretor ou administrador.' },
          { status: 403 }
        );
      }
      const motivo = normalizarMotivoCorrecao(correcaoSolicitada.motivo);
      if (!motivo) {
        return Response.json({ error: MENSAGEM_MOTIVO_OBRIGATORIO, requiresMotivo: true }, { status: 422 });
      }
      if (await possuiPagamentoRecebido(cotacao.id)) {
        return Response.json(
          { error: 'Esta proposta já possui pagamento recebido. A correção de valores deve ser encaminhada ao administrador.' },
          { status: 409 }
        );
      }
      correcaoFinanceira = { motivo };
      isFinancialMutable = true;
    }

    const proposal = (payload.proposalData || {}) as Record<string, unknown>;

    const rawImportancia = proposal.importanciaSegurada ?? payload.importancia_segurada ?? payload.importanciaSegurada ?? (isFinancialMutable ? sanitizedInputClientData.valorCobertura : undefined);
    let importanciaSegurada: number | null = cotacao.importancia_segurada !== null ? Number(cotacao.importancia_segurada) : null;
    if (isFinancialMutable && rawImportancia !== undefined) {
      const num = parseCurrencyToNumber(rawImportancia, 0);
      if (num > 0) importanciaSegurada = num;
    }

    const rawPlanoCodigo =
      proposal.tipoDePlano ??
      proposal.tipo ??
      payload.tipoDePlano ??
      payload.tipo ??
      sanitizedInputClientData.tipoDePlano ??
      sanitizedInputClientData.tipo;
    const planoCodigo: string = isFinancialMutable && rawPlanoCodigo !== undefined && String(rawPlanoCodigo).trim() !== ''
      ? String(rawPlanoCodigo).trim()
      : String(currentClientData.tipo ?? currentClientData.tipoDePlano ?? currentClientData.nomePlano ?? 'RC Advogados');

    const rawPlanoNome =
      proposal.planoNome ??
      proposal.nomePlano ??
      payload.plano_nome ??
      payload.nomePlano ??
      sanitizedInputClientData.nomePlano;
    const planoNome: string = isFinancialMutable && rawPlanoNome !== undefined && String(rawPlanoNome).trim() !== ''
      ? String(rawPlanoNome).trim()
      : String(currentClientData.nomePlano ?? planoCodigo);

    const rawFranquia = proposal.franquia ?? payload.planoFranquia ?? payload.franquia ?? sanitizedInputClientData.planoFranquia;
    const franquia = rawFranquia !== undefined
      ? String(rawFranquia)
      : (currentClientData.planoFranquia || currentClientData.franquia || 'R$ 1.000,00');

    const rawParcela = proposal.parcela ?? payload.parcela ?? sanitizedInputClientData.parcela;
    // Quantidade de parcelas é valor financeiro: após a assinatura só muda via correção financeira.
    const parcela = isFinancialMutable && rawParcela !== undefined
      ? (Number(rawParcela) || 1)
      : (Number(currentClientData.parcela) || 1);

    const rawNotes = proposal.notes ?? payload.notes ?? sanitizedInputClientData.observacoes;
    const notes = rawNotes !== undefined
      ? (rawNotes ? String(rawNotes) : null)
      : cotacao.notes;

    const cupomCodigo = (payload.cupomCodigo ?? inputClientData.cupomCodigo ?? currentClientData.cupomCodigo) as string | null | undefined;

    // Cotação vinda do site Wix segue no cálculo antigo também na edição (o cliente viu o preço do Wix).
    const origemVenda: 'duolife' | 'wix' = isWixQuote({
      flow_type: (cotacao as Record<string, unknown>).flow_type,
      client_data: currentClientData,
    })
      ? 'wix'
      : 'duolife';

    // Extração de prêmio manual: permitido APENAS para operadores internos (isInternalUser)
    // quando enviado explicitamente em payload.premioFinal / proposalData.premioFinal.
    // Nunca utiliza sanitizedInputClientData.valor para evitar manipulação por parceiro ou reenvio de valor antigo.
    const rawAdminPremio = isInternalUser(user)
      ? (proposal.premioFinal ?? payload.premioFinal ?? payload.premio_final)
      : undefined;
    let userSpecifiedPremio: number | null = null;
    if (isFinancialMutable && rawAdminPremio !== undefined && rawAdminPremio !== null && rawAdminPremio !== '') {
      const parsed = parseCurrencyToNumber(rawAdminPremio, 0);
      if (parsed > 0) {
        userSpecifiedPremio = parsed;
      }
    }

    const premioOriginal: number | null = cotacao.premio_final !== null ? Number(cotacao.premio_final) : null;
    let premioFinal: number | null = premioOriginal;
    let valorParcelaCalculada: number | null = null;
    let parcelasCalculadas: number = parcela;
    // Preço recalculado nesta edição (sem snapshot): reescreve o snapshot inteiro gravado na cotação.
    let precoRecalculado: PrecoCalculado | null = null;

    let resolvedFlowKey =
      (cotacao as Record<string, unknown>).product_flow_key ||
      cotacao.flow_key ||
      sanitizedInputClientData.flowKey ||
      currentClientData.flowKey ||
      null;
    if (!resolvedFlowKey && cotacao.product_id) {
      const [prodRow] = await sql`SELECT flow_key FROM products WHERE id = ${cotacao.product_id} LIMIT 1`;
      resolvedFlowKey = prodRow?.flow_key || null;
    }

    const isSaude = isHealthQuote(
      { product_flow_key: resolvedFlowKey as string, flow_key: resolvedFlowKey as string, product_id: cotacao.product_id },
      sanitizedInputClientData.oab ? sanitizedInputClientData : currentClientData
    );

    const resolvedGrupoTarifario = isSaude
      ? (String(
          sanitizedInputClientData.grupoTarifario ||
          proposal.grupoTarifario ||
          currentClientData.grupoTarifario ||
          currentClientData.grupo ||
          ''
        ).trim() || null)
      : null;

    // Só recalcula (sem snapshot) quando muda uma entrada de preço: plano, parcelas, desconto do vendedor, cupom,
    // grupo tarifário (Saúde) ou prêmio manual. Edição só cadastral não toca no preço nem no snapshot gravados.
    const descontoManualPedido = Number(
      proposal.descontoManualPercent ??
      payload.descontoManualPercent ??
      sanitizedInputClientData.descontoManualPercent ??
      currentClientData.descontoManualPercent
    ) || 0;
    // Cotação com cupom congelado: um "desconto do vendedor" igual ao percentual do cupom é só o eco do desconto
    // exibido (telas antigas o reenviam). Não é mudança de preço nem desconto do vendedor: vale o gravado (0).
    const descontoManualGravado = Number(currentClientData.descontoManualPercent) || 0;
    const snapshotAtual = snapshotFromClientData(currentClientData as Record<string, any>);
    const ecoDoCupom =
      snapshotAtual?.descontoOrigem === 'cupom' &&
      descontoManualPedido !== descontoManualGravado &&
      descontoManualPedido === snapshotAtual.descontoPercentual;
    const descontoManualSolicitado = ecoDoCupom ? descontoManualGravado : descontoManualPedido;
    const normCupom = (v: unknown) => String(v ?? '').trim().toUpperCase();
    const planoAtual = String(currentClientData.tipo ?? currentClientData.tipoDePlano ?? currentClientData.nomePlano ?? 'RC Advogados');
    const grupoAtual = String(currentClientData.grupoTarifario || currentClientData.grupo || '').trim() || null;
    const precoAlterado = isFinancialMutable && (
      userSpecifiedPremio !== null ||
      planoCodigo !== planoAtual ||
      parcela !== (Number(currentClientData.parcela) || 1) ||
      descontoManualSolicitado !== descontoManualGravado ||
      normCupom(cupomCodigo) !== normCupom(currentClientData.cupomCodigo) ||
      (isSaude && resolvedGrupoTarifario !== grupoAtual)
    );

    if (precoAlterado) {
      if (userSpecifiedPremio !== null && userSpecifiedPremio > 0) {
        // Operador interno editou explicitamente o valor do prêmio
        premioFinal = userSpecifiedPremio;
        parcelasCalculadas = parcela;
        valorParcelaCalculada = parcelasCalculadas > 0
          ? Math.round((premioFinal / parcelasCalculadas) * 100) / 100
          : premioFinal;
      } else {
        let precoCalculado: PrecoCalculado | null;
        try {
          precoCalculado = await calcularPrecoServidor({
            tipoDePlano: planoCodigo,
            qtdParcelasSolicitada: parcela,
            cupomCodigo,
            descontoManualPercent: canApplyManualDiscount(user) || correcaoFinanceira ? descontoManualSolicitado : 0,
            flowKey: resolvedFlowKey ? String(resolvedFlowKey) : null,
            productId: cotacao.product_id,
            grupoTarifario: resolvedGrupoTarifario,
            origem: origemVenda,
          });
        } catch (err) {
          const resposta = precoErrorResponse(err);
          if (resposta) return resposta;
          throw err;
        }

        if (precoCalculado) {
          precoRecalculado = precoCalculado;
          premioFinal = precoCalculado.valorTotal;
          valorParcelaCalculada = precoCalculado.valorParcela;
          parcelasCalculadas = precoCalculado.qtdParcelas;
        } else if (!isInternalUser(user)) {
          // Sem preço para o plano pedido (ex.: fora da tabela): nunca grava o plano novo com o prêmio antigo.
          return Response.json({ error: 'Não foi possível calcular o preço oficial do plano selecionado' }, { status: 422 });
        }
      }
    }

    // Auto-cura de valores inflados (* 100) decorrentes de bugs legados
    const sanitizedFinancials = sanitizePlanFinancials({
      planoNome,
      cobertura: importanciaSegurada,
      premio: premioFinal,
    });
    if (sanitizedFinancials.cobertura > 0) {
      importanciaSegurada = sanitizedFinancials.cobertura;
    }
    // Sem mudança de preço, só aplica a auto-cura quando ela de fato corrige um valor inflado.
    if (
      sanitizedFinancials.premio > 0 &&
      (precoAlterado || (premioFinal !== null && premioFinal >= 10000 && sanitizedFinancials.premio !== premioFinal))
    ) {
      premioFinal = sanitizedFinancials.premio;
      if (parcelasCalculadas > 0 && premioFinal !== null) {
        valorParcelaCalculada = Math.round((premioFinal / parcelasCalculadas) * 100) / 100;
      }
    }

    // Fontes para dados da proposta, escritório, underwriting e conselhos de classe
    const rawProposalSources = [proposal, sanitizedInputClientData, payload as Record<string, unknown>];

    // --- 1. ESCRITÓRIO ---
    const rawAssociado = pickField('associadoEscritorio', ...rawProposalSources);
    const rawNomeEscritorio = pickField('nomeEscritorio', ...rawProposalSources);
    const rawEscritorioAssociado = pickField('escritorioAssociado', ...rawProposalSources);
    const rawEscritorio = pickField('escritorio', ...rawProposalSources);

    let associadoEscritorio: string | undefined;
    if (rawAssociado !== undefined) {
      associadoEscritorio = normalizeSimNao(rawAssociado);
    } else if (rawEscritorioAssociado !== undefined) {
      const s = String(rawEscritorioAssociado).trim().toLowerCase();
      associadoEscritorio = (s === 'não associado' || s === 'nao associado' || s === 'não' || s === 'nao') ? 'Não' : 'Sim';
    } else if (rawNomeEscritorio !== undefined && String(rawNomeEscritorio).trim().length > 0) {
      associadoEscritorio = 'Sim';
    } else if (currentClientData.associadoEscritorio !== undefined) {
      associadoEscritorio = normalizeSimNao(currentClientData.associadoEscritorio) ?? String(currentClientData.associadoEscritorio);
    }

    const nomeEscritorio = cleanString(rawNomeEscritorio) ??
      cleanString(rawEscritorio && rawEscritorio !== 'Não associado' ? rawEscritorio : undefined) ??
      cleanString(currentClientData.nomeEscritorio);

    let escritorioAssociado: string | undefined;
    if (associadoEscritorio === 'Sim') {
      escritorioAssociado = nomeEscritorio || cleanString(rawEscritorioAssociado) || cleanString(rawEscritorio) || 'Sim (Associado a escritório)';
    } else if (associadoEscritorio === 'Não') {
      escritorioAssociado = 'Não associado';
    } else {
      escritorioAssociado = cleanString(rawEscritorioAssociado) ?? cleanString(currentClientData.escritorioAssociado);
    }

    const escritorio = cleanString(rawEscritorio) ??
      (associadoEscritorio === 'Não' ? 'Não associado' : (nomeEscritorio || escritorioAssociado || cleanString(currentClientData.escritorio)));

    const titularidade = cleanString(pickField('titularidade', ...rawProposalSources)) ?? cleanString(currentClientData.titularidade);
    const titularidadeTipo = cleanString(pickField('titularidadeTipo', ...rawProposalSources)) ?? cleanString(currentClientData.titularidadeTipo);
    const titularidadeOutro = cleanString(pickField('titularidadeOutro', ...rawProposalSources)) ?? cleanString(currentClientData.titularidadeOutro);
    const faturamentoAntes = cleanString(pickField('faturamentoAntes', ...rawProposalSources)) ?? cleanString(currentClientData.faturamentoAntes);
    const faturamentoDepois = cleanString(pickField('faturamentoDepois', ...rawProposalSources)) ?? cleanString(currentClientData.faturamentoDepois);

    // --- 2. ÁREAS DE ATUAÇÃO ---
    const rawEspecialidades = pickField('especialidades', ...rawProposalSources);
    const rawAtuacao = pickField('atuacao', ...rawProposalSources);

    let especialidades: string[] | undefined;
    let atuacao: string[] | string | undefined;

    if (rawEspecialidades !== undefined || rawAtuacao !== undefined) {
      const sourceForList = rawEspecialidades !== undefined ? rawEspecialidades : rawAtuacao;
      const parsedList = parseAtuacaoList(sourceForList);
      especialidades = parsedList;

      if (rawAtuacao !== undefined) {
        if (Array.isArray(rawAtuacao)) {
          atuacao = parseAtuacaoList(rawAtuacao);
        } else if (typeof rawAtuacao === 'string') {
          atuacao = rawAtuacao.trim();
        } else {
          atuacao = parsedList;
        }
      } else {
        atuacao = parsedList;
      }
    } else {
      if (currentClientData.especialidades !== undefined) {
        especialidades = parseAtuacaoList(currentClientData.especialidades);
      } else if (currentClientData.atuacao !== undefined) {
        especialidades = parseAtuacaoList(currentClientData.atuacao);
      }
      if (currentClientData.atuacao !== undefined) {
        atuacao = currentClientData.atuacao as string[] | string;
      }
    }

    // --- 3. QUESTIONÁRIO DE RISCO (UNDERWRITING) ---
    const rawPropostaRecusada = pickField('propostaRecusada', ...rawProposalSources);
    const propostaRecusada = rawPropostaRecusada !== undefined
      ? (normalizeSimNao(rawPropostaRecusada) ?? 'Não')
      : (normalizeSimNao(currentClientData.propostaRecusada) ?? cleanString(currentClientData.propostaRecusada) ?? 'Não');
    const propostaDetalhe = cleanString(pickField('propostaDetalhe', ...rawProposalSources)) ??
      cleanString(currentClientData.propostaDetalhe);

    const rawReclamacao = pickField('reclamacaoProfissional', ...rawProposalSources);
    const reclamacaoProfissional = rawReclamacao !== undefined
      ? (normalizeSimNao(rawReclamacao) ?? 'Não')
      : (normalizeSimNao(currentClientData.reclamacaoProfissional) ?? cleanString(currentClientData.reclamacaoProfissional) ?? 'Não');
    const reclamacaoDetalhe = cleanString(pickField('reclamacaoDetalhe', ...rawProposalSources)) ??
      cleanString(currentClientData.reclamacaoDetalhe);

    const rawInvestigacao = pickField('investigacaoAutoridade', ...rawProposalSources);
    const investigacaoAutoridade = rawInvestigacao !== undefined
      ? (normalizeSimNao(rawInvestigacao) ?? 'Não')
      : (normalizeSimNao(currentClientData.investigacaoAutoridade) ?? cleanString(currentClientData.investigacaoAutoridade) ?? 'Não');
    const investigacaoDetalhe = cleanString(pickField('investigacaoDetalhe', ...rawProposalSources)) ??
      cleanString(currentClientData.investigacaoDetalhe);

    const rawFatoTerceiros = pickField('fatoTerceiros', ...rawProposalSources);
    const fatoTerceiros = rawFatoTerceiros !== undefined
      ? (normalizeSimNao(rawFatoTerceiros) ?? 'Não')
      : (normalizeSimNao(currentClientData.fatoTerceiros) ?? cleanString(currentClientData.fatoTerceiros) ?? 'Não');
    const fatoDetalhe = cleanString(pickField('fatoDetalhe', ...rawProposalSources)) ??
      cleanString(currentClientData.fatoDetalhe);

    const rawPagouReclamacao = pickField('pagouReclamacao', ...rawProposalSources);
    const pagouReclamacao = rawPagouReclamacao !== undefined
      ? (normalizeSimNao(rawPagouReclamacao) ?? 'Não')
      : (normalizeSimNao(currentClientData.pagouReclamacao) ?? cleanString(currentClientData.pagouReclamacao) ?? 'Não');
    const pagouDetalhe = cleanString(pickField('pagouDetalhe', ...rawProposalSources)) ??
      cleanString(currentClientData.pagouDetalhe);

    // --- 3B. QUESTIONÁRIO DE RISCO MÉDICO & CAMPOS DE SAÚDE ---
    const grupoTarifario = cleanString(
      pickField('grupoTarifario', ...rawProposalSources) ??
      pickField('grupo', ...rawProposalSources)
    ) ?? cleanString(currentClientData.grupoTarifario ?? currentClientData.grupo);

    const grupoTarifarioLabel = cleanString(pickField('grupoTarifarioLabel', ...rawProposalSources)) ??
      cleanString(currentClientData.grupoTarifarioLabel);

    const rawAssociadoClinica = pickField('associadoClinica', ...rawProposalSources);
    const associadoClinica = rawAssociadoClinica !== undefined
      ? (normalizeSimNao(rawAssociadoClinica) ?? String(rawAssociadoClinica))
      : (normalizeSimNao(currentClientData.associadoClinica) ?? cleanString(currentClientData.associadoClinica));

    const nomeClinica = cleanString(pickField('nomeClinica', ...rawProposalSources)) ??
      cleanString(currentClientData.nomeClinica);

    const nomeHospital = cleanString(pickField('nomeHospital', ...rawProposalSources)) ??
      cleanString(currentClientData.nomeHospital);

    const modalidadeContratacao = cleanString(pickField('modalidadeContratacao', ...rawProposalSources)) ??
      cleanString(currentClientData.modalidadeContratacao);

    const registroProfissionalNumero = cleanString(pickField('registroProfissionalNumero', ...rawProposalSources)) ??
      cleanString(currentClientData.registroProfissionalNumero);
    const registroProfissionalUf = cleanUf(pickField('registroProfissionalUf', ...rawProposalSources)) ??
      cleanUf(currentClientData.registroProfissionalUf);

    const currentQuestionarioRisco = (currentClientData.questionarioRisco && typeof currentClientData.questionarioRisco === 'object')
      ? (currentClientData.questionarioRisco as Record<string, unknown>)
      : {};
    const inputQuestionarioRisco = pickField<Record<string, unknown>>('questionarioRisco', ...rawProposalSources);
    const medRiskSources: (Record<string, unknown> | undefined | null)[] = [
      inputQuestionarioRisco && typeof inputQuestionarioRisco === 'object' ? inputQuestionarioRisco : null,
      ...rawProposalSources,
      currentQuestionarioRisco,
      currentClientData,
    ];

    const rawProcessoConselho = pickField('processoConselho', ...medRiskSources);
    const processoConselho = rawProcessoConselho !== undefined
      ? (normalizeSimNao(rawProcessoConselho) ?? String(rawProcessoConselho))
      : undefined;
    const processoConselhoDetalhe = cleanString(
      pickField('processoConselho_detalhe', ...medRiskSources) ??
      pickField('processoConselhoDetalhe', ...medRiskSources)
    );

    const rawReclamacaoErroMedico = pickField('reclamacaoErroMedico', ...medRiskSources);
    const reclamacaoErroMedico = rawReclamacaoErroMedico !== undefined
      ? (normalizeSimNao(rawReclamacaoErroMedico) ?? String(rawReclamacaoErroMedico))
      : undefined;
    const reclamacaoErroMedicoDetalhe = cleanString(
      pickField('reclamacaoErroMedico_detalhe', ...medRiskSources) ??
      pickField('reclamacaoErroMedicoDetalhe', ...medRiskSources)
    );

    const rawComplicacoesCirurgicas = pickField('complicacoesCirurgicas', ...medRiskSources);
    const complicacoesCirurgicas = rawComplicacoesCirurgicas !== undefined
      ? (normalizeSimNao(rawComplicacoesCirurgicas) ?? String(rawComplicacoesCirurgicas))
      : undefined;
    const complicacoesCirurgicasDetalhe = cleanString(
      pickField('complicacoesCirurgicas_detalhe', ...medRiskSources) ??
      pickField('complicacoesCirurgicasDetalhe', ...medRiskSources)
    );

    const rawFatoPotencial = pickField('fatoPotencial', ...medRiskSources);
    const fatoPotencial = rawFatoPotencial !== undefined
      ? (normalizeSimNao(rawFatoPotencial) ?? String(rawFatoPotencial))
      : undefined;
    const fatoPotencialDetalhe = cleanString(
      pickField('fatoPotencial_detalhe', ...medRiskSources) ??
      pickField('fatoPotencialDetalhe', ...medRiskSources)
    );

    const rawPagamentoIndenizacao = pickField('pagamentoIndenizacao', ...medRiskSources);
    const pagamentoIndenizacao = rawPagamentoIndenizacao !== undefined
      ? (normalizeSimNao(rawPagamentoIndenizacao) ?? String(rawPagamentoIndenizacao))
      : undefined;
    const pagamentoIndenizacaoDetalhe = cleanString(
      pickField('pagamentoIndenizacao_detalhe', ...medRiskSources) ??
      pickField('pagamentoIndenizacaoDetalhe', ...medRiskSources)
    );

    const hasMedQuestionario =
      Object.keys(currentQuestionarioRisco).length > 0 ||
      Boolean(inputQuestionarioRisco && typeof inputQuestionarioRisco === 'object' && Object.keys(inputQuestionarioRisco).length > 0) ||
      processoConselho !== undefined ||
      reclamacaoErroMedico !== undefined ||
      complicacoesCirurgicas !== undefined ||
      fatoPotencial !== undefined ||
      pagamentoIndenizacao !== undefined;

    const mergedQuestionarioRisco = hasMedQuestionario
      ? {
          ...currentQuestionarioRisco,
          ...(inputQuestionarioRisco && typeof inputQuestionarioRisco === 'object' ? inputQuestionarioRisco : {}),
          ...(processoConselho !== undefined ? { processoConselho } : {}),
          ...(processoConselhoDetalhe !== undefined ? { processoConselho_detalhe: processoConselhoDetalhe, processoConselhoDetalhe } : {}),
          ...(reclamacaoErroMedico !== undefined ? { reclamacaoErroMedico } : {}),
          ...(reclamacaoErroMedicoDetalhe !== undefined ? { reclamacaoErroMedico_detalhe: reclamacaoErroMedicoDetalhe, reclamacaoErroMedicoDetalhe } : {}),
          ...(complicacoesCirurgicas !== undefined ? { complicacoesCirurgicas } : {}),
          ...(complicacoesCirurgicasDetalhe !== undefined ? { complicacoesCirurgicas_detalhe: complicacoesCirurgicasDetalhe, complicacoesCirurgicasDetalhe } : {}),
          ...(fatoPotencial !== undefined ? { fatoPotencial } : {}),
          ...(fatoPotencialDetalhe !== undefined ? { fatoPotencial_detalhe: fatoPotencialDetalhe, fatoPotencialDetalhe } : {}),
          ...(pagamentoIndenizacao !== undefined ? { pagamentoIndenizacao } : {}),
          ...(pagamentoIndenizacaoDetalhe !== undefined ? { pagamentoIndenizacao_detalhe: pagamentoIndenizacaoDetalhe, pagamentoIndenizacaoDetalhe } : {}),
        }
      : undefined;

    // --- 4. SEGURO ANTERIOR (RENOVAÇÃO) ---
    const rawRenovacao = pickField('isRenovacao', ...rawProposalSources) ??
      pickField('renovacao', ...rawProposalSources);

    let isRenovacao: string | undefined;
    let renovacao: boolean | undefined;

    if (rawRenovacao !== undefined) {
      if (typeof rawRenovacao === 'boolean') {
        renovacao = rawRenovacao;
        isRenovacao = rawRenovacao ? 'Sim' : 'Não';
      } else {
        const norm = normalizeSimNao(rawRenovacao);
        if (norm) {
          isRenovacao = norm;
          renovacao = norm === 'Sim';
        } else {
          isRenovacao = String(rawRenovacao);
          renovacao = rawRenovacao === 'true' || rawRenovacao === 'Sim';
        }
      }
    } else {
      if (currentClientData.isRenovacao !== undefined) {
        isRenovacao = String(currentClientData.isRenovacao);
      }
      if (currentClientData.renovacao !== undefined) {
        renovacao = Boolean(currentClientData.renovacao);
      } else if (isRenovacao !== undefined) {
        renovacao = isRenovacao === 'Sim';
      }
    }

    const seguradora = cleanString(pickField('seguradora', ...rawProposalSources)) ?? cleanString(currentClientData.seguradora);
    const limite = cleanString(pickField('limite', ...rawProposalSources)) ??
      cleanString(pickField('lmiAnterior', ...rawProposalSources)) ??
      cleanString(currentClientData.limite) ??
      cleanString(currentClientData.lmiAnterior);
    const franquiaAnterior = cleanString(pickField('franquiaAnterior', ...rawProposalSources)) ?? cleanString(currentClientData.franquiaAnterior);
    const dataRetroativa = cleanString(pickField('dataRetroativa', ...rawProposalSources)) ??
      cleanString(pickField('retroatividade', ...rawProposalSources)) ??
      cleanString(currentClientData.dataRetroativa) ??
      cleanString(currentClientData.retroatividade);

    // --- 5. PESSOAS POLITICAMENTE EXPOSTAS (PPE) ---
    const rawPpeCargos = pickField('ppeCargos', ...rawProposalSources);
    let ppeCargos: string | boolean | undefined;
    if (rawPpeCargos !== undefined) {
      if (typeof rawPpeCargos === 'boolean') {
        ppeCargos = rawPpeCargos;
      } else {
        ppeCargos = normalizeSimNao(rawPpeCargos) ?? String(rawPpeCargos);
      }
    } else if (currentClientData.ppeCargos !== undefined) {
      ppeCargos = currentClientData.ppeCargos as string | boolean;
    }

    const rawPpeRepresenta = pickField('ppeRepresenta', ...rawProposalSources);
    let ppeRepresenta: string | boolean | undefined;
    if (rawPpeRepresenta !== undefined) {
      if (typeof rawPpeRepresenta === 'boolean') {
        ppeRepresenta = rawPpeRepresenta;
      } else {
        ppeRepresenta = normalizeSimNao(rawPpeRepresenta) ?? String(rawPpeRepresenta);
      }
    } else if (currentClientData.ppeRepresenta !== undefined) {
      ppeRepresenta = currentClientData.ppeRepresenta as string | boolean;
    }

    const rawPpeCargoSelect = pickField('ppeCargoSelect', ...rawProposalSources);
    let ppeCargoSelect: string | undefined;
    if (rawPpeCargoSelect !== undefined) {
      if (Array.isArray(rawPpeCargoSelect)) {
        ppeCargoSelect = rawPpeCargoSelect.map(String).join(', ');
      } else {
        ppeCargoSelect = cleanString(rawPpeCargoSelect);
      }
    } else if (currentClientData.ppeCargoSelect !== undefined) {
      ppeCargoSelect = Array.isArray(currentClientData.ppeCargoSelect)
        ? (currentClientData.ppeCargoSelect as unknown[]).map(String).join(', ')
        : cleanString(currentClientData.ppeCargoSelect);
    }

    // --- 6. REGISTROS DE CLASSE ADICIONAIS ---
    const oab = cleanString(pickField('oab', ...rawProposalSources)) ?? cleanString(currentClientData.oab);
    const oabUf = cleanUf(pickField('oabUf', ...rawProposalSources) ?? pickField('ufOab', ...rawProposalSources)) ??
      cleanUf(currentClientData.oabUf ?? currentClientData.ufOab);

    const crm = cleanString(pickField('crm', ...rawProposalSources)) ?? cleanString(currentClientData.crm);
    const crmUf = cleanUf(pickField('crmUf', ...rawProposalSources) ?? pickField('ufCrm', ...rawProposalSources)) ??
      cleanUf(currentClientData.crmUf ?? currentClientData.ufCrm);

    const rqe = cleanString(pickField('rqe', ...rawProposalSources)) ?? cleanString(currentClientData.rqe);

    const cro = cleanString(pickField('cro', ...rawProposalSources)) ?? cleanString(currentClientData.cro);
    const croUf = cleanUf(pickField('croUf', ...rawProposalSources) ?? pickField('ufCro', ...rawProposalSources)) ??
      cleanUf(currentClientData.croUf ?? currentClientData.ufCro);

    const creaCau = cleanString(pickField('creaCau', ...rawProposalSources)) ?? cleanString(currentClientData.creaCau);
    const creaCauUf = cleanUf(pickField('creaCauUf', ...rawProposalSources) ?? pickField('ufCreaCau', ...rawProposalSources)) ??
      cleanUf(currentClientData.creaCauUf ?? currentClientData.ufCreaCau);

    const crc = cleanString(pickField('crc', ...rawProposalSources)) ?? cleanString(currentClientData.crc);
    const crcUf = cleanUf(pickField('crcUf', ...rawProposalSources) ?? pickField('ufCrc', ...rawProposalSources)) ??
      cleanUf(currentClientData.crcUf ?? currentClientData.ufCrc);

    // --- 7. VIGÊNCIA DA PROPOSTA ---
    const rawDataInicioVigencia = pickField('dataInicioVigencia', ...rawProposalSources) ??
      pickField('vigencia', ...rawProposalSources) ??
      pickField('dataVigencia', ...rawProposalSources);
    const dataInicioVigencia = cleanString(rawDataInicioVigencia) ??
      cleanString(currentClientData.dataInicioVigencia) ??
      cleanString(currentClientData.vigencia) ??
      cleanString(currentClientData.dataVigencia);

    // Mesclagem de client_data preservando dados protegidos anteriores (tokens ZapSign, checkoutId, etc.)
    const mergedClientData: Record<string, unknown> = {
      ...currentClientData,
      ...sanitizedInputClientData,
      nome: clientName,
      cpfCnpj: clientCpfCnpj,
      email: clientEmail,
      celular: clientPhone,
      telefone: clientPhone,
      ...(birthDate ? { dataNascto: birthDate } : {}),
      // Endereço
      cep: updatedAddress.cep,
      logradouro: updatedAddress.logradouro,
      rua: updatedAddress.logradouro,
      numero: updatedAddress.numero,
      complemento: updatedAddress.complemento,
      bairro: updatedAddress.bairro,
      cidade: updatedAddress.cidade,
      uf: updatedAddress.uf,
      // Plano e coberturas oficiais recalculados
      nomePlano: planoNome,
      tipoDePlano: planoCodigo,
      tipo: planoCodigo,
      planoFranquia: franquia,
      franquia: franquia,
      parcela: parcelasCalculadas,
      ...(premioFinal !== null ? { valor: premioFinal, premioFinal } : {}),
      ...(valorParcelaCalculada !== null ? { valorParcela: valorParcelaCalculada } : {}),
      ...(importanciaSegurada !== null ? { valorCobertura: `R$ ${importanciaSegurada.toLocaleString('pt-BR')}` } : {}),
      ...(isFinancialMutable && (payload.descontoManualPercent !== undefined || sanitizedInputClientData.descontoManualPercent !== undefined || payload.descontoPercentual !== undefined || sanitizedInputClientData.descontoPercentual !== undefined) ? {
        descontoManualPercent: Math.min(40, Math.max(0, Number(payload.descontoManualPercent ?? sanitizedInputClientData.descontoManualPercent ?? payload.descontoPercentual ?? sanitizedInputClientData.descontoPercentual) || 0)),
        descontoPercentual: Math.min(40, Math.max(0, Number(payload.descontoPercentual ?? sanitizedInputClientData.descontoPercentual ?? payload.descontoManualPercent ?? sanitizedInputClientData.descontoManualPercent) || 0)),
      } : {}),
      ...(payload.valorOriginal !== undefined || sanitizedInputClientData.valorOriginal !== undefined ? {
        valorOriginal: Number(payload.valorOriginal ?? sanitizedInputClientData.valorOriginal) || 0,
      } : {}),
      // Preserva tokens invioláveis gerados anteriormente no servidor
      ...(currentClientData.contratoToken ? { contratoToken: currentClientData.contratoToken } : {}),
      ...(currentClientData.signUrl ? { signUrl: currentClientData.signUrl } : {}),
      ...(currentClientData.docToken ? { docToken: currentClientData.docToken } : {}),
      ...(currentClientData.checkoutId ? { checkoutId: currentClientData.checkoutId } : {}),

      // Vigência da Proposta
      ...(dataInicioVigencia !== undefined ? {
        dataInicioVigencia,
        fimVigencia: calculatePolicyExpiryDate(dataInicioVigencia),
        dataVigencia: dataInicioVigencia,
      } : {}),

      // 1. Escritório
      ...(associadoEscritorio !== undefined ? { associadoEscritorio } : {}),
      ...(nomeEscritorio !== undefined ? { nomeEscritorio } : {}),
      ...(escritorioAssociado !== undefined ? { escritorioAssociado } : {}),
      ...(escritorio !== undefined ? { escritorio } : {}),
      ...(titularidade !== undefined ? { titularidade } : {}),
      ...(titularidadeTipo !== undefined ? { titularidadeTipo } : {}),
      ...(titularidadeOutro !== undefined ? { titularidadeOutro } : {}),
      ...(faturamentoAntes !== undefined ? { faturamentoAntes } : {}),
      ...(faturamentoDepois !== undefined ? { faturamentoDepois } : {}),

      // 2. Áreas de Atuação
      ...(especialidades !== undefined ? { especialidades } : {}),
      ...(atuacao !== undefined ? { atuacao } : {}),

      // 3. Questionário de Risco (Underwriting)
      ...(propostaRecusada !== undefined ? { propostaRecusada } : {}),
      ...(propostaDetalhe !== undefined ? { propostaDetalhe } : {}),
      ...(reclamacaoProfissional !== undefined ? { reclamacaoProfissional } : {}),
      ...(reclamacaoDetalhe !== undefined ? { reclamacaoDetalhe } : {}),
      ...(investigacaoAutoridade !== undefined ? { investigacaoAutoridade } : {}),
      ...(investigacaoDetalhe !== undefined ? { investigacaoDetalhe } : {}),
      ...(fatoTerceiros !== undefined ? { fatoTerceiros } : {}),
      ...(fatoDetalhe !== undefined ? { fatoDetalhe } : {}),
      ...(pagouReclamacao !== undefined ? { pagouReclamacao } : {}),
      ...(pagouDetalhe !== undefined ? { pagouDetalhe } : {}),

      // 3B. Questionário de Risco Médico & Campos de Saúde
      ...(grupoTarifario !== undefined ? { grupoTarifario } : {}),
      ...(grupoTarifarioLabel !== undefined ? { grupoTarifarioLabel } : {}),
      ...(associadoClinica !== undefined ? { associadoClinica } : {}),
      ...(nomeClinica !== undefined ? { nomeClinica } : {}),
      ...(nomeHospital !== undefined ? { nomeHospital } : {}),
      ...(modalidadeContratacao !== undefined ? { modalidadeContratacao } : {}),
      ...(registroProfissionalNumero !== undefined ? { registroProfissionalNumero } : {}),
      ...(registroProfissionalUf !== undefined ? { registroProfissionalUf } : {}),
      ...(processoConselho !== undefined ? { processoConselho } : {}),
      ...(processoConselhoDetalhe !== undefined ? { processoConselho_detalhe: processoConselhoDetalhe, processoConselhoDetalhe } : {}),
      ...(reclamacaoErroMedico !== undefined ? { reclamacaoErroMedico } : {}),
      ...(reclamacaoErroMedicoDetalhe !== undefined ? { reclamacaoErroMedico_detalhe: reclamacaoErroMedicoDetalhe, reclamacaoErroMedicoDetalhe } : {}),
      ...(complicacoesCirurgicas !== undefined ? { complicacoesCirurgicas } : {}),
      ...(complicacoesCirurgicasDetalhe !== undefined ? { complicacoesCirurgicas_detalhe: complicacoesCirurgicasDetalhe, complicacoesCirurgicasDetalhe } : {}),
      ...(fatoPotencial !== undefined ? { fatoPotencial } : {}),
      ...(fatoPotencialDetalhe !== undefined ? { fatoPotencial_detalhe: fatoPotencialDetalhe, fatoPotencialDetalhe } : {}),
      ...(pagamentoIndenizacao !== undefined ? { pagamentoIndenizacao } : {}),
      ...(pagamentoIndenizacaoDetalhe !== undefined ? { pagamentoIndenizacao_detalhe: pagamentoIndenizacaoDetalhe, pagamentoIndenizacaoDetalhe } : {}),
      ...(mergedQuestionarioRisco !== undefined ? { questionarioRisco: mergedQuestionarioRisco } : {}),

      // 4. Seguro Anterior (Renovação)
      ...(isRenovacao !== undefined ? { isRenovacao } : {}),
      ...(renovacao !== undefined ? { renovacao } : {}),
      ...(seguradora !== undefined ? { seguradora } : {}),
      ...(limite !== undefined ? { limite } : {}),
      ...(franquiaAnterior !== undefined ? { franquiaAnterior } : {}),
      ...(dataRetroativa !== undefined ? { dataRetroativa } : {}),

      // 5. Pessoas Politicamente Expostas (PPE)
      ...(ppeCargos !== undefined ? { ppeCargos } : {}),
      ...(ppeRepresenta !== undefined ? { ppeRepresenta } : {}),
      ...(ppeCargoSelect !== undefined ? { ppeCargoSelect } : {}),

      // 6. Registros de Classe Adicionais
      ...(oab !== undefined ? { oab } : {}),
      ...(oabUf !== undefined ? { oabUf, ufOab: oabUf } : {}),
      ...(crm !== undefined ? { crm } : {}),
      ...(crmUf !== undefined ? { crmUf, ufCrm: crmUf } : {}),
      ...(rqe !== undefined ? { rqe } : {}),
      ...(cro !== undefined ? { cro } : {}),
      ...(croUf !== undefined ? { croUf, ufCro: croUf } : {}),
      ...(creaCau !== undefined ? { creaCau } : {}),
      ...(creaCauUf !== undefined ? { creaCauUf, ufCreaCau: creaCauUf } : {}),
      ...(crc !== undefined ? { crc } : {}),
      ...(crcUf !== undefined ? { crcUf, ufCrc: crcUf } : {}),
    };

    // Sem mudança de preço (e sem auto-cura de valor inflado): os campos de preço ficam exatamente como estavam
    // gravados — nada do que o cliente reenviou (valor, parcela, desconto...) os sobrescreve.
    if (!precoAlterado && premioFinal === premioOriginal) {
      for (const key of CAMPOS_PRECO_CLIENT_DATA) {
        if (key in currentClientData) mergedClientData[key] = currentClientData[key];
        else delete mergedClientData[key];
      }
    }

    // Preço recalculado: grava o cupom que entrou no cálculo e reescreve o snapshot inteiro (por último, nada do
    // cliente sobrepõe). Pela tabela, o desconto exibido passa a ser o que o servidor aplicou. Sem recálculo
    // (prêmio manual do operador ou cotação já assinada), o snapshot gravado antes continua valendo.
    if (precoRecalculado) {
      Object.assign(mergedClientData, {
        cupomCodigo: cupomCodigo ? String(cupomCodigo) : null,
        ...snapshotFields(precoRecalculado, origemVenda),
        ...(precoRecalculado.fonte === 'tabela' ? { descontoPercentual: precoRecalculado.descontoPercentual } : {}),
      });
    }

    // Eco do cupom: o desconto do vendedor gravado continua o de antes (nunca o percentual do cupom).
    if (ecoDoCupom && 'descontoManualPercent' in mergedClientData) {
      mergedClientData.descontoManualPercent = descontoManualGravado;
    }

    // Blindagem de integridade: se não for seguro de saúde, expurga campos residuais de saúde
    if (!isSaude) {
      delete mergedClientData.grupoTarifario;
      delete mergedClientData.grupoTarifarioLabel;
      delete mergedClientData.grupo;
      delete mergedClientData.crm;
      delete mergedClientData.crmUf;
      delete mergedClientData.cro;
      delete mergedClientData.croUf;
      delete mergedClientData.associadoClinica;
      delete mergedClientData.nomeClinica;
      delete mergedClientData.nomeHospital;
      delete mergedClientData.modalidadeContratacao;
      if (!mergedClientData.oab && registroProfissionalNumero) {
        mergedClientData.oab = registroProfissionalNumero;
        mergedClientData.oabUf = registroProfissionalUf || 'SP';
        mergedClientData.ufOab = registroProfissionalUf || 'SP';
      }
    }

    // Se a cotação já possuir contrato gerado na ZapSign (status contrato_gerado ou token ativo),
    // qualquer alteração realizada no cliente ou na proposta marca a minuta como desatualizada,
    // habilitando o botão "Regerar Minuta" para o operador cancelar a anterior e emitir a nova.
    const hasContractGenerated = cotacao.status === 'contrato_gerado' || Boolean(currentClientData.contratoToken);
    if (hasContractGenerated) {
      mergedClientData.minutaDesatualizada = true;
      mergedClientData.minutaAlteradaEm = new Date().toISOString();
      mergedClientData.minutaDesatualizadaMotivo = 'Informações da proposta, escritório ou declarações de risco foram alteradas';
    }

    // Correção financeira: cancela a cobrança pendente ANTES de gravar os novos valores
    // (falha fechada — se o Asaas recusar, nada é alterado).
    let registroCorrecaoFinanceira: RegistroCorrecaoContrato | null = null;
    let pedidosCancelados: string[] = [];
    if (correcaoFinanceira) {
      const cancelamento = await cancelarCobrancasPendentes(cotacao.id);
      if (!cancelamento.ok) {
        return Response.json({ error: cancelamento.error }, { status: 502 });
      }
      pedidosCancelados = cancelamento.pedidosCancelados;
      for (const key of ['checkoutId', 'linkBoleto', 'dataVencimento', 'faturaId', 'externalInstallmentId']) {
        delete mergedClientData[key];
      }
      registroCorrecaoFinanceira = {
        tipo: 'financeira',
        motivo: correcaoFinanceira.motivo,
        em: new Date().toISOString(),
        porUserId: user.userId,
        porNome: user.name,
        documentoAnterior: currentClientData.contratoToken ? String(currentClientData.contratoToken) : null,
        statusAnterior: cotacao.status,
      };
      anexarHistoricoCorrecao(mergedClientData as Record<string, any>, registroCorrecaoFinanceira);
      mergedClientData.minutaDesatualizada = true;
      mergedClientData.minutaAlteradaEm = new Date().toISOString();
      mergedClientData.minutaDesatualizadaMotivo = `Correção financeira: ${correcaoFinanceira.motivo}`;
    }

    // Sincroniza o cliente em insurance_clients
    const insuranceClient = await upsertInsuranceClient({
      documentNumber: clientCpfCnpj,
      fullName: clientName,
      email: clientEmail,
      phone: clientPhone,
      birthDate,
      metadata: {
        address: updatedAddress,
        partnerId: cotacao.partner_id,
        // Mantém a ficha do cliente alinhada à data editada na proposta (ficha lê metadata primeiro).
        ...(parseDateInput(mergedClientData.dataAtividade) ? { dataAtividade: parseDateInput(mergedClientData.dataAtividade) } : {}),
        // Perfil profissional fica no cadastro: a próxima cotação já abre preenchida.
        perfil: buildClientePerfil(mergedClientData as Record<string, unknown>),
      },
    });

    const isRenewalDb = isRenovacao !== undefined
      ? (isRenovacao === 'Sim' || renovacao === true)
      : (Boolean(cotacao.is_renewal) || currentClientData.isRenovacao === 'Sim' || currentClientData.renovacao === true);

    // Atualiza a cotação
    await sql`
      UPDATE cotacoes
      SET
        client_id = ${insuranceClient.id},
        client_name = ${clientName},
        client_cpf_cnpj = ${clientCpfCnpj},
        client_email = ${clientEmail},
        client_phone = ${clientPhone},
        client_data = ${JSON.stringify(mergedClientData)}::text::jsonb,
        importancia_segurada = ${importanciaSegurada},
        premio_final = ${premioFinal},
        is_renewal = ${isRenewalDb},
        notes = ${notes},
        status = CASE WHEN ${Boolean(correcaoFinanceira)} THEN 'contrato_gerado' ELSE status END,
        updated_at = NOW()
      WHERE id = ${id}
    `;

    if (registroCorrecaoFinanceira) {
      await auditarCorrecaoContrato({
        user,
        cotacaoId: id,
        clientName,
        action: 'correcao_financeira_pos_assinatura',
        registro: registroCorrecaoFinanceira,
        extra: {
          premioAnterior: cotacao.premio_final !== null ? Number(cotacao.premio_final) : null,
          premioNovo: premioFinal,
          pedidosCancelados,
        },
        req,
      });
    }

    // Se a cotação possuir apólice/venda gerada, sincroniza compulsoriamente issue_date e expiry_date
    if (dataInicioVigencia) {
      const newExpiry = calculatePolicyExpiryDate(dataInicioVigencia);
      await sql`
        UPDATE sales
        SET
          issue_date = ${dataInicioVigencia}::date,
          expiry_date = ${newExpiry}::date,
          updated_at = NOW()
        WHERE cotacao_id = ${id}
      `;
    }

    // Se existir ordem de pagamento pendente/não paga para esta cotação em edição, sincroniza o valor total
    if (isFinancialMutable && (precoAlterado || premioFinal !== premioOriginal) && premioFinal !== null) {
      await sql`
        UPDATE payment_orders
        SET
          amount_total = ${premioFinal},
          installment_count = ${parcelasCalculadas},
          updated_at = NOW()
        WHERE cotacao_id = ${id}
          AND status NOT IN ('paid', 'received', 'confirmed', 'RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH')
      `;
    }

    // Retorna a cotação atualizada completa com joins
    const [updatedQuote] = await sql`
      SELECT
        c.*,
        p.name AS product_name,
        p.flow_key AS product_flow_key,
        part.nome_fantasia AS partner_name,
        part.razao_social AS partner_razao_social
      FROM cotacoes c
      LEFT JOIN products p ON p.id = c.product_id
      LEFT JOIN partners part ON part.id = c.partner_id
      WHERE c.id = ${id}
      LIMIT 1
    `;

    return Response.json({ ok: true, cotacao: updatedQuote });
  } catch (err) {
    const errorDetails = err instanceof Error ? err.message : String(err);
    logger.error({ err, id, details: errorDetails }, 'api.cotacoes.patch.failed');
    return Response.json({
      error: 'Erro interno ao atualizar cotação',
    }, { status: 500 });
  }
}
