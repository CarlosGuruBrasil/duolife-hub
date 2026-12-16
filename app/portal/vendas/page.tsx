import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Plus, RefreshCw, FileText, Search, ExternalLink } from 'lucide-react';
import { getPartnerAccessContext, verifyPartnerAuth } from '@/lib/auth';
import { canViewCommission } from '@/lib/commission-visibility';
import { sql } from '@/lib/pg';
import { ensureSchema } from '@/lib/schema';
import { PortalVendasFilterSection } from './_components/PortalVendasFilterSection';
import { PortalVendasPagination } from './_components/PortalVendasPagination';
import { PeriodPreset, resolveDateRange, getPeriodLabel } from '@/lib/date-filters';
import { formatCurrency, formatDate, formatStatusLabel, formatPlanLabel, formatarDocumento } from '@/lib/format';
import { StatusSelo } from '@/components/common/StatusSelo';
import { STATUS_UNICO, statusDaCotacao, coberturaCurta } from '@/lib/status-unico';
import { CopiarLinkAssinaturaButton } from '@/components/cotacao/CopiarLinkAssinaturaButton';
import { calculateMatrixStatus, getSaleMatrixFilterSql } from '@/lib/status-matrix';
import { dataDeRegistro } from '@/lib/vigencia';
import { filtrosDeData } from '@/lib/filtros-data';

export const dynamic = 'force-dynamic';

interface VendaRow {
  id: string;
  cotacao_id?: string;
  policy_number: string;
  importancia_segurada?: number | string | null;
  premio_total: number;
  commission_amount: number;
  commission_rate: number | null;
  status: string;
  issue_date: string | null;
  expiry_date: string | null;
  [data: `data_${string}`]: string | null | undefined;
  created_at: string;
  client_name: string;
  product_id: string;
  product_name: string;
  partner_name: string;
  client_cpf_cnpj: string | null;
  client_data?: any;
  days_overdue?: number | null;
  is_fully_paid?: boolean | null;
  payment_order_status?: string | null;
}

const statusLabel: Record<string, string> = {
  // Status do Cliente (Matriz Principal)
  vigente: 'Vigente / Renovado',
  'vigente / renovado': 'Vigente / Renovado',
  cancelado: 'Cancelado',
  expirado: 'Expirado',
  // Status da Venda (Legado)
  ativa: 'Ativa',
  cancelada: 'Cancelada',
  expirada: 'Expirada',
  suspensa: 'Suspensa',
};

const statusAliases: Record<string, string[]> = {
  ativa: ['ativa', 'active'],
  active: ['ativa', 'active'],
  cancelada: ['cancelada', 'cancelled'],
  cancelled: ['cancelada', 'cancelled'],
  expirada: ['expirada', 'expired'],
  expired: ['expirada', 'expired'],
  suspensa: ['suspensa', 'suspended'],
  suspended: ['suspensa', 'suspended'],
};

const statusColor: Record<string, string> = {
  ativa: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  active: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  cancelada: 'bg-rose-50 text-rose-700 border-rose-200',
  cancelled: 'bg-rose-50 text-rose-700 border-rose-200',
  expirada: 'bg-amber-50 text-amber-800 border-amber-200',
  expired: 'bg-amber-50 text-amber-800 border-amber-200',
  suspensa: 'bg-slate-100 text-slate-700 border-slate-200',
  suspended: 'bg-slate-100 text-slate-700 border-slate-200',
};

