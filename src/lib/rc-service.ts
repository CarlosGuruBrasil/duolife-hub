import { loadSaleGrid } from '@/lib/price-sale-grid';
import { PrecoRegraError, resolverDesconto } from '@/lib/price-discount-rules';
import { tabelaPrecosLigada } from '@/lib/pricing';
import { logger } from '@/lib/logger';
import { sql } from '@/lib/pg';
import { parseJsonbField } from '@/lib/json-safe';
import { calcularPrecoServidor, precoEmissaoParams } from '@/lib/pricing';
import { ESTADOS_TERMINAIS } from '@/lib/cotacao-status';
import { getZapSignConfig } from '@/lib/system-settings';
import {
  detailDocument,
  extractZapSignSignedFile,
  normalizeZapSignStatus,
  ZapSignApiError,
} from '@/lib/zapsign-client';
import {
  AsaasApiError,
  createCustomer,
  createPayment,
  listInstallmentPayments,
  type AsaasPayment,
} from '@/lib/asaas-client';
import { emitWhatsappEventById } from '@/lib/whatsapp-events';
import { NET4LIFE_CORRETORA_ID, NET4LIFE_PARTNER_IDS, notifyWorkSystemEvent } from '@/lib/worksystem-sync';
import { buildSplitForCharge } from '@/lib/split/builder';
import { assertVendaApta } from '@/lib/split/gate';
import { createPaymentWithSplit, isSilentSplitReason } from '@/lib/split/create-with-split';

export type RcServiceError = {
  ok: false;
  error: string;
  status: number;
};

const PARCELA_DA_TABELA = /^parcela(\dX)?$/i;

