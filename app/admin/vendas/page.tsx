import Link from 'next/link';
import TransferirParceiroCotacaoButton from '@/components/modals/TransferirParceiroCotacaoButton';
import { linksDaCotacao } from '@/lib/links-cotacao';
import { redirect } from 'next/navigation';
import { FileText, Search, ExternalLink } from 'lucide-react';
import { verifyAdminAuth } from '@/lib/auth';
import { sql } from '@/lib/pg';
import { ensureSchema } from '@/lib/schema';
import { VendasFilterSection } from './_components/VendasFilterSection';
import { VendasPagination } from './_components/VendasPagination';
import { PeriodPreset, resolveDateRange, getPeriodLabel } from '@/lib/date-filters';
import { formatCurrency, formatDate, formatStatusLabel, formatPlanLabel, formatarDocumento } from '@/lib/format';
import { StatusSelo } from '@/components/common/StatusSelo';
import { STATUS_UNICO, statusDaCotacao } from '@/lib/status-unico';
import { CopiarLinkAssinaturaButton } from '@/components/cotacao/CopiarLinkAssinaturaButton';
import { calculateMatrixStatus, getSaleMatrixFilterSql } from '@/lib/status-matrix';
import { dataDeRegistro } from '@/lib/vigencia';
import { filtrosDeData } from '@/lib/filtros-data';

export const dynamic = 'force-dynamic';

interface VendaRow {
  id: string;
  partner_id: string | null;
  partner_status: string | null;
  partner_user_name: string | null;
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
  product_name: string;
  partner_name: string;
  client_cpf_cnpj: string | null;
  client_data?: any;
  source?: string | null;
  days_overdue?: number | null;
  is_fully_paid?: boolean | null;
  payment_order_status?: string | null;
  split_status?: 'aplicado' | 'revisao' | null;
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

