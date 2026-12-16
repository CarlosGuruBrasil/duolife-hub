import { NextRequest } from 'next/server';
import { verifyAuth, isInternalUser, unauthorized, getPartnerAccessContext } from '@/lib/auth';
import { sql } from '@/lib/pg';
import { parseJsonbField } from '@/lib/json-safe';
import { parseAtuacaoList } from '@/lib/atuacao';
import { buildClientePerfil } from '@/lib/client-perfil';
import { brParaIso, parseCurrencyToNumber, resolvePolicyExpiryDate } from '@/lib/format';
import { buildClienteProfile, normalizeUf, resolveRegistroUf } from '@/lib/cliente-busca-profile';
import { getRamoConfig } from '@/lib/product-schemas';

function escapeLike(value: string): string {
  return value.replace(/([\\%_])/g, '\\$1');
}

function formatDateToIso(dateVal: unknown): string {
  if (!dateVal) return '';
  try {
    const s = brParaIso(String(dateVal));
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    const d = new Date(s);
    if (!isNaN(d.getTime())) return d.toISOString().split('T')[0];
  } catch {
    // fallback
  }
  return '';
}

function formatCpfCnpj(v: string) {
  const digits = (v || '').replace(/\D/g, '');
  if (digits.length === 11) {
    return digits.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
  }
  if (digits.length === 14) {
    return digits.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');
  }
  return v;
}