const emReais = (v: number) => `R$ ${v.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;

// Com a tabela de preços ligada, os valores dos planos vêm da grade publicada (sem desconto) e só saem os
// planos que a venda sabe precificar. Sem tabela ou com erro, a venda cai no cálculo antigo: os itens também.
async function aplicarTabelaPublicada(planos: any[]): Promise<any[]> {
  if (!(await tabelaPrecosLigada())) return planos;
  let venda: Awaited<ReturnType<typeof loadSaleGrid>>;
  try {
    venda = await loadSaleGrid('prod-rc-001');
  } catch (err) {
    logger.error({ err }, 'pricing.table.unavailable');
    return planos;
  }
  if (!venda) return planos;
  const porPlano = new Map(Object.entries(venda.grade).map(([k, v]) => [k.trim().toLowerCase(), v['0']]));
  return planos.flatMap((plano) => {
    const parcelas = porPlano.get(String(plano.tipoDePlano ?? '').trim().toLowerCase());
    if (!parcelas) return [];
    const item = Object.fromEntries(Object.entries(plano).filter(([k]) => !PARCELA_DA_TABELA.test(k)));
    for (const [n, v] of Object.entries(parcelas)) {
      item[n === '1' ? 'parcela' : `parcela${n}X`] = emReais(v.parcela);
    }
    return [item];
  });
}

export async function listRcPlansAndPpe() {
  const [planRows, cargoRows] = await Promise.all([
    sql`
      SELECT payload
      FROM wix_items
      WHERE wix_collection_id IN (
        SELECT id FROM wix_collections WHERE collection_id = 'Planos'
      )
      AND is_active = true
    `,
    sql`
      SELECT payload
      FROM wix_items
      WHERE wix_collection_id IN (
        SELECT id FROM wix_collections WHERE collection_id = 'PPECARGOS'
      )
      AND is_active = true
    `,
  ]);

  const planos = planRows
    .map((row) => {
      try {
        const parsed = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
        return parsed?.item?.data || null;
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => (Number(a.ordem) || 0) - (Number(b.ordem) || 0));

  const cargosPpe = cargoRows
    .map((row) => {
      try {
        const parsed = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
        return parsed?.item?.data || null;
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .map((c) => ({ id: String(c.id_), text: String(c.text || '') }))
    .filter((c) => c.id !== undefined && c.id !== 'undefined' && c.id !== '0')
    .sort((a, b) => Number(a.id) - Number(b.id));

  return { planos: await aplicarTabelaPublicada(planos), cargosPpe };
}

export async function validateRcCoupon(code: string) {
  if (!code || typeof code !== 'string' || !code.trim()) {
    return { ok: false as const, error: 'Código do cupom é obrigatório', status: 400 };
  }

  const items = await sql`
    SELECT payload
    FROM wix_items
    WHERE wix_collection_id IN (
      SELECT id FROM wix_collections WHERE collection_id = 'CUPOMPROMOCIONAL'
    )
    AND is_active = true
  `;

  const cupons = items
    .map((row) => {
      try {
        const parsed = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
        return parsed?.item?.data || null;
      } catch {
        return null;
      }
    })
    .filter(Boolean);

  const searchCode = code.trim().toLowerCase();
  const cupom = cupons.find((c) => c.codigo?.toLowerCase() === searchCode);

  if (!cupom) {
    return { ok: false as const, error: 'Cupom inválido', status: 404 };
  }
  if (cupom.cupomAtivo === false) {
    return { ok: false as const, error: 'Cupom inativo', status: 400 };
  }

  if (cupom.validade) {
    const validDateStr = cupom.validade.$date || cupom.validade;
    if (validDateStr) {
      const validDate = new Date(validDateStr);
      if (!isNaN(validDate.getTime()) && validDate < new Date()) {
        return { ok: false as const, error: 'Cupom expirado', status: 400 };
      }
    }
  }

  const limite = Number(cupom.quantidade) || 0;
  if (limite > 0) {
    const [uso] = await sql`
      SELECT usos FROM cupom_usos WHERE cupom_codigo = ${cupom.codigo}
    `;
    const usados = Number(uso?.usos) || 0;
    if (usados >= limite) {
      return { ok: false as const, error: 'Cupom esgotado', status: 400 };
    }
  }

  // Mesma regra da venda: com a tabela ligada, cupom só vale nas faixas dela.
  const desconto = Number(cupom.desconto) || 0;
  if (desconto > 0 && (await tabelaPrecosLigada())) {
    try {
      resolverDesconto({ vendedor: 0, cupom: desconto, temCupom: true });
    } catch (err) {
      if (err instanceof PrecoRegraError) return { ok: false as const, error: err.message, status: 400 };
      throw err;
    }
  }

  return {
    ok: true as const,
    desconto: Number(cupom.desconto) || 0,
    codigo: String(cupom.codigo),
    nome: String(cupom.nome || cupom.codigo),
  };
}

export async function generateRcContract(cotacao: Record<string, any>) {
  if (ESTADOS_TERMINAIS.includes(cotacao.status as any)) {
    return {
      ok: false as const,
      error: `Esta cotação está ${cotacao.status} e não permite gerar contrato`,
      status: 409,
    };
  }

  // Conflito cadastral aberto bloqueia o contrato (JSON malformado ou ausente = sem conflito).
  const conflito = parseJsonbField<Record<string, any>>(cotacao.cadastral_conflict);
  if (conflito.hasConflict === true && conflito.resolved !== true) {
    return { ok: false as const, error: 'CONFLITO_CADASTRAL_ABERTO', status: 409 };
  }

  const clientData = parseJsonbField<Record<string, any>>(cotacao.client_data);
  const existingToken = clientData.contratoToken || '';
  const existingSignUrl = clientData.signUrl || '';

  let signUrlExpirado = false;
  if (cotacao.status === 'contrato_gerado' && existingToken) {
    const [sigDoc] = await sql<{ status: string; deadline_at: string | null }[]>`
      SELECT status, deadline_at
      FROM signature_documents
      WHERE cotacao_id = ${cotacao.id}
        AND status NOT IN ('cancelled', 'refused', 'expired')
      ORDER BY created_at DESC
      LIMIT 1
    `;
    const isExpired =
      sigDoc?.status === 'expired' ||
      (sigDoc?.deadline_at && new Date(sigDoc.deadline_at).getTime() < Date.now());

    if (!isExpired && existingSignUrl) {
      return {
        ok: true as const,
        docToken: String(existingToken),
        signUrl: String(existingSignUrl),
        status: 'contrato_gerado',
      };
    }
    signUrlExpirado = true;
  }

  if (cotacao.status === 'assinado' && existingToken) {
    return {
      ok: true as const,
      docToken: String(existingToken),
      signUrl: String(existingSignUrl),
      status: 'assinado',
    };
  }

  const tipoDePlano = clientData.tipoDePlano || clientData.tipo;
  const qtdParcelasSolicitada = Number(clientData.parcela) || 1;
  const cupomCodigo = clientData.cupomCodigo || null;

  let valorTotal = Number(cotacao.premio_calculado) || 0;
  let valorParcelaContrato = Number(clientData.valorParcela) || valorTotal;
  let qtdParcelasContrato = qtdParcelasSolicitada;

  const descontoManualPercent =
    Math.min(40, Math.max(0, Number(clientData.descontoManualPercent ?? clientData.descontoPercentual) || 0));

  if (tipoDePlano) {
    const preco = await calcularPrecoServidor({
      tipoDePlano,
      qtdParcelasSolicitada,
      cupomCodigo,
      descontoManualPercent,
      ...precoEmissaoParams(clientData),
    });
    if (preco) {
      valorTotal = preco.valorTotal;
      valorParcelaContrato = preco.valorParcela;
      qtdParcelasContrato = preco.qtdParcelas;
      clientData.valor = preco.valorTotal;
      clientData.valorParcela = preco.valorParcela;
      clientData.parcela = preco.qtdParcelas;
    }
  }

  const valorTotalComJuros =
    qtdParcelasContrato > 1
      ? Number((valorParcelaContrato * qtdParcelasContrato).toFixed(2))
      : valorTotal;

  const isRenovacao = clientData.isRenovacao === 'Sim' || clientData.renovacao === true;
  const zapSignConfig = await getZapSignConfig();

  let templateId = zapSignConfig.templateOficial;
  if (tipoDePlano === '100k') {
    templateId = zapSignConfig.template100k;
  } else if (isRenovacao) {
    templateId = zapSignConfig.templateRenovacao;
  }

  if (cupomCodigo) {
    try {
      const [insertedEvento] = await sql`
        INSERT INTO cupom_uso_eventos (cotacao_id, cupom_codigo)
        VALUES (${cotacao.id}, ${cupomCodigo})
        ON CONFLICT (cotacao_id) DO NOTHING
        RETURNING cotacao_id
      `;

      if (insertedEvento) {
        const items = await sql`
          SELECT payload FROM wix_items
          WHERE wix_collection_id IN (
            SELECT id FROM wix_collections WHERE collection_id = 'CUPOMPROMOCIONAL'
          ) AND is_active = true
        `;
        const cupons = items
          .map((row) => {
            try {
              const p = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
              return p?.item?.data || null;
            } catch {
              return null;
            }
          })
          .filter(Boolean);
        const cupom = cupons.find((c) => c.codigo?.toLowerCase() === String(cupomCodigo).toLowerCase());
        const limite = Number(cupom?.quantidade) || null;

        const [resultado] = await sql`
          INSERT INTO cupom_usos (cupom_codigo, usos, limite)
          VALUES (${cupomCodigo}, 1, ${limite})
          ON CONFLICT (cupom_codigo) DO UPDATE
          SET usos = cupom_usos.usos + 1, limite = COALESCE(EXCLUDED.limite, cupom_usos.limite), updated_at = NOW()
          WHERE cupom_usos.usos < COALESCE(cupom_usos.limite, 2147483647)
          RETURNING usos
        `;

        if (!resultado) {
          logger.warn({ cupomCodigo, cotacaoId: cotacao.id }, 'api.internal.rc.generate-contract.cupom_limite_excedido');
        }
      }
    } catch (err) {
      logger.error({ err, cupomCodigo, cotacaoId: cotacao.id }, 'api.internal.rc.generate-contract.cupom_consumo_failed');
    }
  }

  let ppeDescricao = '';
  const arrayCargoSelect = clientData.ppeCargoSelect
    ? String(clientData.ppeCargoSelect).split(',').map((x) => x.trim()).filter(Boolean)
    : [];

  if (arrayCargoSelect.length > 0) {
    try {
      const rows = await sql`
        SELECT payload FROM wix_items
        WHERE wix_collection_id IN (
          SELECT id FROM wix_collections WHERE collection_id = 'PPECARGOS'
        )
        AND is_active = true
      `;
      const cargos = rows
        .map((r) => {
          try {
            const parsed = typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload;
            return parsed?.item?.data || null;
          } catch {
            return null;
          }
        })
        .filter((c) => c && arrayCargoSelect.includes(String(c.id_)));

      ppeDescricao = cargos.map((c) => c.text).join('\n');
    } catch (err) {
      logger.error({ err }, 'api.internal.rc.generate-contract.fetch_ppe_failed');
    }
  }

  const areaAtuacao = clientData.atuacao ? String(clientData.atuacao).split(':') : [];
  const checkArea = (name: string) => (areaAtuacao.includes(name) ? 'X' : ' ');

  const formatMoeda = (val: unknown) => {
    const num = Number(val) || 0;
    return num.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  };

  const formatData = (val: unknown) => {
    if (!val) return '';
    const d = new Date(String(val));
    if (isNaN(d.getTime())) return String(val);
    const dia = String(d.getDate()).padStart(2, '0');
    const mes = String(d.getMonth() + 1).padStart(2, '0');
    const ano = d.getFullYear();
    return `${dia}/${mes}/${ano}`;
  };

  const hoje = new Date();
  const dia = String(hoje.getDate());
  const mes = hoje.toLocaleString('pt-BR', { month: 'long' });
  const ano = String(hoje.getFullYear());

  const variaveis: Record<string, string> = {
    nome: cotacao.client_name,
    email: cotacao.client_email || '',
    celular: cotacao.client_phone || '',
    cpf: cotacao.client_cpf_cnpj,
    oab: clientData.oab || '',
    dataNascto: formatData(clientData.dataNascto),

    logradouro: clientData.logradouro || '',
    numero: String(clientData.numero || ''),
    complemento: clientData.complemento || '',
    cep: clientData.cep || '',
    bairro: clientData.bairro || '',
    cidade: clientData.cidade || '',
    uf: clientData.uf || '',
    lgpd: 'X',

    inicioProfissional: formatData(clientData.dataAtividade),
    escritorio: clientData.escritorioAssociado || '',
    titularidade: clientData.titularidade || '',
    faturamentoAntes: clientData.faturamentoAntes || '',
    faturamentoDepois: clientData.faturamentoDepois || '',

    civil: checkArea('civil'),
    propriedadeIndustrial: checkArea('propriedadeIndustrial'),
    bancarioFinanceiro: checkArea('bancarioFinanceiro'),
    criminal: checkArea('criminal'),
    tributaria: checkArea('tributaria'),
    previdenciario: checkArea('previdenciario'),
    direitoInternacional: checkArea('direitoInternacional'),
    fusoesAquisicoes: checkArea('fusoesAquisicoes'),
    direitoEmpresarial: checkArea('direitoEmpresarial'),
    trabalhista: checkArea('trabalhista'),
    societario: checkArea('societario'),
    outros: checkArea('outros'),

    ppeCargos: clientData.ppeCargos === 'Sim' || clientData.ppeCargos === true ? 'Sim' : 'Não',
    ppeRepresenta: clientData.ppeRepresenta === 'Sim' || clientData.ppeRepresenta === true ? 'Sim' : 'Não',
    ppeCargoSelect: ppeDescricao || ' ',

    seguradora: clientData.seguradora || ' ',
    franquia: clientData.franquiaAnterior || ' ',
    vigencia: clientData.vigencia ? formatData(clientData.vigencia) : ' ',
    premio: clientData.premio || ' ',
    limite: clientData.limite || ' ',
    dataRetroativa: clientData.dataRetroativa ? formatData(clientData.dataRetroativa) : 'Início de Vigência',

    tipo: clientData.valorCobertura || 'Plano Padrão',
    valor: formatMoeda(valorTotal),
    valorTotalParcelado: formatMoeda(valorTotalComJuros),
    planoParcela: clientData.parcela && Number(clientData.parcela) > 1 ? `${clientData.parcela} parcelas` : '1x',
    planoValorParcela: formatMoeda(clientData.valorParcela || valorTotal),
    planoFranquia: clientData.planoFranquia || ' ',

    dia,
    mes,
    ano,
  };

  const dataArray = Object.entries(variaveis).map(([de, para]) => ({
    de,
    para: para === undefined || para === null || para === '' ? ' ' : String(para),
  }));

  const payload = {
    template_id: templateId,
    signer_name: cotacao.client_name,
    signer_email: cotacao.client_email || 'suporte@duolife.net.br',
    send_automatic_email: false,
    send_automatic_whatsapp: false,
    sandbox: zapSignConfig.isSandbox,
    lang: 'pt-br',
    data: dataArray,
    external_id: cotacao.id,
  };

  const response = await fetch(`${zapSignConfig.baseUrl}/models/create-doc/`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${zapSignConfig.apiToken}`,
    },
    body: JSON.stringify(payload),
  });

  const responseText = await response.text();
  if (!response.ok) {
    logger.error({ status: response.status, body: responseText }, 'api.internal.rc.generate-contract.zapsign_failed');
    return { ok: false as const, error: `Falha na API da ZapSign: ${responseText}`, status: 400 };
  }

  const resJson = JSON.parse(responseText);
  const docToken = resJson.token;
  if (!docToken) {
    logger.error({ cotacaoId: cotacao.id, body: responseText }, 'api.internal.rc.generate-contract.zapsign_sem_token');
    return { ok: false as const, error: 'Resposta inesperada da ZapSign ao criar documento', status: 502 };
  }

  const signUrl = resJson.signers?.[0]?.sign_url || '';

  clientData.contratoToken = docToken;
  clientData.signUrl = signUrl;
  clientData.contratoGeradoEm = new Date().toISOString();

  await sql`
    UPDATE cotacoes
    SET
      status = 'contrato_gerado',
      client_data = ${JSON.stringify(clientData)}::text::jsonb,
      updated_at = NOW()
    WHERE id = ${cotacao.id}
  `;

  void emitWhatsappEventById('contract_generated', String(cotacao.id));

  if (signUrlExpirado) {
    await sql`
      UPDATE signature_documents
      SET status = 'expired', updated_at = NOW()
      WHERE cotacao_id = ${cotacao.id} AND status NOT IN ('cancelled', 'refused', 'expired')
    `;
  }

  await sql`
    INSERT INTO signature_documents (
      cotacao_id,
      client_id,
      provider,
      template_id,
      external_document_id,
      sign_url,
      status,
      raw_payload,
      updated_at
    )
    VALUES (
      ${cotacao.id},
      ${cotacao.client_id || null},
      'zapsign',
      ${templateId},
      ${docToken},
      ${signUrl || null},
      ${String(resJson.status || 'pending').toLowerCase()},
      ${JSON.stringify(resJson)}::jsonb,
      NOW()
    )
    ON CONFLICT (provider, external_document_id)
    DO UPDATE SET
      sign_url = COALESCE(EXCLUDED.sign_url, signature_documents.sign_url),
      status = EXCLUDED.status,
      raw_payload = EXCLUDED.raw_payload,
      updated_at = NOW()
  `;

  return {
    ok: true as const,
    docToken: String(docToken),
    signUrl: String(signUrl),
    status: 'contrato_gerado',
  };
}

