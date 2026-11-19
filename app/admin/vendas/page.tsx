import Link from 'next/link';
import { redirect } from 'next/navigation';
import { FileText, Search, ExternalLink } from 'lucide-react';
import { verifyAdminAuth } from '@/lib/auth';
import { sql } from '@/lib/pg';
import { ensureSchema } from '@/lib/schema';
import { VendasFilterSection } from './_components/VendasFilterSection';
import { VendasPagination } from './_components/VendasPagination';
import { PeriodPreset, resolveDateRange, getPeriodLabel } from '@/lib/date-filters';
import { formatCurrency, formatDate, formatStatusLabel, formatPlanLabel, formatPolicyValidity, formatarDocumento } from '@/lib/format';
import { TableScrollContainer } from '@/components/ui/TableScrollContainer';
import { MatrixStatusBadge } from '@/components/common/MatrixStatusBadge';
import { calculateMatrixStatus, getSaleMatrixFilterSql } from '@/lib/status-matrix';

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
  created_at: string;
  client_name: string;
  product_name: string;
  partner_name: string;
  client_cpf_cnpj: string | null;
  client_data?: any;
  source?: string | null;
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

// Aliases para cobrir variações históricas (português/inglês) sem duplicar as opções na interface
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

export default async function AdminVendasPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await verifyAdminAuth();
  if (!user) redirect('/login');

  await ensureSchema();

  const params = searchParams ? await searchParams : {};
  const rawStatus = typeof params.status === 'string' ? params.status.toLowerCase().trim() : '';
  const statusGeral = typeof params.statusGeral === 'string' ? params.statusGeral.trim() : '';
  const statusPagamento = typeof params.statusPagamento === 'string' ? params.statusPagamento.trim() : '';
  const statusVariants = statusAliases[rawStatus] || (statusLabel[rawStatus] ? [rawStatus] : null);
  const status = statusLabel[rawStatus] ? rawStatus : (statusVariants ? statusVariants[0] : '');
  const q = (typeof params.q === 'string' ? params.q : '').trim().slice(0, 120);
  const productId = typeof params.productId === 'string' ? params.productId : '';
  const corretoraId = typeof params.corretoraId === 'string' ? params.corretoraId : '';
  const partnerId = typeof params.partnerId === 'string' ? params.partnerId : '';
  const isRenewal = typeof params.isRenewal === 'string' ? params.isRenewal : '';
  const rawPeriodPreset = typeof params.periodPreset === 'string' ? (params.periodPreset as PeriodPreset) : undefined;
  const startDate = typeof params.startDate === 'string' ? params.startDate : undefined;
  const endDate = typeof params.endDate === 'string' ? params.endDate : undefined;
  // Período padrão: se o usuário não definiu periodPreset e nem data customizada, assume '30d' (últimos 30 dias).
  // Se selecionou 'all', visualiza todas as apólices sem filtro de data.
  const periodPreset: PeriodPreset = rawPeriodPreset ?? (startDate || endDate ? 'custom' : '30d');
  const periodLabel = getPeriodLabel(periodPreset, startDate, endDate);
  const isFilteredPeriod = periodPreset !== 'all';
  const pageSize = [10, 25, 50, 100].includes(Number(params.pageSize)) ? Number(params.pageSize) : 25;
  const page = Math.max(1, Number(typeof params.page === 'string' ? params.page : '1') || 1);

  const conditions = [];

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
  if (corretoraId) {
    conditions.push(sql`(s.corretora_id = ${corretoraId} OR p.corretora_id = ${corretoraId})`);
  }
  if (partnerId) {
    conditions.push(sql`s.partner_id = ${partnerId}`);
  }
  if (isRenewal === 'true' || isRenewal === 'sim') {
    conditions.push(sql`(c.is_renewal = true OR c.client_data->>'isRenovacao' = 'Sim' OR (c.client_data->>'renovacao')::text = 'true')`);
  } else if (isRenewal === 'false' || isRenewal === 'nao') {
    conditions.push(sql`(c.is_renewal = false AND (c.client_data->>'isRenovacao' IS NULL OR c.client_data->>'isRenovacao' != 'Sim') AND ((c.client_data->>'renovacao')::text IS NULL OR (c.client_data->>'renovacao')::text != 'true'))`);
  }

  const { start, end } = resolveDateRange(periodPreset, startDate, endDate);
  if (start) conditions.push(sql`s.created_at >= ${start}::timestamptz`);
  if (end) conditions.push(sql`s.created_at <= ${end}::timestamptz`);

  if (q) {
    const textLike = `%${q.replace(/([\\%_])/g, '\\$1')}%`;
    const digitsOnly = q.replace(/\D/g, '');
    if (digitsOnly.length >= 3) {
      const digitsLike = `%${digitsOnly.replace(/([\\%_])/g, '\\$1')}%`;
      conditions.push(sql`(
        c.client_name ILIKE ${textLike}
        OR s.policy_number ILIKE ${textLike}
        OR p.razao_social ILIKE ${textLike}
        OR c.client_cpf_cnpj ILIKE ${textLike}
        OR regexp_replace(COALESCE(c.client_cpf_cnpj, ''), '\\D', '', 'g') ILIKE ${digitsLike}
        OR regexp_replace(COALESCE(s.policy_number, ''), '\\D', '', 'g') ILIKE ${digitsLike}
      )`);
    } else {
      conditions.push(sql`(
        c.client_name ILIKE ${textLike}
        OR s.policy_number ILIKE ${textLike}
        OR p.razao_social ILIKE ${textLike}
        OR c.client_cpf_cnpj ILIKE ${textLike}
      )`);
    }
  }

  const where = conditions.length
    ? conditions.reduce((acc, cond) => sql`${acc} AND ${cond}`)
    : sql`TRUE`;

  const [metricsResult, productsList, corretorasList, partnersList] = await Promise.all([
    sql<{ total_count: string; total_premios: string; total_comissoes: string }[]>`
      SELECT
        COUNT(*)::text as total_count,
        COALESCE(SUM(NULLIF(regexp_replace(s.premio_total::text, '[^0-9.]', '', 'g'), '')::numeric), 0)::text as total_premios,
        COALESCE(SUM(NULLIF(regexp_replace(s.commission_amount::text, '[^0-9.]', '', 'g'), '')::numeric), 0)::text as total_comissoes
      FROM sales s
      JOIN products pr ON pr.id = s.product_id
      JOIN cotacoes c ON c.id = s.cotacao_id
      LEFT JOIN partners p ON p.id = s.partner_id
      WHERE ${where}
    `,
    sql<{ id: string; name: string }[]>`
      SELECT id, name
      FROM products
      WHERE is_active = true
      ORDER BY name ASC
    `,
    sql<{ id: string; name: string; cnpj: string | null }[]>`
      SELECT id, COALESCE(NULLIF(TRIM(nome_fantasia), ''), NULLIF(TRIM(razao_social), ''), 'Corretora sem nome') AS name, cnpj
      FROM corretoras
      ORDER BY name ASC
    `,
    sql<{ id: string; name: string; corretoraId: string | null }[]>`
      SELECT id, COALESCE(NULLIF(TRIM(nome_fantasia), ''), NULLIF(TRIM(razao_social), ''), 'Vendedor sem nome') AS name, corretora_id AS "corretoraId"
      FROM partners
      WHERE status = 'active'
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
      COALESCE(s.metadata->>'source', 'duolife') AS source,
      s.issue_date,
      s.expiry_date,
      s.created_at,
      COALESCE(p.razao_social, 'Sem parceiro') AS partner_name,
      pr.name AS product_name,
      c.client_name,
      c.client_cpf_cnpj,
      c.client_data,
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
    JOIN products pr ON pr.id = s.product_id
    JOIN cotacoes c ON c.id = s.cotacao_id
    LEFT JOIN partners p ON p.id = s.partner_id
    WHERE ${where}
    ORDER BY s.created_at DESC
    LIMIT ${pageSize}
    OFFSET ${offset}
  `;

  const hasActiveFilters = Boolean(q || status || productId || corretoraId || partnerId || isRenewal || periodPreset !== '30d');

  return (
    <div className="space-y-6">
      {/* Header no Container Oficial admin-hero-card */}
      <section className="admin-hero-card">
        <div>
          <span className="admin-eyebrow">OPERAÇÃO DE VENDAS</span>
          <h1 className="admin-page-title">Vendas</h1>
          <p className="admin-page-copy">Todas as apólices emitidas na plataforma DuoLife.</p>
        </div>
      </section>

      {/* Cards de Métricas Grid Padronizado (Baseado nos filtros aplicados) */}
      <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="admin-metric-card">
          <div className="admin-metric-label">Total Vendas</div>
          <div className="admin-metric-value">{totalRecords}</div>
          <div className="admin-metric-hint">
            {isFilteredPeriod ? `apólices (${periodLabel.toLowerCase()})` : 'apólices acumuladas (todo o período)'}
          </div>
        </div>

        <div className="admin-metric-card">
          <div className="admin-metric-label">Volume Total</div>
          <div className="admin-metric-value">{formatCurrency(totalPremios)}</div>
          <div className="admin-metric-hint">
            {isFilteredPeriod ? `prêmio emitido (${periodLabel.toLowerCase()})` : 'prêmio emitido acumulado'}
          </div>
        </div>

        <div className="admin-metric-card tone-success">
          <div className="admin-metric-label">Comissões Geradas</div>
          <div className="admin-metric-value">{formatCurrency(totalComissoes)}</div>
          <div className="admin-metric-hint">
            {isFilteredPeriod ? `repasse parceiros (${periodLabel.toLowerCase()})` : 'repasse parceiros acumulado'}
          </div>
        </div>
      </section>

      {/* Barra de Filtros Reativa e Inteligente */}
      <VendasFilterSection
        products={(productsList || []).map((p) => ({ id: p.id, name: p.name || 'Sem nome' }))}
        corretoras={corretorasList || []}
        partners={partnersList || []}
        statusLabels={statusLabel}
        pageSize={pageSize}
      />

      {/* Tabela de Vendas Padronizada */}
      <div className="bg-white rounded-2xl border border-gray-200/80 shadow-xs overflow-hidden">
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
                ? 'Tente ajustar ou limpar os filtros para encontrar as vendas desejadas.'
                : 'As apólices emitidas na plataforma aparecerão nesta lista.'}
            </p>
            {hasActiveFilters && (
              <Link
                href="/admin/vendas"
                className="mt-5 gap-2 rounded-xl bg-primary px-4 py-2.5 min-h-[44px] sm:min-h-0 inline-flex items-center justify-center text-xs font-semibold text-white transition hover:bg-primary/90"
              >
                Limpar todos os filtros
              </Link>
            )}
          </div>
        ) : (
          <>
            <TableScrollContainer minWidth="880px">
              <table className="w-full min-w-[880px] text-left text-sm border-separate border-spacing-0">
                <thead className="table-sticky-head bg-gray-50/95 text-xs font-semibold uppercase tracking-wider text-gray-600">
                  <tr>
                    <th className="px-5 py-3.5 table-sticky-col-head rounded-tl-2xl">Cliente</th>
                    <th className="px-5 py-3.5 border-b border-gray-200 text-center">Situação / Status</th>
                    <th className="px-5 py-3.5 border-b border-gray-200">Plano</th>
                    <th className="px-5 py-3.5 border-b border-gray-200">Prêmio</th>
                    <th className="px-5 py-3.5 border-b border-gray-200">Comissão</th>
                    <th className="px-5 py-3.5 border-b border-gray-200">Vigência</th>
                    <th className="px-5 py-3.5 border-b border-gray-200 rounded-tr-2xl">Vendedor</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 bg-white">
                  {vendas.map((venda) => {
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

                    return (
                      <tr key={venda.id} className="group hover:bg-gray-50/75 transition-colors">
                        <td className="px-5 py-4 table-sticky-col-cell">
                          <Link
                            href={venda.cotacao_id ? `/admin/cotacoes/${venda.cotacao_id}?from=vendas` : `/admin/vendas/${venda.id}`}
                            className="font-semibold text-gray-900 hover:text-[#0e4a5a] hover:underline transition-colors inline-flex items-center gap-1.5 group/name"
                            title="Ver detalhes completos da venda, contrato e cobrança"
                          >
                            <span>{venda.client_name}</span>
                            <ExternalLink size={12} className="text-gray-400 opacity-0 group-hover/name:opacity-100 transition-opacity shrink-0" />
                          </Link>
                          {venda.client_cpf_cnpj && (
                            <div className="text-xs text-gray-500">{formatarDocumento(venda.client_cpf_cnpj)}</div>
                          )}
                        </td>
                        <td className="px-5 py-4 border-b border-gray-100 text-center">
                          <MatrixStatusBadge result={matrixStatus} variant="table-cell" />
                        </td>
                        <td className="px-5 py-4 border-b border-gray-100">
                          <span className="inline-flex items-center px-2.5 py-1 rounded-md text-xs font-bold bg-gray-100 text-gray-800 border border-gray-200">
                            {formatPlanLabel(venda.importancia_segurada, venda.client_data, venda.product_name)}
                          </span>
                        </td>
                        <td className="px-5 py-4 font-semibold text-gray-900 border-b border-gray-100">{formatCurrency(venda.premio_total)}</td>
                        <td className="px-5 py-4 text-gray-600 border-b border-gray-100">
                          <div className="font-semibold text-gray-900">{formatCurrency(venda.commission_amount)}</div>
                          {venda.commission_rate && (
                            <span className="text-xs text-gray-400">{Number(venda.commission_rate)}%</span>
                          )}
                        </td>
                        <td className="px-5 py-4 text-xs text-gray-500 border-b border-gray-100">
                          {formatPolicyValidity(venda.issue_date, venda.expiry_date)}
                        </td>
                        <td className="px-5 py-4 text-xs font-semibold text-gray-700 border-b border-gray-100">{venda.partner_name}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableScrollContainer>

            <VendasPagination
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