function formatCurrency(val: unknown): string {
  if (val === null || val === undefined || val === '') return '';
  const num = typeof val === 'number' ? val : parseCurrencyToNumber(val, NaN);
  if (isNaN(num)) return typeof val === 'string' ? val : '';
  return num.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export async function GET(req: NextRequest) {
  try {
    // Blindagem de segurança: links públicos de clientes JAMAIS podem buscar ou preencher clientes cadastrados
    const publicToken = req.headers.get('x-public-token') || req.nextUrl.searchParams.get('token') || req.nextUrl.searchParams.get('publicToken');
    if (publicToken) {
      return Response.json(
        { error: 'Busca de clientes desabilitada em links públicos de contratação' },
        { status: 403 }
      );
    }

    const user = await verifyAuth();
    if (!user) return unauthorized();

    const isAdmin = isInternalUser(user);
    const access = isAdmin ? null : await getPartnerAccessContext(user);

    if (!isAdmin && !access) {
      return Response.json({ error: 'Acesso negado' }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const q = (searchParams.get('q') || '').trim();
    const productIdParam = searchParams.get('productId') || null;
    const ramoIdParam = searchParams.get('ramoId') || null;

    // Identifica o ramo do contexto da cotação atual (ex: 'rc-medicos', 'rc-advogados')
    const targetRamoConfig = (ramoIdParam || productIdParam)
      ? getRamoConfig(ramoIdParam || productIdParam)
      : null;
    const targetRamoId = targetRamoConfig?.ramoId || null;

    if (!q || q.length < 2) {
      return Response.json({ clients: [] });
    }

    const textLike = `%${escapeLike(q)}%`;
    const digitsOnly = q.replace(/\D/g, '');
    const digitsLike = digitsOnly.length >= 3 ? `%${escapeLike(digitsOnly)}%` : null;

    const isSubordinateBroker = Boolean(
      access &&
      !access.isInternal &&
      !access.isCorretoraUser &&
      (access.partnerRole === 'broker' || access.partnerRole === 'partner' || String(access.role) === 'viewer') &&
      Array.isArray(access.visibleUserIds) &&
      access.visibleUserIds.length > 0
    );

    // Constrói a busca base de clientes
    let clients: any[] = [];

    if (isAdmin) {
      // Admin pode pesquisar todos os clientes
      if (digitsLike) {
        clients = await sql`
          SELECT id, document_number, document_type, full_name, email, phone, birth_date, metadata, created_at
          FROM insurance_clients
          WHERE (
            full_name ILIKE ${textLike}
            OR email ILIKE ${textLike}
            OR document_number ILIKE ${digitsLike}
            OR phone ILIKE ${digitsLike}
          )
          ORDER BY
            CASE WHEN document_number = ${digitsOnly} THEN 0
                 WHEN full_name ILIKE ${q + '%'} THEN 1
                 ELSE 2 END,
            created_at DESC
          LIMIT 8
        `;
      } else {
        clients = await sql`
          SELECT id, document_number, document_type, full_name, email, phone, birth_date, metadata, created_at
          FROM insurance_clients
          WHERE (
            full_name ILIKE ${textLike}
            OR email ILIKE ${textLike}
          )
          ORDER BY
            CASE WHEN full_name ILIKE ${q + '%'} THEN 0 ELSE 1 END,
            created_at DESC
          LIMIT 8
        `;
      }
    } else if (access?.isCorretoraUser) {
      // Corretora pesquisa clientes da sua carteira e de seus parceiros vinculados
      const corretoraId = access.corretoraId;
      const isExactDoc = digitsOnly.length >= 11;

      if (isExactDoc) {
        clients = await sql`
          SELECT DISTINCT ic.id, ic.document_number, ic.document_type, ic.full_name, ic.email, ic.phone, ic.birth_date, ic.metadata, ic.created_at
          FROM insurance_clients ic
          LEFT JOIN cotacoes c ON c.client_id = ic.id AND (c.corretora_id = ${corretoraId} OR c.partner_id IN (SELECT id FROM partners WHERE corretora_id = ${corretoraId}))
          LEFT JOIN sales s ON s.client_id = ic.id AND (s.corretora_id = ${corretoraId} OR s.partner_id IN (SELECT id FROM partners WHERE corretora_id = ${corretoraId}))
          WHERE (
            c.id IS NOT NULL OR s.id IS NOT NULL OR (ic.metadata->>'corretoraId') = ${corretoraId}
          )
          AND ic.document_number = ${digitsOnly}
          LIMIT 1
        `;
      }

      if (clients.length === 0) {
        if (digitsLike) {
          clients = await sql`
            SELECT DISTINCT ic.id, ic.document_number, ic.document_type, ic.full_name, ic.email, ic.phone, ic.birth_date, ic.metadata, ic.created_at
            FROM insurance_clients ic
            LEFT JOIN cotacoes c ON c.client_id = ic.id AND (c.corretora_id = ${corretoraId} OR c.partner_id IN (SELECT id FROM partners WHERE corretora_id = ${corretoraId}))
            LEFT JOIN sales s ON s.client_id = ic.id AND (s.corretora_id = ${corretoraId} OR s.partner_id IN (SELECT id FROM partners WHERE corretora_id = ${corretoraId}))
            WHERE (
              c.id IS NOT NULL OR s.id IS NOT NULL OR (ic.metadata->>'corretoraId') = ${corretoraId}
            )
            AND (
              ic.full_name ILIKE ${textLike}
              OR ic.email ILIKE ${textLike}
              OR ic.document_number ILIKE ${digitsLike}
              OR ic.phone ILIKE ${digitsLike}
            )
            ORDER BY ic.created_at DESC
            LIMIT 8
          `;
        } else {
          clients = await sql`
            SELECT DISTINCT ic.id, ic.document_number, ic.document_type, ic.full_name, ic.email, ic.phone, ic.birth_date, ic.metadata, ic.created_at
            FROM insurance_clients ic
            LEFT JOIN cotacoes c ON c.client_id = ic.id AND (c.corretora_id = ${corretoraId} OR c.partner_id IN (SELECT id FROM partners WHERE corretora_id = ${corretoraId}))
            LEFT JOIN sales s ON s.client_id = ic.id AND (s.corretora_id = ${corretoraId} OR s.partner_id IN (SELECT id FROM partners WHERE corretora_id = ${corretoraId}))
            WHERE (
              c.id IS NOT NULL OR s.id IS NOT NULL OR (ic.metadata->>'corretoraId') = ${corretoraId}
            )
            AND (
              ic.full_name ILIKE ${textLike}
              OR ic.email ILIKE ${textLike}
            )
            ORDER BY ic.created_at DESC
            LIMIT 8
          `;
        }
      }
    } else if (access) {
      // Parceiro pesquisa exclusivamente clientes da sua carteira (isolamento multi-tenant contra IDOR / LGPD)
      const isExactDoc = digitsOnly.length >= 11;
      const targetPartnerId = access.partnerId;
      const visibleIds = access.visibleUserIds || [];

      if (isExactDoc) {
        // Busca por documento exato restrita à carteira do parceiro (e do corretor subordinado se for broker/partner/viewer)
        clients = isSubordinateBroker
          ? await sql`
              SELECT DISTINCT ic.id, ic.document_number, ic.document_type, ic.full_name, ic.email, ic.phone, ic.birth_date, ic.metadata, ic.created_at
              FROM insurance_clients ic
              LEFT JOIN cotacoes c ON c.client_id = ic.id AND c.partner_id = ${targetPartnerId} AND c.partner_user_id IN ${sql(visibleIds)}
              LEFT JOIN sales s ON s.client_id = ic.id AND s.partner_id = ${targetPartnerId} AND s.partner_user_id IN ${sql(visibleIds)}
              WHERE (
                c.id IS NOT NULL
                OR s.id IS NOT NULL
                OR ((ic.metadata->>'partnerId') = ${targetPartnerId} AND (ic.metadata->>'partnerUserId') IN ${sql(visibleIds)})
              )
              AND ic.document_number = ${digitsOnly}
              LIMIT 1
            `
          : await sql`
              SELECT DISTINCT ic.id, ic.document_number, ic.document_type, ic.full_name, ic.email, ic.phone, ic.birth_date, ic.metadata, ic.created_at
              FROM insurance_clients ic
              LEFT JOIN cotacoes c ON c.client_id = ic.id AND c.partner_id = ${targetPartnerId}
              LEFT JOIN sales s ON s.client_id = ic.id AND s.partner_id = ${targetPartnerId}
              WHERE (
                c.id IS NOT NULL OR s.id IS NOT NULL OR (ic.metadata->>'partnerId') = ${targetPartnerId}
              )
              AND ic.document_number = ${digitsOnly}
              LIMIT 1
            `;
      }

      // Se não encontrou por doc exato, busca na carteira do parceiro
      if (clients.length === 0) {
        if (digitsLike) {
          clients = isSubordinateBroker
            ? await sql`
                SELECT DISTINCT ic.id, ic.document_number, ic.document_type, ic.full_name, ic.email, ic.phone, ic.birth_date, ic.metadata, ic.created_at
                FROM insurance_clients ic
                LEFT JOIN cotacoes c ON c.client_id = ic.id AND c.partner_id = ${targetPartnerId} AND c.partner_user_id IN ${sql(visibleIds)}
                LEFT JOIN sales s ON s.client_id = ic.id AND s.partner_id = ${targetPartnerId} AND s.partner_user_id IN ${sql(visibleIds)}
                WHERE (
                  c.id IS NOT NULL
                  OR s.id IS NOT NULL
                  OR ((ic.metadata->>'partnerId') = ${targetPartnerId} AND (ic.metadata->>'partnerUserId') IN ${sql(visibleIds)})
                )
                AND (
                  ic.full_name ILIKE ${textLike}
                  OR ic.email ILIKE ${textLike}
                  OR ic.document_number ILIKE ${digitsLike}
                  OR ic.phone ILIKE ${digitsLike}
                )
                ORDER BY ic.created_at DESC
                LIMIT 8
              `
            : await sql`
                SELECT DISTINCT ic.id, ic.document_number, ic.document_type, ic.full_name, ic.email, ic.phone, ic.birth_date, ic.metadata, ic.created_at
                FROM insurance_clients ic
                LEFT JOIN cotacoes c ON c.client_id = ic.id AND c.partner_id = ${targetPartnerId}
                LEFT JOIN sales s ON s.client_id = ic.id AND s.partner_id = ${targetPartnerId}
                WHERE (
                  c.id IS NOT NULL OR s.id IS NOT NULL OR (ic.metadata->>'partnerId') = ${targetPartnerId}
                )
                AND (
                  ic.full_name ILIKE ${textLike}
                  OR ic.email ILIKE ${textLike}
                  OR ic.document_number ILIKE ${digitsLike}
                  OR ic.phone ILIKE ${digitsLike}
                )
                ORDER BY ic.created_at DESC
                LIMIT 8
              `;
        } else {
          clients = isSubordinateBroker
            ? await sql`
                SELECT DISTINCT ic.id, ic.document_number, ic.document_type, ic.full_name, ic.email, ic.phone, ic.birth_date, ic.metadata, ic.created_at
                FROM insurance_clients ic
                LEFT JOIN cotacoes c ON c.client_id = ic.id AND c.partner_id = ${targetPartnerId} AND c.partner_user_id IN ${sql(visibleIds)}
                LEFT JOIN sales s ON s.client_id = ic.id AND s.partner_id = ${targetPartnerId} AND s.partner_user_id IN ${sql(visibleIds)}
                WHERE (
                  c.id IS NOT NULL
                  OR s.id IS NOT NULL
                  OR ((ic.metadata->>'partnerId') = ${targetPartnerId} AND (ic.metadata->>'partnerUserId') IN ${sql(visibleIds)})
                )
                AND (
                  ic.full_name ILIKE ${textLike}
                  OR ic.email ILIKE ${textLike}
                )
                ORDER BY ic.created_at DESC
                LIMIT 8
              `
            : await sql`
                SELECT DISTINCT ic.id, ic.document_number, ic.document_type, ic.full_name, ic.email, ic.phone, ic.birth_date, ic.metadata, ic.created_at
                FROM insurance_clients ic
                LEFT JOIN cotacoes c ON c.client_id = ic.id AND c.partner_id = ${targetPartnerId}
                LEFT JOIN sales s ON s.client_id = ic.id AND s.partner_id = ${targetPartnerId}
                WHERE (
                  c.id IS NOT NULL OR s.id IS NOT NULL OR (ic.metadata->>'partnerId') = ${targetPartnerId}
                )
                AND (
                  ic.full_name ILIKE ${textLike}
                  OR ic.email ILIKE ${textLike}
                )
                ORDER BY ic.created_at DESC
                LIMIT 8
              `;
        }
      }
    }

    if (clients.length === 0) {
      return Response.json({ clients: [] });
    }

    // Função auxiliar para mapear qualquer produto para o ramoId canônico correspondente
    function getProductRamoId(row: any): string | null {
      if (!row) return null;
      const cfg = getRamoConfig({
        ramoId: row.product_flow_key,
        flowKey: row.product_flow_key,
        flow_key: row.product_flow_key,
        code: row.product_code,
        category: row.product_category,
      }) || getRamoConfig(row.product_id);
      return cfg?.ramoId || null;
    }

    // Enriquece cada cliente com dados consolidados de endereço e dados de renovação
    const enrichedClients = await Promise.all(
      clients.map(async (client) => {
        const metadata = parseJsonbField<Record<string, unknown>>(client.metadata);
        const metaAddress = (metadata.address && typeof metadata.address === 'object' && !Array.isArray(metadata.address))
          ? (metadata.address as Record<string, unknown>)
          : null;

        // Busca apólices em sales do cliente (isoladas pelo escopo do parceiro/corretora quando !isAdmin)
        const clientSales = isAdmin
          ? await sql`
              SELECT s.*, p.name AS product_name, p.code AS product_code, p.flow_key AS product_flow_key, p.category AS product_category
              FROM sales s
              JOIN products p ON p.id = s.product_id
              WHERE s.client_id = ${client.id}
              ORDER BY s.created_at DESC
            `
          : access?.isCorretoraUser
            ? await sql`
                SELECT s.*, p.name AS product_name, p.code AS product_code, p.flow_key AS product_flow_key, p.category AS product_category
                FROM sales s
                JOIN products p ON p.id = s.product_id
                WHERE s.client_id = ${client.id}
                  AND (s.corretora_id = ${access.corretoraId} OR s.partner_id IN (SELECT id FROM partners WHERE corretora_id = ${access.corretoraId}))
                ORDER BY s.created_at DESC
              `
            : isSubordinateBroker
              ? await sql`
                  SELECT s.*, p.name AS product_name, p.code AS product_code, p.flow_key AS product_flow_key, p.category AS product_category
                  FROM sales s
                  JOIN products p ON p.id = s.product_id
                  WHERE s.client_id = ${client.id}
                    AND s.partner_id = ${access!.partnerId}
                    AND s.partner_user_id IN ${sql(access!.visibleUserIds!)}
                  ORDER BY s.created_at DESC
                `
              : await sql`
                  SELECT s.*, p.name AS product_name, p.code AS product_code, p.flow_key AS product_flow_key, p.category AS product_category
                  FROM sales s
                  JOIN products p ON p.id = s.product_id
                  WHERE s.client_id = ${client.id}
                    AND s.partner_id = ${access!.partnerId}
                  ORDER BY s.created_at DESC
                `;

        // Busca cotações do cliente (isoladas pelo escopo do parceiro/corretora quando !isAdmin)
        const clientQuotes = isAdmin
          ? await sql`
              SELECT c.*, p.name AS product_name, p.code AS product_code, p.flow_key AS product_flow_key, p.category AS product_category
              FROM cotacoes c
              JOIN products p ON p.id = c.product_id
              WHERE c.client_id = ${client.id}
              ORDER BY
                CASE WHEN c.status IN ('aprovada', 'emitida', 'assinado', 'pagamento_gerado') THEN 0 ELSE 1 END,
                c.created_at DESC
            `
          : access?.isCorretoraUser
            ? await sql`
                SELECT c.*, p.name AS product_name, p.code AS product_code, p.flow_key AS product_flow_key, p.category AS product_category
                FROM cotacoes c
                JOIN products p ON p.id = c.product_id
                WHERE c.client_id = ${client.id}
                  AND (c.corretora_id = ${access.corretoraId} OR c.partner_id IN (SELECT id FROM partners WHERE corretora_id = ${access.corretoraId}))
                ORDER BY
                  CASE WHEN c.status IN ('aprovada', 'emitida', 'assinado', 'pagamento_gerado') THEN 0 ELSE 1 END,
                  c.created_at DESC
              `
            : isSubordinateBroker
              ? await sql`
                  SELECT c.*, p.name AS product_name, p.code AS product_code, p.flow_key AS product_flow_key, p.category AS product_category
                  FROM cotacoes c
                  JOIN products p ON p.id = c.product_id
                  WHERE c.client_id = ${client.id}
                    AND c.partner_id = ${access!.partnerId}
                    AND c.partner_user_id IN ${sql(access!.visibleUserIds!)}
                  ORDER BY
                    CASE WHEN c.status IN ('aprovada', 'emitida', 'assinado', 'pagamento_gerado') THEN 0 ELSE 1 END,
                    c.created_at DESC
                `
              : await sql`
                  SELECT c.*, p.name AS product_name, p.code AS product_code, p.flow_key AS product_flow_key, p.category AS product_category
                  FROM cotacoes c
                  JOIN products p ON p.id = c.product_id
                  WHERE c.client_id = ${client.id}
                    AND c.partner_id = ${access!.partnerId}
                  ORDER BY
                    CASE WHEN c.status IN ('aprovada', 'emitida', 'assinado', 'pagamento_gerado') THEN 0 ELSE 1 END,
                    c.created_at DESC
                `;

        // Isolamento de Ramo para Renovação:
        // Se targetRamoId foi especificado, apenas vendas/cotações daquele mesmo ramo são elegíveis para renovação
        const matchingSales = targetRamoId
          ? clientSales.filter((s: any) => getProductRamoId(s) === targetRamoId)
          : clientSales;

        const matchingQuotes = targetRamoId
          ? clientQuotes.filter((c: any) => getProductRamoId(c) === targetRamoId)
          : clientQuotes;

        const latestSale = matchingSales[0] || null;
        const latestQuote = matchingQuotes[0] || null;

        // Cotação compatível do mesmo ramo (para renovação de cobertura/prêmio/atuação)
        const latestClientData = latestQuote ? parseJsonbField<Record<string, unknown>>(latestQuote.client_data) : {};

        // Cotação geral mais recente (para fallback de dados cadastrais/endereço que não afetam renovação)
        const generalLatestClientData = clientQuotes[0] ? parseJsonbField<Record<string, unknown>>(clientQuotes[0].client_data) : {};

        // Endereço consolidado (aproveita de metadata ou do histórico geral do cliente no escopo permitido)
        const address = {
          cep: String(metaAddress?.cep || generalLatestClientData.cep || latestClientData.cep || ''),
          logradouro: String(metaAddress?.logradouro || generalLatestClientData.logradouro || generalLatestClientData.rua || latestClientData.logradouro || latestClientData.rua || ''),
          numero: String(metaAddress?.numero || generalLatestClientData.numero || latestClientData.numero || ''),
          complemento: String(metaAddress?.complemento || generalLatestClientData.complemento || latestClientData.complemento || ''),
          bairro: String(metaAddress?.bairro || generalLatestClientData.bairro || latestClientData.bairro || ''),
          cidade: String(metaAddress?.cidade || generalLatestClientData.cidade || latestClientData.cidade || ''),
          uf: String(metaAddress?.uf || generalLatestClientData.uf || latestClientData.uf || '').toUpperCase(),
        };

        // Dados profissionais consolidados por especialidade / ramo
        const ramoClientData = targetRamoId ? latestClientData : null;
        const oab = String(metadata.oab || (targetRamoId === 'rc-advogados' ? latestClientData.oab : '') || '');
        const oabUf = resolveRegistroUf(metadata, targetRamoId === 'rc-advogados' ? latestClientData : null, 'oabUf');
        const crm = String(metadata.crm || (targetRamoId === 'rc-medicos' ? latestClientData.crm : '') || '');
        const crmUf = resolveRegistroUf(metadata, targetRamoId === 'rc-medicos' ? latestClientData : null, 'crmUf');
        const cro = String(metadata.cro || (targetRamoId === 'rc-odonto' ? latestClientData.cro : '') || '');
        const croUf = resolveRegistroUf(metadata, targetRamoId === 'rc-odonto' ? latestClientData : null, 'croUf');
        const crea = String(metadata.crea || (targetRamoId === 'rc-engenheiros' ? (latestClientData.crea || latestClientData.creaCau) : '') || '');
        const engenheiroData = targetRamoId === 'rc-engenheiros' ? latestClientData : null;
        const creaUf =
          normalizeUf(metadata.creaCauUf) ||
          normalizeUf(engenheiroData?.creaCauUf) ||
          resolveRegistroUf(metadata, engenheiroData, 'creaUf');
        const crc = String(metadata.crc || (targetRamoId === 'rc-contadores' ? latestClientData.crc : '') || '');
        const crcUf = resolveRegistroUf(metadata, targetRamoId === 'rc-contadores' ? latestClientData : null, 'crcUf');

        const dataAtividade = formatDateToIso(metadata.dataAtividade || latestClientData.dataAtividade || generalLatestClientData.dataAtividade);
        const birthDate = formatDateToIso(client.birth_date || latestClientData.dataNascto || generalLatestClientData.dataNascto);

        // Dados para renovação
        const hasPreviousPolicy = !!latestSale || ['aprovada', 'emitida', 'assinado', 'pagamento_gerado'].includes(latestQuote?.status);
        const policyRamoId = latestSale ? getProductRamoId(latestSale) : (latestQuote ? getProductRamoId(latestQuote) : null);
        const defaultPrefix = targetRamoConfig?.ramoId === 'rc-medicos' ? 'DL-RC-MED' : 'DL-RC';
        const policyNumber = latestSale?.policy_number || (latestQuote ? `${defaultPrefix}-${latestQuote.id.slice(0, 8).toUpperCase()}` : '');

        // Determina vigência anterior e sugestão da nova
        const rawExpiryDate = latestSale?.expiry_date ? formatDateToIso(latestSale.expiry_date) : formatDateToIso(latestClientData.fimVigencia || latestClientData.vigencia || latestQuote?.valid_until);
        const issueDate = latestSale?.issue_date ? formatDateToIso(latestSale.issue_date) : formatDateToIso(latestClientData.dataInicioVigencia || latestQuote?.created_at);
        const expiryDate = resolvePolicyExpiryDate(issueDate, rawExpiryDate) || rawExpiryDate;

        // Se tiver expiryDate, nova vigência inicia no dia seguinte
        let suggestedNewVigencia = '';
        if (expiryDate) {
          try {
            const exp = new Date(expiryDate + 'T00:00:00');
            exp.setDate(exp.getDate() + 1);
            suggestedNewVigencia = exp.toISOString().split('T')[0];
          } catch {
            suggestedNewVigencia = '';
          }
        }

        const coverageValue = latestSale?.importancia_segurada || latestQuote?.importancia_segurada || latestClientData.valorCobertura;
        const premiumValue = latestSale?.premio_total || latestQuote?.premio_final || latestClientData.valor;
        const franquiaValue = latestClientData.franquia || latestClientData.planoFranquia || 'R$ 1.000,00';

        // Áreas de atuação anteriores (apenas se for do mesmo ramo)
        const atuacao = parseAtuacaoList(latestClientData.atuacao);

        // PPE
        const ppeCargos = latestClientData.ppeCargos === 'Sim' || latestClientData.ppeCargos === true ? 'Sim' : 'Não';
        const ppeRepresenta = latestClientData.ppeRepresenta === 'Sim' || latestClientData.ppeRepresenta === true ? 'Sim' : 'Não';
        let ppeCargoSelect: string[] = [];
        if (Array.isArray(latestClientData.ppeCargoSelect)) {
          ppeCargoSelect = latestClientData.ppeCargoSelect;
        } else if (typeof latestClientData.ppeCargoSelect === 'string' && latestClientData.ppeCargoSelect && latestClientData.ppeCargoSelect !== '0') {
          ppeCargoSelect = latestClientData.ppeCargoSelect.split(',').filter(Boolean);
        }

        // Perfil: a melhor cotação do mesmo ramo (áreas de atuação mudam por ramo); sem ela, o perfil gravado no cadastro.
        const perfilDoRamo = buildClientePerfil(latestClientData);
        const perfil = Object.keys(perfilDoRamo).length
          ? perfilDoRamo
          : buildClientePerfil(metadata.perfil as Record<string, unknown> | undefined);

        const renewalData = {
          hasPreviousPolicy,
          ramoId: policyRamoId,
          productName: latestSale?.product_name || latestQuote?.product_name || '',
          policyNumber,
          seguradora: String(latestClientData.seguradora || 'Kovr Seguradora'),
          vigenciaAnterior: expiryDate,
          limite: formatCurrency(coverageValue),
          franquia: typeof franquiaValue === 'string' ? franquiaValue : formatCurrency(franquiaValue),
          premio: formatCurrency(premiumValue),
          dataRetroativa: formatDateToIso(latestClientData.dataRetroativa || issueDate),
          dataInicioVigenciaSugerida: suggestedNewVigencia || issueDate,
          faturamentoAntes: latestClientData.faturamentoAntes ? String(latestClientData.faturamentoAntes) : '',
          faturamentoDepois: latestClientData.faturamentoDepois ? String(latestClientData.faturamentoDepois) : '',
          atuacao,
          ppeCargos,
          ppeRepresenta,
          ppeCargoSelect,
          previousQuoteId: latestQuote?.id || null,
          previousSaleId: latestSale?.id || null,
        };

        return {
          id: client.id,
          fullName: client.full_name,
          documentNumber: client.document_number,
          documentFormatted: formatCpfCnpj(client.document_number),
          email: client.email || '',
          phone: client.phone || '',
          birthDate,
          oab,
          oabUf,
          crm,
          crmUf,
          cro,
          croUf,
          crea,
          creaUf,
          // Chaves do registro de rc-engenheiros no formulário (creaCau / creaCauUf)
          creaCau: crea,
          creaCauUf: creaUf,
          crc,
          crcUf,
          dataAtividade,
          address,
          perfil,
          renewalData,
          profile: buildClienteProfile(ramoClientData),
        };
      })
    );

    return Response.json({ clients: enrichedClients });
  } catch (err) {
    console.error('Erro na rota /api/clientes/busca:', err);
    return Response.json({ error: 'Erro interno ao buscar clientes' }, { status: 500 });
  }
}
