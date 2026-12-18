import { verifyAuth, unauthorized, isInternalUser, roleIsCorretora } from '@/lib/auth';
import { canViewCommission } from '@/lib/commission-visibility';
import { logger } from '@/lib/logger';
import { sql } from '@/lib/pg';
import { DESCONTOS_VALIDOS } from '@/lib/price-discount-rules';
import { buildPriceGrid, getActivePromotion, loadPublishedPriceTable } from '@/lib/price-table-runtime';
import { getRamoConfig, rcAdvogadosConfig } from '@/lib/product-schemas';
import { getSystemSetting } from '@/lib/system-settings';

const RC_ADVOGADOS_PRODUCT_ID = 'prod-rc-001';
const normPlano = (v: unknown) => String(v ?? '').trim().toLowerCase();

type Grade = Record<string, Record<string, Record<string, { parcela: number; total: number }>>>;

// Grade da tabela publicada (só RC Advogados, só com a chave ligada). Qualquer falha devolve null (cai no legado).
async function carregarGrade(): Promise<{ grade: Grade; parcelasPermitidas: number[]; promocaoSemJuros: boolean } | null> {
  try {
    const ligada = String(await getSystemSetting('price_table_enabled', 'false')).trim().toLowerCase() === 'true';
    if (!ligada) return null;
    const tabela = await loadPublishedPriceTable(RC_ADVOGADOS_PRODUCT_ID);
    if (!tabela) return null;
    const promo = await getActivePromotion(RC_ADVOGADOS_PRODUCT_ID);
    const normal = buildPriceGrid(tabela, { semJuros: false });
    let grade: Grade = normal;
    if (promo && promo.installments.length > 0) {
      // Parcelas cobertas pela promoção vêm da grade sem juros; as demais ficam como na grade normal.
      const semJuros = buildPriceGrid(tabela, { semJuros: true });
      const cobertas = new Set(promo.installments.map(String));
      grade = {};
      for (const [plano, faixas] of Object.entries(normal)) {
        grade[plano] = {};
        for (const [desc, porN] of Object.entries(faixas)) {
          grade[plano][desc] = {};
          for (const [n, v] of Object.entries(porN)) {
            grade[plano][desc][n] = cobertas.has(n) ? semJuros[plano]?.[desc]?.[n] ?? v : v;
          }
        }
      }
    }
    return { grade, parcelasPermitidas: tabela.allowedInstallments, promocaoSemJuros: Boolean(promo) };
  } catch (err) {
    logger.error({ err }, 'pricing.table.unavailable');
    return null;
  }
}