export default async function PortalVendasPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await verifyPartnerAuth();
  if (!user) redirect('/login');
  const access = await getPartnerAccessContext(user);
  if (!access) redirect('/login');

  await ensureSchema();

  const isCorretora = Boolean(access.isCorretoraUser && access.corretoraId);
  const podeVerComissao = canViewCommission(access);

  const params = searchParams ? await searchParams : {};
  const rawStatus = typeof params.status === 'string' ? params.status.toLowerCase().trim() : '';
  const statusGeral = typeof params.statusGeral === 'string' ? params.statusGeral.trim() : '';
  const statusPagamento = typeof params.statusPagamento === 'string' ? params.statusPagamento.trim() : '';
  const statusVariants = statusAliases[rawStatus] || (statusLabel[rawStatus] ? [rawStatus] : null);
  const status = statusLabel[rawStatus] ? rawStatus : (statusVariants ? statusVariants[0] : '');
  const q = (typeof params.q === 'string' ? params.q : '').trim().slice(0, 120);
  const productId = typeof params.productId === 'string' ? params.productId : '';
  const rawPeriodPreset = typeof params.periodPreset === 'string' ? (params.periodPreset as PeriodPreset) : undefined;
  const startDate = typeof params.startDate === 'string' ? params.startDate : undefined;
  const endDate = typeof params.endDate === 'string' ? params.endDate : undefined;
  const periodPreset: PeriodPreset = rawPeriodPreset ?? (startDate || endDate ? 'custom' : '30d');
  const periodLabel = getPeriodLabel(periodPreset, startDate, endDate);
  const isFilteredPeriod = periodPreset !== 'all';
  const pageSize = [10, 25, 50, 100].includes(Number(params.pageSize)) ? Number(params.pageSize) : 25;
  const page = Math.max(1, Number(typeof params.page === 'string' ? params.page : '1') || 1);

  // Cláusulas de controle de acesso do parceiro/corretora
  const conditions = [];

  if (isCorretora) {
    conditions.push(sql`s.corretora_id = ${access.corretoraId}`);
  } else if (access.visibleUserIds === null) {
    conditions.push(sql`s.partner_id = ${access.partnerId}`);
  } else if (access.visibleUserIds.length > 0) {
    conditions.push(sql`(s.partner_id = ${access.partnerId} AND c.partner_user_id IN ${sql(access.visibleUserIds)})`);
  } else {
    conditions.push(sql`1 = 0`);
  }

  // Filtros dinâmicos
  if (['vigente', 'vigente / renovado'].includes(rawStatus)) {
    conditions.push(sql`s.status = 'ativa' AND s.expiry_date >= CURRENT_DATE`);
  } else if (rawStatus === 'cancelado') {
    conditions.push(sql`s.status = 'cancelada'`);
  } else if (rawStatus === 'expirado') {
    conditions.push(sql`(s.status = 'expirada' OR s.expiry_date < CURRENT_DATE)`);
  } else if (statusVariants && statusVariants.length > 0) {
    conditions.push(sql`s.status = ANY(${statusVariants})`);
  }

  // Filtros da Matriz de Status (Status Geral e Status de Pagamento)
  if (statusGeral || statusPagamento) {
    const matrixClauses = getSaleMatrixFilterSql(statusGeral, statusPagamento, 's', 'c');
    for (const clause of matrixClauses) {
      conditions.push(sql.unsafe(clause));
    }
  }

  if (productId) {
    conditions.push(sql`s.product_id = ${productId}`);
  }

  const { start, end } = resolveDateRange(periodPreset, startDate, endDate);
  if (start) conditions.push(sql`s.created_at >= ${start}::timestamptz`);
  if (end) conditions.push(sql`s.created_at <= ${end}::timestamptz`);

  const datas = filtrosDeData((chave) => params[chave]);
  for (const filtro of datas) conditions.push(sql`${sql.unsafe(filtro.sql('vendas'))} IS NOT NULL`);
  const ordem = datas.at(-1);
  const ordenarPor = sql.unsafe(ordem ? ordem.coluna : 's.created_at');
  const extras = datas.filter((filtro) => filtro.id !== 'vigencia' && filtro.id !== 'fim');

  if (q) {
    const textLike = `%${q.replace(/([\\%_])/g, '\\$1')}%`;
    const digitsOnly = q.replace(/\D/g, '');
    if (digitsOnly.length >= 3) {
      const digitsLike = `%${digitsOnly.replace(/([\\%_])/g, '\\$1')}%`;
      conditions.push(sql`(
        c.client_name ILIKE ${textLike}
        OR s.policy_number ILIKE ${textLike}
        OR c.client_cpf_cnpj ILIKE ${textLike}
        OR regexp_replace(COALESCE(c.client_cpf_cnpj, ''), '\\D', '', 'g') ILIKE ${digitsLike}
        OR regexp_replace(COALESCE(s.policy_number, ''), '\\D', '', 'g') ILIKE ${digitsLike}
      )`);
    } else {
      conditions.push(sql`(
        c.client_name ILIKE ${textLike}
        OR s.policy_number ILIKE ${textLike}
        OR c.client_cpf_cnpj ILIKE ${textLike}
      )`);
    }
  }

  const where = conditions.length > 0
    ? conditions.reduce((acc, cond) => sql`${acc} AND ${cond}`)
    : sql`TRUE`;

  const [metricsResult, productsList] = await Promise.all([
    sql<{ total_count: string; total_premios: string; total_comissoes: string }[]>`
      SELECT
        COUNT(*)::text as total_count,
        COALESCE(SUM(NULLIF(regexp_replace(s.premio_total::text, '[^0-9.]', '', 'g'), '')::numeric), 0)::text as total_premios,
        COALESCE(SUM(NULLIF(regexp_replace(s.commission_amount::text, '[^0-9.]', '', 'g'), '')::numeric), 0)::text as total_comissoes
      FROM sales s
      JOIN products p ON p.id = s.product_id
      JOIN cotacoes c ON c.id = s.cotacao_id
      LEFT JOIN partners pt ON pt.id = s.partner_id
      WHERE ${where}
    `,
    sql<{ id: string; name: string }[]>`
      SELECT id, name
      FROM products
      WHERE is_active = true
      ORDER BY name ASC
    `,
  ]);

  const totalRecords = Number(metricsResult[0]?.total_count || 0);
  const totalPremios = Number(metricsResult[0]?.total_premios || 0);
  const totalComissoes = Number(metricsResult[0]?.total_comissoes || 0);

  const totalPages = Math.ceil(totalRecords / pageSize);
  const safePage = Math.min(page, Math.max(1, totalPages));
  const offset = (safePage - 1) * pageSize;

  const vendas = await sql<VendaRow[]>`
    SELECT
      s.id,
      s.cotacao_id,
      s.policy_number,
      COALESCE(s.importancia_segurada, c.importancia_segurada) AS importancia_segurada,
      s.premio_total,
      s.commission_rate,
      s.commission_amount,
      s.status,
      s.issue_date,
      s.expiry_date,
      s.created_at,
      ${sql.unsafe(datas.map((filtro) => `${filtro.sql('vendas')} AS ${filtro.coluna},`).join(' '))}
      s.product_id,
      p.name AS product_name,
      c.client_name,
      c.client_cpf_cnpj,
      c.client_data,
      pt.razao_social AS partner_name,
      COALESCE(
        (
          SELECT CASE
            -- Se existem parcelas cadastradas em payment_installments:
            -- Só existe atraso se houver alguma parcela NÃO PAGA cujo vencimento seja anterior a hoje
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
          WHERE pi.cotacao_id = s.cotacao_id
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
            -- Se a ordem está totalmente paga/confirmada: 0 atraso
            WHEN LOWER(COALESCE(po.status, '')) IN ('paid', 'received', 'confirmed', 'received_in_cash') THEN 0
            -- Se a ordem é partially_paid (1ª parcela paga e as demais a vencer): 0 atraso da ordem mãe
            WHEN LOWER(COALESCE(po.status, '')) = 'partially_paid' THEN 0
            -- Ordem vencida: calcula atraso a partir do vencimento
            WHEN LOWER(COALESCE(po.status, '')) IN ('pending', 'overdue') AND po.due_date < CURRENT_DATE THEN GREATEST(0, (CURRENT_DATE - po.due_date)::int)
            -- Se a apólice já foi emitida e está ativa na tabela sales, a parcela inicial já foi quitada
            WHEN s.status = 'ativa' THEN 0
            ELSE 0
          END
          FROM payment_orders po
          WHERE po.cotacao_id = s.cotacao_id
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
          WHERE pi.cotacao_id = s.cotacao_id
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
          WHERE po.cotacao_id = s.cotacao_id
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
        WHERE po.cotacao_id = s.cotacao_id
        ORDER BY po.created_at DESC
        LIMIT 1
      ) AS payment_order_status
    FROM sales s
    JOIN products p ON p.id = s.product_id
    JOIN cotacoes c ON c.id = s.cotacao_id
    LEFT JOIN partners pt ON pt.id = s.partner_id
    WHERE ${where}
    ORDER BY ${ordenarPor} ASC, s.created_at ASC
    LIMIT ${pageSize}
    OFFSET ${offset}
  `;

  const hasActiveFilters = Boolean(datas.length || q || status || productId || periodPreset !== '30d');

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="page-title">Vendas</h1>
          <p className="muted mt-1 text-sm">
            {isCorretora
              ? 'Apólices emitidas e volume gerado por toda a equipe da sua corretora.'
              : 'Apólices emitidas e volume gerado pela sua carteira.'}
          </p>
        </div>
        <div className="flex items-center gap-3">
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

      {/* Cards de Métricas Reativos (calculados sobre os filtros atuais) */}
      <div className={`grid gap-4 ${podeVerComissao ? 'md:grid-cols-3' : 'md:grid-cols-2'}`}>
        <div className="card bg-white border border-gray-200 shadow-2xs">
          <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">Apólices</div>
          <div className="mt-2 text-2xl font-black text-[var(--primary)]">{totalRecords}</div>
          <div className="mt-1 text-xs text-gray-400">
            {isFilteredPeriod ? `apólices (${periodLabel.toLowerCase()})` : 'acumulado total'}
          </div>
        </div>
        <div className="card bg-white border border-gray-200 shadow-2xs">
          <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">Volume em Prêmios</div>
          <div className="mt-2 text-2xl font-black text-[var(--primary)]">{formatCurrency(totalPremios)}</div>
          <div className="mt-1 text-xs text-gray-400">
            {isFilteredPeriod ? `emitido (${periodLabel.toLowerCase()})` : 'acumulado total'}
          </div>
        </div>
        {podeVerComissao && (
          <div className="card bg-white border border-gray-200 shadow-2xs">
            <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">Comissões Geradas</div>
            <div className="mt-2 text-2xl font-black text-emerald-700">{formatCurrency(totalComissoes)}</div>
            <div className="mt-1 text-xs text-emerald-600/80">
              {isFilteredPeriod ? `repasse (${periodLabel.toLowerCase()})` : 'acumulado total'}
            </div>
          </div>
        )}
      </div>

      {/* Barra de Filtros Reativa e Inteligente */}
      <PortalVendasFilterSection
        products={productsList.map((p) => ({ id: p.id, name: p.name }))}
        statusLabels={statusLabel}
        pageSize={pageSize}
      />

      {/* Tabela de Vendas */}
      <div className="rounded-[14px] border border-[var(--border)] bg-white">
        {vendas.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gray-100 text-gray-400">
              {hasActiveFilters ? <Search size={28} /> : <FileText size={28} />}
            </div>
            <h2 className="text-lg font-bold text-gray-900">
              {hasActiveFilters ? 'Nenhuma venda encontrada' : 'Nenhuma venda registrada'}
            </h2>
            <p className="muted mx-auto mt-2 max-w-md text-sm text-gray-500">
              {hasActiveFilters
                ? 'Tente ajustar ou limpar os filtros para encontrar o que procura.'
                : (podeVerComissao ? 'As vendas emitidas pela DuoLife aparecerão aqui com apólice, prêmio e comissão.' : 'As vendas emitidas pela DuoLife aparecerão aqui com apólice e prêmio.')}
            </p>
            {hasActiveFilters && (
              <Link
                href="/portal/vendas"
                className="act act-primary mt-5"
              >
                Limpar todos os filtros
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
                    <th className="border-b border-[var(--border)] px-2.5 py-3 font-medium" aria-sort={!ordem ? 'ascending' : undefined}>Data da venda{!ordem ? ' ↑' : ''}</th>
                    <th className="border-b border-[var(--border)] px-2.5 py-3 font-medium" aria-sort={ordem?.id === 'vigencia' ? 'ascending' : undefined}>Início de vigência{ordem?.id === 'vigencia' ? ' ↑' : ''}</th>
                    <th className="border-b border-[var(--border)] px-2.5 py-3 font-medium" aria-sort={ordem?.id === 'fim' ? 'ascending' : undefined}>Fim de vigência{ordem?.id === 'fim' ? ' ↑' : ''}</th>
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
                  {vendas.map((venda) => {
                    const expiryDays = Math.round(
                      (new Date(venda.expiry_date + 'T00:00:00').getTime() - Date.now()) /
                        (1000 * 60 * 60 * 24)
                    );
                    const isExpiringSoon = venda.status === 'ativa' && expiryDays <= 60;

                    const matrixStatus = calculateMatrixStatus({
                      hasSale: true,
                      saleStatus: venda.status,
                      expiryDate: venda.expiry_date,
                      daysOverdue: venda.days_overdue,
                      isFullyPaid: venda.is_fully_paid,
                      paymentStatus: venda.payment_order_status || (venda.is_fully_paid ? 'paid' : undefined),
                      hasCotacao: Boolean(venda.cotacao_id),
                      cotacaoStatus: 'emitida',
                    });
                    const detalhe = venda.cotacao_id ? `/portal/cotacoes/${venda.cotacao_id}?from=vendas` : `/portal/vendas/${venda.id}`;
                    return (
                    <tr key={venda.id} className="hover:bg-[var(--bg)]">
                      <td data-label="Cliente" className="border-b border-[var(--border)] px-2.5 py-3 align-middle">
                        <Link href={detalhe} className="block font-medium text-[var(--text)] hover:underline">{venda.client_name}</Link>
                        {venda.client_cpf_cnpj && <span className="block text-xs text-[var(--text-secondary)] tabular-nums">{formatarDocumento(venda.client_cpf_cnpj)}</span>}
                      </td>
                      <td data-label="Cobertura" className="min-w-40 border-b border-[var(--border)] px-2.5 py-3 align-middle">
                        <span className="block">{coberturaCurta(venda.importancia_segurada) || formatPlanLabel(venda.importancia_segurada, venda.client_data, venda.product_name)}</span>
                      </td>
                      <td data-label="Data da venda" className="border-b border-[var(--border)] px-2.5 py-3 align-middle whitespace-nowrap tabular-nums">{dataDeRegistro(venda.created_at)}</td>
                      <td data-label="Início de vigência" className="border-b border-[var(--border)] px-2.5 py-3 align-middle whitespace-nowrap tabular-nums">{formatDate(venda.issue_date)}</td>
                      <td data-label="Fim de vigência" className="border-b border-[var(--border)] px-2.5 py-3 align-middle whitespace-nowrap tabular-nums">{formatDate(venda.expiry_date)}</td>
                      {extras.map((filtro) => (
                        <td key={filtro.id} data-label={filtro.rotulo} className="border-b border-[var(--border)] px-2.5 py-3 align-middle whitespace-nowrap tabular-nums">{formatDate(venda[filtro.coluna])}</td>
                      ))}
                      <td data-label="Situação" className="border-b border-[var(--border)] px-2.5 py-3 align-middle"><StatusSelo status={STATUS_UNICO[matrixStatus.ruleId]} apoio={isExpiringSoon ? (expiryDays <= 0 ? 'vence hoje' : `vence em ${expiryDays} dias`) : undefined} /></td>
                      <td data-label="Prêmio" className="border-b border-[var(--border)] px-2.5 py-3 align-middle whitespace-nowrap text-right tabular-nums">
                        <span className="block font-medium">{formatCurrency(venda.premio_total)}</span>
                        {podeVerComissao && <span className="block text-xs text-[var(--text-secondary)]">comissão {formatCurrency(venda.commission_amount)}{venda.commission_rate ? ` (${Number(venda.commission_rate)}%)` : ''}</span>}
                      </td>
                      {isCorretora && <td data-label="Corretor" className="border-b border-[var(--border)] px-2.5 py-3 align-middle">{venda.partner_name || 'Corretora'}</td>}
                      <td data-label="Próximo passo" className="border-b border-[var(--border)] px-2.5 py-3 align-middle text-right">
                        {isExpiringSoon ? (
                          <Link
                            href={`/portal/cotacoes/nova?product=${encodeURIComponent(venda.product_id)}&cpf=${encodeURIComponent((venda.client_cpf_cnpj || '').replace(/\D/g, ''))}&renovacao=true&origemSaleId=${encodeURIComponent(venda.id)}`}
                            className="act act-primary act-sm w-20"
                            title={`Apólice expira em ${expiryDays} dias`}
                          >
                            Renovar
                          </Link>
                        ) : (
                          <Link href={detalhe} className="act act-secondary act-sm w-20">Ver</Link>
                        )}
                      </td>
                    </tr>
                  );
                  })}
                </tbody>
              </table>
            </div>

            <PortalVendasPagination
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