export async function verifyRcSignature(cotacao: Record<string, any>) {
  const clientData = parseJsonbField<Record<string, any>>(cotacao.client_data);
  const existingPdf = clientData.contratoPdf || '';

  if (['assinado', 'pagamento_gerado', 'aprovada'].includes(cotacao.status) && existingPdf) {
    return {
      ok: true as const,
      status: String(cotacao.status),
      assinado: true,
      contratoPdf: String(existingPdf),
    };
  }

  const [signatureDocument] = await sql<{ external_document_id: string | null; signed_file_url: string | null }[]>`
    SELECT external_document_id, signed_file_url
    FROM signature_documents
    WHERE cotacao_id = ${cotacao.id}
      AND provider = 'zapsign'
    ORDER BY created_at DESC
    LIMIT 1
  `;

  const docToken = clientData.contratoToken || signatureDocument?.external_document_id;
  const savedPdf = existingPdf || signatureDocument?.signed_file_url || '';

  if (['assinado', 'pagamento_gerado', 'aprovada'].includes(cotacao.status) && !docToken) {
    return {
      ok: true as const,
      status: String(cotacao.status),
      assinado: true,
      contratoPdf: String(savedPdf),
    };
  }

  if (!docToken) {
    return {
      ok: true as const,
      status: String(cotacao.status),
      assinado: false,
      error: 'Nenhum contrato gerado para esta cotação',
    };
  }

  try {
    const zapSignConfig = await getZapSignConfig();
    const resJson = await detailDocument(zapSignConfig, docToken);
    const normalizedStatus = normalizeZapSignStatus(resJson);
    const isSigned = normalizedStatus === 'signed';

    if (isSigned) {
      const pdfLink = extractZapSignSignedFile(resJson);
      if (pdfLink) clientData.contratoPdf = pdfLink;
      clientData.assinadoEm = new Date().toISOString();

      await sql`
        UPDATE cotacoes
        SET
          status = 'assinado',
          client_data = ${JSON.stringify(clientData)}::text::jsonb,
          updated_at = NOW()
        WHERE id = ${cotacao.id}
      `;

      await sql`
        UPDATE signature_documents
        SET
          status = 'signed',
          signed_file_url = COALESCE(${pdfLink}, signed_file_url),
          signed_at = COALESCE(signed_at, NOW()),
          raw_payload = ${JSON.stringify(resJson)}::jsonb,
          updated_at = NOW()
        WHERE cotacao_id = ${cotacao.id}
          AND provider = 'zapsign'
      `;

      return {
        ok: true as const,
        status: 'assinado',
        assinado: true,
        contratoPdf: String(pdfLink || savedPdf),
      };
    }

    await sql`
      UPDATE signature_documents
      SET
        status = ${normalizedStatus},
        raw_payload = ${JSON.stringify(resJson)}::jsonb,
        updated_at = NOW()
      WHERE cotacao_id = ${cotacao.id}
        AND provider = 'zapsign'
    `;

    return {
      ok: true as const,
      status: String(cotacao.status),
      assinado: false,
    };
  } catch (err: unknown) {
    if (err instanceof ZapSignApiError) {
      logger.error({ status: err.status, body: err.body }, 'api.internal.rc.verify-signature.zapsign_failed');
      return { ok: false as const, error: err.message, status: 400 };
    }
    throw err;
  }
}