export async function GET(req: Request) {
  const publicToken = req.headers.get('x-public-token');
  const url = new URL(req.url);
  const requestedPartnerId = url.searchParams.get('partnerId');
  const requestedProductId = url.searchParams.get('productId');
  const requestedFlowKey = url.searchParams.get('flowKey');
  const requestedGrupo = url.searchParams.get('grupo') || url.searchParams.get('grupoTarifario');

  let targetPartnerId: string | null = null;
  let linkedProductId: string | null = null;
  let publicDiscountPercent = 0;
  let podeVerComissao = false;

  if (publicToken) {
    const [link] = await sql`
      SELECT partner_id, product_id, COALESCE(discount_percent, 0) AS discount_percent
      FROM public_sale_links
      WHERE token = ${publicToken} AND status = 'active' AND (expires_at IS NULL OR expires_at > NOW())
    `;
    if (!link) return Response.json({ error: 'Token público inválido ou expirado' }, { status: 401 });
    targetPartnerId = link.partner_id;
    linkedProductId = link.product_id;
    publicDiscountPercent = Number(link.discount_percent || 0);
  } else {
    const user = await verifyAuth();
    if (!user) return unauthorized();

    podeVerComissao = canViewCommission({
      isCorretoraUser: roleIsCorretora(user.role),
      isInternal: isInternalUser(user),
      corretoraId: user.corretoraId || null,
    });

    if (isInternalUser(user)) {
      targetPartnerId = requestedPartnerId || user.partnerId || null;
    } else {
      targetPartnerId = user.partnerId;
    }
  }

  try {
    const effectiveProductId = requestedProductId || linkedProductId || 'prod-rc-001';
    let resolvedFlowKey = requestedFlowKey;
    let productCode: string | null = null;
    let productCategory: string | null = null;
    let baseCommission = 20;

    if (effectiveProductId) {
      try {
        const [prod] = await sql`
          SELECT id, flow_key, code, category, base_commission_rate
          FROM products
          WHERE id = ${effectiveProductId}
          LIMIT 1
        `;
        if (prod) {
          if (!resolvedFlowKey) resolvedFlowKey = prod.flow_key;
          productCode = prod.code;
          productCategory = prod.category;
          if (prod.base_commission_rate != null) {
            baseCommission = Number(prod.base_commission_rate);
          }
        }
      } catch {
        // segue com valores padrão
      }
    }

    const isRcAdvogados =
      !resolvedFlowKey ||
      resolvedFlowKey === 'rc_advogados_v1' ||
      resolvedFlowKey === 'rc_professional_v1' ||
      resolvedFlowKey === 'rc-advogados';

    const ramoConfig = !isRcAdvogados
      ? getRamoConfig({
          flowKey: resolvedFlowKey || undefined,
          code: productCode || undefined,
          category: productCategory || undefined,
        })
      : null;

    let planos: any[] = [];
    let effectiveGrupoTarifario: string | undefined = undefined;

    if (isRcAdvogados) {
      // Se for RC Advogados ou não informado, mantém a consulta da coleção Wix 'Planos'
      try {
        const items = await sql`
          SELECT payload
          FROM wix_items
          WHERE wix_collection_id IN (
            SELECT id FROM wix_collections WHERE collection_id = 'Planos'
          )
          AND is_active = true
        `;

        planos = items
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
      } catch {
        planos = [];
      }

      // Se houver itens do Wix, mescla com rcAdvogadosConfig preservando TODOS os planos da base e completando parcelamentos
      if (planos.length > 0) {
        const wixMapped = planos.map((wixPlano) => {
          const matchingBase = rcAdvogadosConfig.planos.find(
            (bp) => String(bp.tipoDePlano || '').toLowerCase().trim() === String(wixPlano.tipoDePlano || '').toLowerCase().trim()
          );
          if (!matchingBase) return wixPlano;
          return {
            ...matchingBase,
            ...wixPlano,
            parcela2X: wixPlano.parcela2X || (matchingBase as any).parcela2X,
            parcela3X: wixPlano.parcela3X || (matchingBase as any).parcela3X,
            parcela4X: wixPlano.parcela4X || (matchingBase as any).parcela4X,
            parcela6X: wixPlano.parcela6X || (matchingBase as any).parcela6X,
            maxParcelas: wixPlano.maxParcelas || matchingBase.maxParcelas || (String(wixPlano.tipoDePlano || '').toLowerCase().trim() === '100k' ? 1 : 6),
          };
        });

        // Inclui planos do catálogo que não estejam explicitamente no banco
        const missingFromWix = rcAdvogadosConfig.planos.filter(
          (bp) => !planos.some((wp) => String(wp.tipoDePlano || '').toLowerCase().trim() === String(bp.tipoDePlano || '').toLowerCase().trim())
        );

        planos = [...wixMapped, ...missingFromWix].sort(
          (a, b) => (Number(a.ordem) || 0) - (Number(b.ordem) || 0)
        );
      } else {
        // Fallback em caso de Wix vazio ou erro de banco
        planos = [...rcAdvogadosConfig.planos].sort(
          (a, b) => (Number(a.ordem) || 0) - (Number(b.ordem) || 0)
        );
      }
    } else if (ramoConfig) {
      // Se especificado productId ou flowKey de outro ramo, retorna os planos do RamoConfig
      // Se o ramo tiver planos por grupo tarifário (ex: RC Saúde G1 a G8)
      if (ramoConfig.planosPorGrupo) {
        effectiveGrupoTarifario = requestedGrupo && ramoConfig.planosPorGrupo[requestedGrupo]
          ? requestedGrupo
          : 'G5';
        const grupoPlanos = ramoConfig.planosPorGrupo[effectiveGrupoTarifario] || ramoConfig.planos;
        planos = [...grupoPlanos].sort(
          (a, b) => (Number(a.ordem) || 0) - (Number(b.ordem) || 0)
        );
      } else if (Array.isArray(ramoConfig.planos)) {
        planos = [...ramoConfig.planos].sort(
          (a, b) => (Number(a.ordem) || 0) - (Number(b.ordem) || 0)
        );
      } else {
        planos = [...rcAdvogadosConfig.planos].sort(
          (a, b) => (Number(a.ordem) || 0) - (Number(b.ordem) || 0)
        );
      }
    }

    let fontePreco: 'tabela' | 'legado' = 'legado';
    let parcelasPermitidas: number[] | undefined;
    let promocaoSemJuros = false;
    if (isRcAdvogados) {
      const g = await carregarGrade();
      if (g) {
        fontePreco = 'tabela';
        parcelasPermitidas = g.parcelasPermitidas;
        promocaoSemJuros = g.promocaoSemJuros;
        const porCodigo = new Map(Object.entries(g.grade).map(([k, v]) => [normPlano(k), v]));
        // Plano fora da tabela (ex.: 200k) não ganha precos.
        planos = planos.map((p) => {
          const precos = porCodigo.get(normPlano(p.tipoDePlano));
          return precos ? { ...p, precos } : p;
        });
      }
    }

    // Obtém taxa de comissão do parceiro (ou base do produto)
    let commissionRate = baseCommission;
    try {
      const [rateRow] = await sql`
        SELECT
          COALESCE(
            (
              SELECT rate
              FROM partner_commission_rates
              WHERE (partner_id = ${targetPartnerId} OR ${targetPartnerId} IS NULL)
                AND (product_id = ${effectiveProductId} OR product_id IS NOT NULL)
                AND valid_from <= CURRENT_DATE
                AND (valid_until IS NULL OR valid_until >= CURRENT_DATE)
              ORDER BY valid_from DESC
              LIMIT 1
            ),
            (
              SELECT base_commission_rate
              FROM products
              WHERE id = ${effectiveProductId}
              LIMIT 1
            ),
            ${baseCommission}
          ) AS rate
      `;
      if (rateRow?.rate != null) {
        commissionRate = Number(rateRow.rate);
      }
    } catch {
      // Fallback seguro de comissão base
    }

    return Response.json({
      ok: true,
      planos,
      gruposTarifarios: ramoConfig?.gruposTarifarios || undefined,
      gruposTarifariosLabel: ramoConfig?.gruposTarifariosLabel || undefined,
      grupoTarifarioSelecionado: effectiveGrupoTarifario,
      commissionRate: podeVerComissao ? commissionRate : undefined,
      flowKey: resolvedFlowKey,
      code: productCode,
      category: productCategory,
      productId: effectiveProductId,
      discountPercent: publicDiscountPercent,
      isPublicClient: Boolean(publicToken),
      fontePreco,
      descontosDisponiveis: [...DESCONTOS_VALIDOS],
      promocaoSemJuros,
      ...(parcelasPermitidas ? { parcelasPermitidas } : {}),
    });
  } catch (err) {
    logger.error({ err, partnerId: targetPartnerId }, 'api.portal.planos.failed');
    return Response.json({ error: 'Erro interno ao buscar planos' }, { status: 500 });
  }
}
