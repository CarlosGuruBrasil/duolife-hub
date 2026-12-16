import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Plus, Play, Search, FileText } from 'lucide-react';
import { getPartnerAccessContext, verifyPartnerAuth } from '@/lib/auth';
import { sql } from '@/lib/pg';
import { ensureSchema, seedInitialData } from '@/lib/schema';
import { formatCurrency, formatDate, formatStatusLabel, formatarDocumento } from '@/lib/format';
import { PortalCotacoesFilterSection } from './_components/PortalCotacoesFilterSection';
import { PortalCotacoesPagination } from './_components/PortalCotacoesPagination';
import { PeriodPreset, resolveDateRange } from '@/lib/date-filters';
import GerarLinkClienteButton from '@/components/portal/GerarLinkClienteButton';
import { StatusSelo } from '@/components/common/StatusSelo';
import { STATUS_UNICO, statusDaCotacao, coberturaCurta } from '@/lib/status-unico';
import { CopiarLinkAssinaturaButton } from '@/components/cotacao/CopiarLinkAssinaturaButton';
import { calculateMatrixStatus, getCotacaoMatrixFilterSql } from '@/lib/status-matrix';
import { getCotacaoAssinaturaInfo } from '@/lib/assinatura-status';
import { safeExternalUrl } from '@/lib/safe-url';
import RascunhosEmAndamento from '@/components/cotacoes/RascunhosEmAndamento';
import { INICIO_VIGENCIA_COTACAO_SQL, dataDeRegistro } from '@/lib/vigencia';
import { filtrosDeData } from '@/lib/filtros-data';

export const dynamic = 'force-dynamic';

interface CotacaoRow {
  id: string;
  client_name: string;
  client_cpf_cnpj: string;
  importancia_segurada: string | null;
  premio_calculado?: string | null;
  premio_final: string | null;
  status: string;
  created_at: string;
  product_id: string;
  product_name: string;
  partner_name?: string | null;
  client_data?: any;
  sale_id?: string | null;
  sale_status?: string | null;
  sale_expiry_date?: string | null;
  inicio_vigencia?: string | null;
  [data: `data_${string}`]: string | null | undefined;
  days_overdue?: number | null;
  is_fully_paid?: boolean | null;
  payment_order_status?: string | null;
}

const statusLabel: Record<string, string> = {
  // Status do Cliente (Matriz Principal)
  vigente: 'Vigente / Renovado',
  'vigente / renovado': 'Vigente / Renovado',
  negociacao: 'Em negociação',
  'em negociacao': 'Em negociação',
  'em negociação': 'Em negociação',
  cancelado: 'Cancelado',
  expirado: 'Expirado',
  cadastrado: 'Cadastrado',
  // Etapas de Cotação
  rascunho: 'Rascunho',
  enviada: 'Enviada',
  aprovada: 'Aprovada',
  recusada: 'Recusada',
  expirada: 'Expirada',
  emitida: 'Emitida',
  contrato_gerado: 'Aguardando Assinatura',
  assinado: 'Contrato Assinado',
  pagamento_gerado: 'Fatura Gerada',
};

const statusAliases: Record<string, string[]> = {
  assinado: ['assinado', 'signed'],
  signed: ['assinado', 'signed'],
  rascunho: ['rascunho', 'draft'],
  draft: ['rascunho', 'draft'],
  aprovada: ['aprovada', 'approved'],
  approved: ['aprovada', 'approved'],
  recusada: ['recusada', 'rejected', 'refused'],
  rejected: ['recusada', 'rejected', 'refused'],
  expirada: ['expirada', 'expired'],
  expired: ['expirada', 'expired'],
};

const statusColor: Record<string, string> = {
  rascunho: 'bg-slate-100 text-slate-700 border-slate-200',
  enviada: 'bg-blue-50 text-blue-700 border-blue-200',
  aprovada: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  recusada: 'bg-rose-50 text-rose-700 border-rose-200',
  expirada: 'bg-rose-50 text-rose-700 border-rose-200',
  emitida: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  assinado: 'bg-purple-50 text-purple-700 border-purple-200',
  signed: 'bg-purple-50 text-purple-700 border-purple-200',
  pagamento_gerado: 'bg-amber-50 text-amber-800 border-amber-200',
  contrato_gerado: 'bg-amber-50 text-amber-800 border-amber-200',
};