export async function generateRcPayment(cotacao: Record<string, any>) {
  if (ESTADOS_TERMINAIS.includes(cotacao.status as any)) {
    return {
      ok: false as const,
      error: `Esta cotação está ${cotacao.status} e não permite gerar pagamento`,
      status: 409,
    };
  }

  const clientData = parseJsonbField<Record<string, any>>(cotacao.client_data);

  if (clientData.linkBoleto && cotacao.status === 'pagamento_gerado') {
    return {
      ok: true as const,
      checkoutId: String(clientData.checkoutId || ''),
      linkBoleto: String(clientData.linkBoleto),
      dueDate: String(clientData.dataVencimento || ''),
      status: 'pagamento_gerado',
    };
  }

  // Porta de venda do split: corretora/parceiro sem carteira não vendem produto com split (só com "exigir carteira" ligado).
  const vendaApta = await assertVendaApta({
    productId: cotacao.product_id,
    corretoraId: cotacao.corretora_id ?? null,
    partnerId: cotacao.partner_id ?? null,
  });
  if (!vendaApta.ok) return { ok: false as const, error: vendaApta.error, status: 409 };

  try {
    const cleanCpfCnpj = String(cotacao.client_cpf_cnpj).replace(/\D/g, '');
    const cleanPhone = String(cotacao.client_phone || '').replace(/\D/g, '');
    const cleanCep = String(clientData.cep || '').replace(/\D/g, '');

    const customerData = await createCustomer({
      name: cotacao.client_name,
      cpfCnpj: cleanCpfCnpj,
      email: cotacao.client_email || undefined,
      mobilePhone: cleanPhone || undefined,
      address: clientData.logradouro || undefined,
      addressNumber: clientData.numero || 'S/N',
      complement: clientData.complemento || undefined,
      province: clientData.bairro || undefined,
      postalCode: cleanCep || undefined,
    });

    const clienteId = customerData.id || '';
    if (!clienteId) {
      return { ok: false as const, error: 'Falha ao obter ID do cliente no Asaas', status: 502 };
    }
    const dueDate = new Date();
    dueDate.setDate(dueDate.getDate() + 3);
    const dueDateStr = dueDate.toISOString().split('T')[0];

    const tipoDePlano = clientData.tipoDePlano || clientData.tipo;
    const qtdParcelasSolicitada = Number(clientData.parcela) || 1;
    const cupomCodigo = clientData.cupomCodigo || null;

    let valorTotal = Number(cotacao.premio_calculado) || 0;
    let valorParcela = Number(clientData.valorParcela) || valorTotal;
    let qtdParcelas = qtdParcelasSolicitada;

    const descontoManualPercent =
      Math.min(40, Math.max(0, Number(clientData.descontoManualPercent ?? clientData.descontoPercentual) || 0));

    if (tipoDePlano) {
      const preco = await calcularPrecoServidor({
        tipoDePlano,
        qtdParcelasSolicitada,
        cupomCodigo,
        descontoManualPercent,
        ...precoEmissaoParams(clientData),
      });
      if (preco) {
        valorTotal = preco.valorTotal;
        valorParcela = preco.valorParcela;
        qtdParcelas = preco.qtdParcelas;
        clientData.valor = preco.valorTotal;
        clientData.valorParcela = preco.valorParcela;
        clientData.parcela = preco.qtdParcelas;
      }
    }

    if (valorTotal <= 0) {
      return { ok: false as const, error: 'Valor total da cotação inválido para cobrança', status: 400 };
    }

    const totalCobradoParcelado =
      qtdParcelas > 1 ? Number((valorParcela * qtdParcelas).toFixed(2)) : valorTotal;

    const descricao = `Seguro RC Profissional - ${cotacao.client_name} (${clientData.valorCobertura || 'Plano Padrão'})`;

    const chargePayload: {
      customer: string;
      billingType: 'BOLETO';
      dueDate: string;
      description: string;
      externalReference: string;
      interest: { value: number };
      fine: { value: number };
      installmentCount?: number;
      installmentValue?: number;
      totalValue?: number;
      value?: number;
    } = {
      customer: clienteId,
      billingType: 'BOLETO',
      dueDate: dueDateStr,
      description: descricao,
      externalReference: cotacao.id,
      interest: { value: 3 },
      fine: { value: 2 },
    };

    if (qtdParcelas > 1) {
      chargePayload.installmentCount = qtdParcelas;
      chargePayload.installmentValue = valorParcela;
      chargePayload.totalValue = totalCobradoParcelado;
    } else {
      chargePayload.value = valorTotal;
    }

    // Split: chave geral desligada (ou cotação sem snapshot de tabela) mantém a chamada original, sem mudança.
    const splitDecision = await buildSplitForCharge({
      cotacao: {
        id: cotacao.id,
        product_id: cotacao.product_id,
        corretora_id: cotacao.corretora_id ?? null,
        partner_id: cotacao.partner_id ?? null,
      },
      clientData,
      planCode: tipoDePlano || null,
      installments: qtdParcelas,
      chargeAmount: qtdParcelas > 1 ? valorParcela : valorTotal,
      billingType: 'BOLETO',
    });
    let paymentJson: AsaasPayment;
    if (splitDecision.apply || !isSilentSplitReason(splitDecision.reason)) {
      const created = await createPaymentWithSplit(chargePayload, splitDecision, {
        cotacaoId: cotacao.id,
        billingRole: 'single',
      });
      if (created.kind !== 'created') {
        throw new AsaasApiError(
          created.error,
          created.status,
          JSON.stringify(created.kind === 'rejected' ? created.body ?? {} : {}),
        );
      }
      paymentJson = created.body as AsaasPayment;
    } else {
      paymentJson = await createPayment(chargePayload);
    }
    const checkoutId = paymentJson.id || '';
    const linkBoleto = paymentJson.invoiceUrl || paymentJson.bankSlipUrl || '';
    const externalInstallmentId = paymentJson.installment || null;

    let installmentsPayload: AsaasPayment[] = [paymentJson];
    if (qtdParcelas > 1 && externalInstallmentId) {
      try {
        const list = await listInstallmentPayments(externalInstallmentId);
        if (Array.isArray(list) && list.length > 0) {
          installmentsPayload = list;
        }
      } catch (err) {
        logger.error(
          { err, installmentId: externalInstallmentId, cotacaoId: cotacao.id },
          'api.internal.rc.generate-payment.fetch_installments_failed',
        );
      }
    }

    const [paymentOrder] = await sql`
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
        ${String(paymentJson.status || 'PENDING').toLowerCase()},
        ${valorTotal},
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

    const paymentOrderId = paymentOrder?.id;
    if (paymentOrderId) {
      for (const installment of installmentsPayload) {
        if (!installment.id) continue;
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
            invoice_url,
            bank_slip_url,
            pix_qr_code_url,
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
            ${typeof installment.pixTransaction === 'string'
              ? installment.pixTransaction
              : typeof installment.pixQrCodeUrl === 'string'
                ? installment.pixQrCodeUrl
                : null},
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
    }

    clientData.checkoutId = checkoutId;
    clientData.linkBoleto = linkBoleto;
    clientData.dataVencimento = dueDateStr;

    await sql`
      UPDATE cotacoes
      SET
        status = 'pagamento_gerado',
        client_data = ${JSON.stringify(clientData)}::text::jsonb,
        updated_at = NOW()
      WHERE id = ${cotacao.id}
    `;

    return {
      ok: true as const,
      checkoutId: String(checkoutId),
      linkBoleto: String(linkBoleto),
      dueDate: String(dueDateStr),
      status: 'pagamento_gerado',
    };
  } catch (err: unknown) {
    if (err instanceof AsaasApiError) {
      logger.error({ status: err.status, body: err.body }, 'api.internal.rc.generate-payment.asaas_failed');
      return { ok: false as const, error: err.message, status: 400 };
    }
    throw err;
  }
}

export async function listRcQuotes(filters: {
  cpfCnpj?: string;
  policyId?: string;
  dealId?: string;
  limit?: number;
}) {
  const cleanDoc = filters.cpfCnpj ? filters.cpfCnpj.replace(/\D/g, '') : '';
  const limit = Math.min(100, Math.max(1, filters.limit ?? 30));

  const targetCorretoraId = process.env.WORKSYSTEM_CORRETORA_ID?.trim() || NET4LIFE_CORRETORA_ID;
  const rows = await sql<Record<string, any>[]>`
    SELECT
      c.id,
      c.client_name,
      c.client_cpf_cnpj,
      c.client_email,
      c.client_phone,
      c.status,
      c.premio_calculado,
      c.importancia_segurada,
      c.is_renewal,
      c.renewed_from_cotacao_id,
      c.client_data,
      c.created_at,
      c.updated_at,
      sd.external_document_id AS zapsign_doc_token,
      sd.sign_url AS zapsign_sign_url,
      sd.status AS zapsign_status,
      sd.signed_file_url AS zapsign_pdf_url,
      sd.signed_at AS zapsign_signed_at,
      po.external_payment_id AS asaas_payment_id,
      po.status AS asaas_status,
      po.installment_count AS asaas_installment_count,
      po.due_date AS asaas_due_date,
      po.invoice_url AS asaas_invoice_url,
      po.bank_slip_url AS asaas_bank_slip_url,
      (
        SELECT count(*)::int FROM payment_installments pi
        WHERE pi.cotacao_id = c.id AND pi.status IN ('received', 'confirmed', 'received_in_cash')
      ) AS paid_installments,
      (
        SELECT count(*)::int FROM payment_installments pi
        WHERE pi.cotacao_id = c.id
      ) AS total_installments
    FROM cotacoes c
    LEFT JOIN LATERAL (
      SELECT external_document_id, sign_url, status, signed_file_url, signed_at
      FROM signature_documents
      WHERE cotacao_id = c.id AND provider = 'zapsign'
      ORDER BY created_at DESC
      LIMIT 1
    ) sd ON true
    LEFT JOIN payment_orders po ON po.cotacao_id = c.id
    WHERE c.product_id = 'prod-rc-001'
      AND c.corretora_id = ${targetCorretoraId}
      AND (${cleanDoc} = '' OR regexp_replace(c.client_cpf_cnpj, '\D', '', 'g') = ${cleanDoc})
      AND (${filters.policyId || ''} = '' OR c.client_data->'worksystemRef'->>'policyId' = ${filters.policyId || ''})
      AND (${filters.dealId || ''} = '' OR c.client_data->'worksystemRef'->>'dealId' = ${filters.dealId || ''})
    ORDER BY c.created_at DESC
    LIMIT ${limit}
  `;

  return rows.map((row) => {
    const cd = parseJsonbField<Record<string, any>>(row.client_data);
    return {
      id: String(row.id),
      clientName: String(row.client_name || ''),
      clientCpfCnpj: String(row.client_cpf_cnpj || ''),
      clientEmail: row.client_email ? String(row.client_email) : null,
      clientPhone: row.client_phone ? String(row.client_phone) : null,
      status: String(row.status || ''),
      tipoDePlano: String(cd.tipoDePlano || cd.tipo || ''),
      valorCobertura: String(cd.valorCobertura || ''),
      valorTotal: Number(row.premio_calculado) || 0,
      valorParcela: Number(cd.valorParcela) || Number(row.premio_calculado) || 0,
      qtdParcelas: Number(cd.parcela) || 1,
      descontoPercentual: Number(cd.descontoManualPercent ?? cd.descontoPercentual) || 0,
      cupomCodigo: cd.cupomCodigo ? String(cd.cupomCodigo) : null,
      isRenewal: Boolean(row.is_renewal),
      signUrl: String(row.zapsign_sign_url || cd.signUrl || ''),
      docToken: String(row.zapsign_doc_token || cd.contratoToken || ''),
      contratoPdf: String(row.zapsign_pdf_url || cd.contratoPdf || ''),
      zapsignStatus: row.zapsign_status ? String(row.zapsign_status) : null,
      linkBoleto: String(row.asaas_invoice_url || row.asaas_bank_slip_url || cd.linkBoleto || ''),
      checkoutId: String(row.asaas_payment_id || cd.checkoutId || ''),
      dueDate: String(row.asaas_due_date || cd.dataVencimento || ''),
      asaasStatus: row.asaas_status ? String(row.asaas_status) : null,
      paidInstallments: Number(row.paid_installments) || 0,
      totalInstallments: Number(row.total_installments) || 0,
      worksystemRef: cd.worksystemRef || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  });
}

export async function getNet4LifeRcQuoteById(id: string) {
  const targetCorretoraId = process.env.WORKSYSTEM_CORRETORA_ID?.trim() || NET4LIFE_CORRETORA_ID;
  const [cotacao] = await sql<Record<string, any>[]>`
    SELECT * FROM cotacoes
    WHERE id = ${id}
      AND product_id = 'prod-rc-001'
      AND corretora_id = ${targetCorretoraId}
    LIMIT 1
  `;
  return cotacao ?? null;
}

export async function getRcQuoteDetail(id: string) {
  const cotacao = await getNet4LifeRcQuoteById(id);
  if (!cotacao) return null;

  const cd = parseJsonbField<Record<string, any>>(cotacao.client_data);
  const [signatureDocument] = await sql<Record<string, any>[]>`
    SELECT external_document_id, sign_url, status, signed_file_url, signed_at
    FROM signature_documents
    WHERE cotacao_id = ${id} AND provider = 'zapsign'
    ORDER BY created_at DESC
    LIMIT 1
  `;
  const [paymentOrder] = await sql<Record<string, any>[]>`
    SELECT external_payment_id, external_installment_id, billing_type, status, amount_total, installment_count, due_date, invoice_url, bank_slip_url
    FROM payment_orders
    WHERE cotacao_id = ${id}
    LIMIT 1
  `;
  const installments = await sql<Record<string, any>[]>`
    SELECT installment_number, status, billing_type, amount, due_date, payment_date, invoice_url, bank_slip_url
    FROM payment_installments
    WHERE cotacao_id = ${id}
    ORDER BY installment_number ASC
  `;

  return {
    id: String(cotacao.id),
    clientName: String(cotacao.client_name || ''),
    clientCpfCnpj: String(cotacao.client_cpf_cnpj || ''),
    clientEmail: cotacao.client_email ? String(cotacao.client_email) : null,
    clientPhone: cotacao.client_phone ? String(cotacao.client_phone) : null,
    status: String(cotacao.status || ''),
    tipoDePlano: String(cd.tipoDePlano || cd.tipo || ''),
    valorCobertura: String(cd.valorCobertura || ''),
    valorTotal: Number(cotacao.premio_calculado) || 0,
    valorParcela: Number(cd.valorParcela) || Number(cotacao.premio_calculado) || 0,
    qtdParcelas: Number(cd.parcela) || 1,
    descontoPercentual: Number(cd.descontoManualPercent ?? cd.descontoPercentual) || 0,
    cupomCodigo: cd.cupomCodigo ? String(cd.cupomCodigo) : null,
    isRenewal: Boolean(cotacao.is_renewal),
    signUrl: String(signatureDocument?.sign_url || cd.signUrl || ''),
    docToken: String(signatureDocument?.external_document_id || cd.contratoToken || ''),
    contratoPdf: String(signatureDocument?.signed_file_url || cd.contratoPdf || ''),
    zapsignStatus: signatureDocument?.status ? String(signatureDocument.status) : null,
    linkBoleto: String(paymentOrder?.invoice_url || paymentOrder?.bank_slip_url || cd.linkBoleto || ''),
    checkoutId: String(paymentOrder?.external_payment_id || cd.checkoutId || ''),
    dueDate: String(paymentOrder?.due_date || cd.dataVencimento || ''),
    asaasStatus: paymentOrder?.status ? String(paymentOrder.status) : null,
    installments: installments.map((inst) => ({
      number: Number(inst.installment_number) || 1,
      status: String(inst.status || 'pending'),
      billingType: String(inst.billing_type || 'BOLETO'),
      amount: Number(inst.amount) || 0,
      dueDate: inst.due_date ? String(inst.due_date).slice(0, 10) : '',
      paymentDate: inst.payment_date ? String(inst.payment_date).slice(0, 10) : null,
      invoiceUrl: inst.invoice_url ? String(inst.invoice_url) : null,
      bankSlipUrl: inst.bank_slip_url ? String(inst.bank_slip_url) : null,
    })),
    worksystemRef: cd.worksystemRef || null,
    createdAt: cotacao.created_at,
  };
}