  const datas = filtrosDeData((chave) => params[chave]);
  for (const filtro of datas) conditions.push(sql`${sql.unsafe(filtro.sql('vendas'))} IS NOT NULL`);
  const extras = datas.filter((filtro) => filtro.id !== 'vigencia' && filtro.id !== 'fim');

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
      s.partner_id,
      p.status AS partner_status,
      pu.name AS partner_user_name,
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
      ${sql.unsafe(datas.map((filtro) => `${filtro.sql('vendas')} AS ${filtro.coluna},`).join(' '))}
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
      ) AS payment_order_status,
      (
        SELECT CASE
          WHEN bool_or(l.status = 'aplicado') THEN 'aplicado'
          WHEN bool_or(l.status = 'pendente_revisao' AND l.resolved_at IS NULL) THEN 'revisao'
          ELSE NULL
        END
        FROM asaas_split_log l
        WHERE l.cotacao_id = s.cotacao_id
      ) AS split_status
    FROM sales s
    JOIN products pr ON pr.id = s.product_id
    JOIN cotacoes c ON c.id = s.cotacao_id
    LEFT JOIN partners p ON p.id = s.partner_id
    LEFT JOIN partner_users pu ON pu.id = c.partner_user_id
    WHERE ${where}
    ORDER BY s.created_at DESC
    LIMIT ${pageSize}
    OFFSET ${offset}
  `;

  const hasActiveFilters = Boolean(datas.length || q || status || productId || corretoraId || partnerId || isRenewal || periodPreset !== '30d');

  return (
    <div className="space-y-6">
      {/* Header no Container Oficial admin-hero-card */}
      <section className="admin-hero-card">
        <div>
          <h1 className="admin-page-title">Vendas</h1>
          <p className="mt-1 text-sm font-semibold text-slate-600" data-testid="vendas-periodo">
            Período dos totais: {periodLabel}
            {start || end
              ? ` (${start ? formatDate(start) : 'início'} a ${end ? formatDate(end) : 'hoje'})`
              : ' (todas as vendas desde o início)'}
            {' · '}os cards seguem os filtros abaixo
          </p>
        </div>
      </section>

      {/* Cards de Métricas Grid Padronizado (Baseado nos filtros aplicados) */}
      <section className="resumo-compacto grid grid-cols-1 sm:grid-cols-3 gap-4">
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
                ? 'Tente ajustar ou limpar os filtros para encontrar as vendas desejadas.'
                : 'As apólices emitidas na plataforma aparecerão nesta lista.'}
            </p>
            {hasActiveFilters && (
              <Link
                href="/admin/vendas"
                className="act act-primary mt-5"
              >
                Limpar todos os filtros
              </Link>
            )}
          </div>
        ) : (
          <>
            <div className={extras.length ? 'overflow-x-auto' : undefined}>
              <table className="table-cards-grade w-full text-left text-sm">
                <thead className="text-xs text-[var(--text-secondary)]">
                  <tr>
                    <th className="border-b border-[var(--border)] px-2.5 py-3 font-medium">Cliente</th>
                    <th className="border-b border-[var(--border)] px-2.5 py-3 font-medium">Plano</th>
                    <th className="border-b border-[var(--border)] px-2.5 py-3 font-medium" aria-sort="descending">Data da venda ↓</th>
                    <th className="border-b border-[var(--border)] px-2.5 py-3 font-medium">Vigência</th>
                    {extras.map((filtro) => (
                      <th key={filtro.id} className="border-b border-[var(--border)] px-2.5 py-3 font-medium">{filtro.rotulo}</th>
                    ))}
                    <th className="border-b border-[var(--border)] px-2.5 py-3 font-medium text-right">Prêmio</th>
                    <th className="border-b border-[var(--border)] px-2.5 py-3 font-medium text-right">Parceiro e ações</th>
                  </tr>
                </thead>
                <tbody>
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
                    const documentos = linksDaCotacao(venda.client_data);
                    const detalhe = venda.cotacao_id ? `/admin/cotacoes/${venda.cotacao_id}?from=vendas` : `/admin/vendas/${venda.id}`;
                    return (
                    <tr key={venda.id} className="hover:bg-[var(--bg)]">
                      <td data-label="Cliente" className="min-w-48 border-b border-[var(--border)] px-2.5 py-3 align-middle">
                        <span className="flex w-full flex-wrap items-center justify-between gap-2">
                          <Link href={detalhe} className="font-medium text-[var(--text)] hover:underline">{venda.client_name}</Link>
                          <StatusSelo status={STATUS_UNICO[matrixStatus.ruleId]} apoio={undefined} />
                        </span>
                        {venda.client_cpf_cnpj && <span className="block text-xs text-[var(--text-secondary)] tabular-nums">{formatarDocumento(venda.client_cpf_cnpj)}</span>}
                      </td>
                      <td data-label="Plano" className="border-b border-[var(--border)] px-2.5 py-3 align-middle">
                        <span className="block">{formatPlanLabel(venda.importancia_segurada, venda.client_data)}</span>
                      </td>
                      <td data-label="Data da venda" className="border-b border-[var(--border)] px-2.5 py-3 align-middle whitespace-nowrap tabular-nums">{dataDeRegistro(venda.created_at)}</td>
                      <td data-label="Vigência" className="border-b border-[var(--border)] px-2.5 py-3 align-middle whitespace-nowrap tabular-nums">
                        <span className="block"><span className="mr-2 inline-block w-10 text-xs text-[var(--text-secondary)]">Início</span>{formatDate(venda.issue_date)}</span>
                        <span className="block"><span className="mr-2 inline-block w-10 text-xs text-[var(--text-secondary)]">Fim</span>{formatDate(venda.expiry_date)}</span>
                      </td>
                      {extras.map((filtro) => (
                        <td key={filtro.id} data-label={filtro.rotulo} className="border-b border-[var(--border)] px-2.5 py-3 align-middle whitespace-nowrap tabular-nums">{formatDate(venda[filtro.coluna])}</td>
                      ))}
                      <td data-label="Prêmio" className="border-b border-[var(--border)] px-2.5 py-3 align-middle whitespace-nowrap text-right tabular-nums">
                        <span className="block font-medium">{formatCurrency(venda.premio_total)}</span>
                        {venda.split_status === 'aplicado' ? (
                          <span className="selo selo-sucesso mt-1" title="A cobrança foi emitida com divisão (split) no Asaas">Com split</span>
                        ) : venda.split_status === 'revisao' ? (
                          <span className="selo selo-atencao mt-1" title="O split não saiu como planejado: acerte o repasse manualmente (Sistema › Split › Revisão)">Split em revisão</span>
                        ) : (
                          <span className="selo selo-neutro mt-1" title="Cobrança emitida sem split">Sem split</span>
                        )}
                      </td>
                      <td data-label="Ações" className="border-b border-[var(--border)] px-2.5 py-3 align-middle text-right">
                        <div className="acoes-registro">
                          <span className="quem-fechou">{venda.partner_name || 'DuoLife'}</span>
                          {documentos.contrato && <a href={documentos.contrato} target="_blank" rel="noopener noreferrer" className="act act-secondary act-sm">Contrato</a>}
                          {documentos.boleto && <a href={documentos.boleto} target="_blank" rel="noopener noreferrer" className="act act-secondary act-sm">Boleto</a>}
                          {venda.cotacao_id && venda.partner_id && (
                            <TransferirParceiroCotacaoButton
                              cotacaoId={venda.cotacao_id}
                              cotacaoTitle={`Venda ${venda.policy_number || venda.cotacao_id.slice(0, 8)} · ${venda.client_name}`}
                              currentPartner={{ id: venda.partner_id, name: venda.partner_name, userName: venda.partner_user_name, isActive: venda.partner_status === 'active' }}
                              variant="outline"
                              size="sm"
                              className="act act-secondary act-sm"
                            />
                          )}
                          <Link href={detalhe} className="act act-secondary act-sm">Ver detalhes</Link>
                        </div>
                      </td>
                    </tr>
                  );
                  })}
                </tbody>
              </table>
            </div>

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