export default async function CotacoesPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await verifyPartnerAuth();
  if (!user) redirect('/login');
  const access = await getPartnerAccessContext(user);
  if (!access) redirect('/login');

  await ensureSchema();
  await seedInitialData();

  const isCorretora = Boolean(access.isCorretoraUser && access.corretoraId);

  const params = searchParams ? await searchParams : {};
  const rawStatus = typeof params.status === 'string' ? params.status.toLowerCase().trim() : '';
  const statusGeral = typeof params.statusGeral === 'string' ? params.statusGeral.trim() : '';
  const statusPagamento = typeof params.statusPagamento === 'string' ? params.statusPagamento.trim() : '';
  const statusAssinatura = typeof params.statusAssinatura === 'string' ? params.statusAssinatura.trim() : '';
  const statusVariants = statusAliases[rawStatus] || (statusLabel[rawStatus] ? [rawStatus] : null);
  const status = statusLabel[rawStatus] ? rawStatus : (statusVariants ? statusVariants[0] : '');
  const q = (typeof params.q === 'string' ? params.q : '').trim().slice(0, 120);
  const productId = typeof params.productId === 'string' ? params.productId : '';
  const periodPreset = typeof params.periodPreset === 'string' ? (params.periodPreset as PeriodPreset) : undefined;
  const startDate = typeof params.startDate === 'string' ? params.startDate : undefined;
  const endDate = typeof params.endDate === 'string' ? params.endDate : undefined;
  const pageSize = [10, 25, 50, 100].includes(Number(params.pageSize)) ? Number(params.pageSize) : 25;
  const page = Math.max(1, Number(typeof params.page === 'string' ? params.page : '1') || 1);

  // Cláusulas de controle de acesso do parceiro/corretora
  const conditions = [];

  if (isCorretora) {
    conditions.push(sql`c.corretora_id = ${access.corretoraId}`);
  } else if (access.visibleUserIds === null) {
    conditions.push(sql`c.partner_id = ${access.partnerId}`);
  } else if (access.visibleUserIds.length > 0) {
    conditions.push(sql`(c.partner_id = ${access.partnerId} AND c.partner_user_id IN ${sql(access.visibleUserIds)})`);
  } else {
    conditions.push(sql`1 = 0`);
  }

  // Filtros dinâmicos
  if (['vigente', 'vigente / renovado'].includes(rawStatus)) {
    conditions.push(sql`(
      EXISTS (
        SELECT 1 FROM sales s_f
        WHERE s_f.cotacao_id = c.id
          AND s_f.status = 'ativa'
          AND s_f.expiry_date >= CURRENT_DATE
      )
      OR c.status IN ('aprovada', 'emitida')
    )`);
  } else if (['negociacao', 'em negociacao', 'em negociação'].includes(rawStatus)) {
    conditions.push(sql`(
      NOT EXISTS (SELECT 1 FROM sales s_f WHERE s_f.cotacao_id = c.id)
      AND c.status IN ('rascunho', 'enviada', 'contrato_gerado', 'assinado', 'pagamento_gerado')
    )`);
  } else if (rawStatus === 'cancelado') {
    conditions.push(sql`(
      c.status IN ('recusada', 'cancelada')
      OR EXISTS (SELECT 1 FROM sales s_f WHERE s_f.cotacao_id = c.id AND s_f.status = 'cancelada')
    )`);
  } else if (rawStatus === 'expirado') {
    conditions.push(sql`(
      c.status = 'expirada'
      OR EXISTS (
        SELECT 1 FROM sales s_f
        WHERE s_f.cotacao_id = c.id
          AND (s_f.status = 'expirada' OR s_f.expiry_date < CURRENT_DATE)
      )
    )`);
  } else if (statusVariants && statusVariants.length > 0) {
    conditions.push(sql`c.status = ANY(${statusVariants})`);
  }

  // Filtros da Matriz de Status (Status Geral e Status de Pagamento)
  if (statusGeral || statusPagamento) {
    const matrixClauses = getCotacaoMatrixFilterSql(statusGeral, statusPagamento, 'c', 's');
    for (const clause of matrixClauses) {
      conditions.push(sql.unsafe(clause));
    }
  }

  // Filtro de Status de Assinatura
  if (statusAssinatura === 'falta_1') {
    conditions.push(sql`(c.client_data->>'statusAssinatura' IN ('falta_corretora', 'falta_cliente'))`);
  } else if (statusAssinatura === 'falta_corretora') {
    conditions.push(sql`(c.client_data->>'statusAssinatura' = 'falta_corretora')`);
  } else if (statusAssinatura === 'falta_cliente') {
    conditions.push(sql`(c.client_data->>'statusAssinatura' = 'falta_cliente')`);
  } else if (statusAssinatura === 'faltam_ambas') {
    conditions.push(sql`(c.client_data->>'statusAssinatura' = 'faltam_ambas' OR (c.status = 'contrato_gerado' AND (c.client_data->>'statusAssinatura' IS NULL OR c.client_data->>'statusAssinatura' = '')))`);
  } else if (statusAssinatura === 'ambas_assinadas') {
    conditions.push(sql`(
      c.client_data->>'statusAssinatura' = 'todas_assinadas'
      OR (
        c.status IN ('aprovada', 'emitida')
        AND (c.client_data->>'statusAssinatura' IS NULL OR c.client_data->>'statusAssinatura' NOT IN ('falta_corretora', 'falta_cliente', 'faltam_ambas'))
      )
    )`);
  }

  if (productId) {
    conditions.push(sql`c.product_id = ${productId}`);
  }

  const { start, end } = resolveDateRange(periodPreset, startDate, endDate);
  if (start) conditions.push(sql`c.created_at >= ${start}::timestamptz`);
  if (end) conditions.push(sql`c.created_at <= ${end}::timestamptz`);

  const datas = filtrosDeData((chave) => params[chave]);
  for (const filtro of datas) conditions.push(sql`${sql.unsafe(filtro.sql('cotacoes'))} IS NOT NULL`);
  const ordem = datas.at(-1);
  const ordenarPor = sql.unsafe(ordem ? ordem.coluna : 'c.created_at');
  const extras = datas.filter((filtro) => filtro.id !== 'vigencia');

  if (q) {
    const textLike = `%${q.replace(/([\\%_])/g, '\\$1')}%`;
    const digitsOnly = q.replace(/\D/g, '');
    if (digitsOnly.length >= 3) {
      const digitsLike = `%${digitsOnly.replace(/([\\%_])/g, '\\$1')}%`;
      conditions.push(sql`(
        c.client_name ILIKE ${textLike}
        OR c.client_cpf_cnpj ILIKE ${textLike}
        OR regexp_replace(c.client_cpf_cnpj, '\\D', '', 'g') ILIKE ${digitsLike}
        OR c.client_email ILIKE ${textLike}
        OR c.client_phone ILIKE ${textLike}
        OR regexp_replace(COALESCE(c.client_phone, ''), '\\D', '', 'g') ILIKE ${digitsLike}
      )`);
    } else {
      conditions.push(sql`(
        c.client_name ILIKE ${textLike}
        OR c.client_cpf_cnpj ILIKE ${textLike}
        OR c.client_email ILIKE ${textLike}
        OR c.client_phone ILIKE ${textLike}
      )`);
    }
  }

  const where = conditions.length > 0
    ? conditions.reduce((acc, cond) => sql`${acc} AND ${cond}`)
    : sql`TRUE`;

  const [countResult, productsList] = await Promise.all([
    sql<{ count: string }[]>`
      SELECT COUNT(*)::text as count
      FROM cotacoes c
      LEFT JOIN sales s ON s.cotacao_id = c.id
      WHERE ${where}
    `,
    sql<{ id: string; name: string }[]>`
      SELECT id, name
      FROM products
      WHERE is_active = true
      ORDER BY name ASC
    `,
  ]);

  const totalRecords = Number(countResult[0]?.count || 0);
  const totalPages = Math.ceil(totalRecords / pageSize);
  const safePage = Math.min(page, Math.max(1, totalPages));
  const offset = (safePage - 1) * pageSize;

  const cotacoes = await sql<CotacaoRow[]>`
    SELECT
      c.id,
      c.client_name,
      c.client_cpf_cnpj,
      c.importancia_segurada,
      c.premio_calculado,
      c.premio_final,
      c.status,
      c.created_at,
      c.product_id,
      c.client_data,
      p.name AS product_name,
      pt.razao_social AS partner_name,
      s.id AS sale_id,
      s.status AS sale_status,
      s.expiry_date::text AS sale_expiry_date,
      ${sql.unsafe(INICIO_VIGENCIA_COTACAO_SQL)} AS inicio_vigencia,
      ${sql.unsafe(datas.map((filtro) => `${filtro.sql('cotacoes')} AS ${filtro.coluna},`).join(' '))}
      COALESCE(
        (
          SELECT CASE
            WHEN COUNT(*) > 0 THEN
              COALESCE(
                MAX(
                  CASE
                    WHEN (pi.paid_at IS NULL AND LOWER(COALESCE(pi.status, '')) NOT IN ('paid', 'received', 'confirmed', 'received_in_cash'))
                         AND pi.due_date < CURRENT_DATE
                    THEN GREATEST(0, (CURRENT_DATE - pi.due_date)::int)
                    ELSE 0
                  END
                ),
                0
              )
            ELSE NULL
          END
          FROM payment_installments pi
          WHERE pi.cotacao_id = c.id
            AND LOWER(COALESCE(pi.status, '')) NOT IN ('cancelled', 'canceled', 'deleted')
            -- Ignora cobrança avulsa inicial substituída por carnê (quando já existe parcela 1 paga e parcelas subsequentes)
            AND NOT (
              pi.installment_number = 1
              AND pi.paid_at IS NULL
              AND LOWER(COALESCE(pi.status, '')) NOT IN ('paid', 'received', 'confirmed', 'received_in_cash')
              AND EXISTS (
                SELECT 1 FROM payment_installments pi_sub
                WHERE pi_sub.cotacao_id = pi.cotacao_id
                  AND pi_sub.installment_number > 1
                  AND LOWER(COALESCE(pi_sub.status, '')) NOT IN ('cancelled', 'canceled', 'deleted')
              )
              AND EXISTS (
                SELECT 1 FROM payment_installments pi_paid
                WHERE pi_paid.cotacao_id = pi.cotacao_id
                  AND pi_paid.installment_number = 1
                  AND (pi_paid.paid_at IS NOT NULL OR LOWER(COALESCE(pi_paid.status, '')) IN ('paid', 'received', 'confirmed', 'received_in_cash'))
                  AND pi_paid.id != pi.id
              )
            )
        ),
        (
          SELECT CASE
            WHEN LOWER(COALESCE(po.status, '')) IN ('paid', 'received', 'confirmed', 'received_in_cash') THEN 0
            WHEN LOWER(COALESCE(po.status, '')) = 'partially_paid' THEN 0
            WHEN LOWER(COALESCE(po.status, '')) IN ('pending', 'overdue') AND po.due_date < CURRENT_DATE THEN GREATEST(0, (CURRENT_DATE - po.due_date)::int)
            WHEN s.status = 'ativa' THEN 0
            ELSE 0
          END
          FROM payment_orders po
          WHERE po.cotacao_id = c.id
          ORDER BY po.created_at DESC
          LIMIT 1
        ),
        0
      )::int AS days_overdue,
      COALESCE(
        (
          SELECT CASE
            WHEN COUNT(*) > 0 AND COUNT(*) = COUNT(*) FILTER (WHERE LOWER(COALESCE(pi.status, '')) IN ('paid', 'received', 'confirmed', 'received_in_cash')) THEN true
            ELSE false
          END
          FROM payment_installments pi
          WHERE pi.cotacao_id = c.id
            AND LOWER(COALESCE(pi.status, '')) NOT IN ('cancelled', 'canceled', 'deleted')
            -- Ignora cobrança avulsa inicial substituída por carnê (quando já existe parcela 1 paga e parcelas subsequentes)
            AND NOT (
              pi.installment_number = 1
              AND pi.paid_at IS NULL
              AND LOWER(COALESCE(pi.status, '')) NOT IN ('paid', 'received', 'confirmed', 'received_in_cash')
              AND EXISTS (
                SELECT 1 FROM payment_installments pi_sub
                WHERE pi_sub.cotacao_id = pi.cotacao_id
                  AND pi_sub.installment_number > 1
                  AND LOWER(COALESCE(pi_sub.status, '')) NOT IN ('cancelled', 'canceled', 'deleted')
              )
              AND EXISTS (
                SELECT 1 FROM payment_installments pi_paid
                WHERE pi_paid.cotacao_id = pi.cotacao_id
                  AND pi_paid.installment_number = 1
                  AND (pi_paid.paid_at IS NOT NULL OR LOWER(COALESCE(pi_paid.status, '')) IN ('paid', 'received', 'confirmed', 'received_in_cash'))
                  AND pi_paid.id != pi.id
              )
            )
        ),
        (
          SELECT CASE
            WHEN LOWER(COALESCE(po.status, '')) IN ('paid', 'received', 'confirmed', 'received_in_cash') THEN true
            ELSE false
          END
          FROM payment_orders po
          WHERE po.cotacao_id = c.id
          ORDER BY po.created_at DESC
          LIMIT 1
        ),
        CASE
          WHEN c.status IN ('aprovada', 'emitida') THEN true
          ELSE false
        END
      )::boolean AS is_fully_paid,
      (
        SELECT po.status
        FROM payment_orders po
        WHERE po.cotacao_id = c.id
        ORDER BY po.created_at DESC
        LIMIT 1
      ) AS payment_order_status
    FROM cotacoes c
    JOIN products p ON p.id = c.product_id
    LEFT JOIN partners pt ON pt.id = c.partner_id
    LEFT JOIN sales s ON s.cotacao_id = c.id
    WHERE ${where}
    ORDER BY ${ordenarPor} ASC NULLS LAST, c.created_at ASC
    LIMIT ${pageSize}
    OFFSET ${offset}
  `;

  const hasActiveFilters = Boolean(
    datas.length ||
    q ||
    status ||
    statusGeral ||
    statusPagamento ||
    statusAssinatura ||
    productId ||
    (periodPreset && periodPreset !== 'all')
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="page-title">Cotações</h1>
          <p className="muted mt-1 text-sm">
            {isCorretora
              ? 'Acompanhe as propostas e rascunhos de todos os vendedores da sua corretora.'
              : 'Acompanhe os rascunhos e propostas dos seus produtos e serviços.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <GerarLinkClienteButton
            products={productsList.map((p) => ({ id: p.id, name: p.name }))}
            buttonText="Gerar Link para Cliente"
          />
          {isCorretora && (
            <Link href="/portal/equipe" className="act act-secondary">
              Ver vendedores
            </Link>
          )}
          <Link href="/portal/cotacoes/nova" className="act act-primary">
            <Plus size={16} /> Nova cotação
          </Link>
        </div>
      </div>

      <RascunhosEmAndamento basePath="/portal/cotacoes/nova" productParam="product" />

      {/* Barra de Filtros Reativa e Inteligente */}
      <PortalCotacoesFilterSection
        products={productsList.map((p) => ({ id: p.id, name: p.name }))}
        statusLabels={statusLabel}
        pageSize={pageSize}
      />

      {/* Listagem */}
      <div className="rounded-[14px] border border-[var(--border)] bg-white">
        {cotacoes.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gray-100 text-gray-400">
              {hasActiveFilters ? <Search size={28} /> : <FileText size={28} />}
            </div>
            <h2 className="text-lg font-bold text-gray-900">
              {hasActiveFilters ? 'Nenhuma cotação encontrada' : 'Nenhuma cotação cadastrada'}
            </h2>
            <p className="muted mx-auto mt-2 max-w-md text-sm text-gray-500">
              {hasActiveFilters
                ? 'Tente ajustar ou limpar os filtros para encontrar o que procura.'
                : 'Crie a primeira cotação para registrar o cliente e iniciar o atendimento com a DuoLife.'}
            </p>
            {hasActiveFilters ? (
              <Link
                href="/portal/cotacoes"
                className="act act-primary mt-5"
              >
                Limpar todos os filtros
              </Link>
            ) : (
              <Link href="/portal/cotacoes/nova" className="act act-primary mt-5">
                Criar cotação
              </Link>
            )}
          </div>
        ) : (
          <>
            <div className={extras.length ? 'overflow-x-auto' : undefined}>
              <table className="table-cards w-full text-left text-sm">
                <thead className="text-xs text-[var(--text-secondary)]">
                  <tr>
                    <th className="border-b border-[var(--border)] px-2.5 py-3 font-medium">Cliente</th>
                    <th className="border-b border-[var(--border)] px-2.5 py-3 font-medium">Cobertura</th>
                    <th className="border-b border-[var(--border)] px-2.5 py-3 font-medium" aria-sort={!ordem ? 'ascending' : undefined}>Data da cotação{!ordem ? ' ↑' : ''}</th>
                    <th className="border-b border-[var(--border)] px-2.5 py-3 font-medium" aria-sort={ordem?.id === 'vigencia' ? 'ascending' : undefined}>Início de vigência{ordem?.id === 'vigencia' ? ' ↑' : ''}</th>
                    {extras.map((filtro) => (
                      <th key={filtro.id} className="border-b border-[var(--border)] px-2.5 py-3 font-medium" aria-sort={ordem?.id === filtro.id ? 'ascending' : undefined}>{filtro.rotulo}{ordem?.id === filtro.id ? ' ↑' : ''}</th>
                    ))}
                    <th className="border-b border-[var(--border)] px-2.5 py-3 font-medium">Situação</th>
                    <th className="border-b border-[var(--border)] px-2.5 py-3 font-medium text-right">Prêmio</th>
                    {isCorretora && <th className="border-b border-[var(--border)] px-2.5 py-3 font-medium">Corretor</th>}
                    <th className="border-b border-[var(--border)] px-2.5 py-3 font-medium text-right">Próximo passo</th>
                  </tr>
                </thead>
                <tbody>
                  {cotacoes.map((cotacao) => {
                    const clientData = cotacao.client_data || {};
                    const isContratoAssinado = [
                      'assinado',
                      'signed',
                      'pagamento_gerado',
                      'aprovada',
                      'emitida',
                      'ativa',
                      'active',
                    ].includes(String(cotacao.status || '').toLowerCase()) || Boolean(clientData.contratoPdf || clientData.signedFileUrl || clientData.assinadoEm);

                    const rawSignedPdf =
                      (clientData.contratoPdf as string | undefined) ||
                      (clientData.signedFileUrl as string | undefined) ||
                      (clientData.linkContrato as string | undefined);
                    const signedPdfUrl = (rawSignedPdf && !rawSignedPdf.includes('/verificar/'))
                      ? safeExternalUrl(rawSignedPdf)
                      : null;
                    const rawSignUrl = (clientData.signUrl as string | undefined) || (clientData.signUrlProponente as string | undefined);
                    const signUrl = rawSignUrl ? safeExternalUrl(rawSignUrl) : null;
                    const hasContrato = isContratoAssinado || Boolean(signedPdfUrl || signUrl || clientData.signUrlCorretora || clientData.contratoToken);

                    const matrixStatus = calculateMatrixStatus({
                      hasCotacao: true,
                      cotacaoStatus: cotacao.status,
                      hasSale: Boolean(cotacao.sale_id),
                      saleStatus: cotacao.sale_status,
                      expiryDate: cotacao.sale_expiry_date,
                      daysOverdue: cotacao.days_overdue,
                      isContractSigned: isContratoAssinado,
                      isFullyPaid: cotacao.is_fully_paid,
                      paymentStatus: cotacao.payment_order_status || (cotacao.is_fully_paid ? 'paid' : undefined),
                    });

                    const assinaturaInfo = getCotacaoAssinaturaInfo(cotacao.status, clientData, cotacao);
                    const status = statusDaCotacao(matrixStatus.ruleId, cotacao.status);
                    const apoioAssinatura = assinaturaInfo && assinaturaInfo.countLabel === '1/2' ? '1 de 2 assinou' : undefined;
                    const detalhe = `/portal/cotacoes/${cotacao.id}`;
                    const contratoUrl = signedPdfUrl || signUrl;
                    const linkBoleto = safeExternalUrl(clientData.linkBoleto as string | undefined);
                    const BTN = 'act act-secondary act-sm w-20';
                    const proximo =
                      cotacao.status === 'rascunho' ? <Link href={`/portal/cotacoes/nova?product=${encodeURIComponent(cotacao.product_id)}&cotacaoId=${cotacao.id}`} className={BTN}>Continuar</Link>
                      : status.passo === 'assinatura' && signUrl ? <CopiarLinkAssinaturaButton signUrl={signUrl} label="Copiar link" className={BTN} />
                      : status.passo === 'fatura' && linkBoleto ? <a href={linkBoleto} target="_blank" rel="noopener noreferrer" className={BTN}>Abrir fatura</a>
                      : status.passo === 'contrato' && hasContrato && contratoUrl ? <a href={contratoUrl} target="_blank" rel="noopener noreferrer" className={BTN}>Ver contrato</a>
                      : <Link href={detalhe} className={BTN}>Ver</Link>;
                    return (
                    <tr key={cotacao.id} className="hover:bg-[var(--bg)]">
                      <td data-label="Cliente" className="border-b border-[var(--border)] px-2.5 py-3 align-middle">
                        <Link href={detalhe} className="block font-medium text-[var(--text)] hover:underline">{cotacao.client_name}</Link>
                        <span className="block text-xs text-[var(--text-secondary)] tabular-nums">{formatarDocumento(cotacao.client_cpf_cnpj)}</span>
                      </td>
                      <td data-label="Cobertura" className="min-w-40 border-b border-[var(--border)] px-2.5 py-3 align-middle">
                        <span className="block">{coberturaCurta(cotacao.importancia_segurada) || '—'}</span>
                        <span className="block text-xs text-[var(--text-secondary)]">{cotacao.product_name}</span>
                      </td>
                      <td data-label="Data da cotação" className="border-b border-[var(--border)] px-2.5 py-3 align-middle whitespace-nowrap tabular-nums">{dataDeRegistro(cotacao.created_at)}</td>
                      <td data-label="Início de vigência" className="border-b border-[var(--border)] px-2.5 py-3 align-middle whitespace-nowrap tabular-nums">{formatDate(cotacao.inicio_vigencia)}</td>
                      {extras.map((filtro) => (
                        <td key={filtro.id} data-label={filtro.rotulo} className="border-b border-[var(--border)] px-2.5 py-3 align-middle whitespace-nowrap tabular-nums">{formatDate(cotacao[filtro.coluna])}</td>
                      ))}
                      <td data-label="Situação" className="border-b border-[var(--border)] px-2.5 py-3 align-middle"><StatusSelo status={status} apoio={apoioAssinatura} /></td>
                      <td data-label="Prêmio" className="border-b border-[var(--border)] px-2.5 py-3 align-middle whitespace-nowrap text-right tabular-nums">
                        <span className="block font-medium">{formatCurrency(cotacao.premio_final ?? cotacao.premio_calculado ?? (cotacao.client_data as any)?.valor ?? null)}</span>
                      </td>
                      {isCorretora && <td data-label="Corretor" className="border-b border-[var(--border)] px-2.5 py-3 align-middle">{cotacao.partner_name || 'Corretora'}</td>}
                      <td data-label="Próximo passo" className="border-b border-[var(--border)] px-2.5 py-3 align-middle text-right">{proximo}</td>
                    </tr>
                  );
                  })}
                </tbody>
              </table>
            </div>

            <PortalCotacoesPagination
              currentPage={safePage}
              totalPages={totalPages}
              totalRecords={totalRecords}
              pageSize={pageSize}
            />
          </>
        )}
      </div>
    </div>
  );
}
