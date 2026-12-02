import Link from 'next/link';
import { redirect } from 'next/navigation';
import { verifyAdminAuth } from '@/lib/auth';
import { ensureSchema } from '@/lib/schema';
import { getAdminReportData, getRecentMonthOptions } from '@/lib/admin-reporting';
import { formatStatusLabel } from '@/lib/format';
import AdminPeriodFilterBar from '../_components/AdminPeriodFilterBar';

function formatCurrency(value: number) {
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatDateTime(value: string) {
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(new Date(value));
}

export default async function AdminRelatoriosPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await verifyAdminAuth();
  if (!user) redirect('/login');

  await ensureSchema();

  const params = searchParams ? await searchParams : {};
  const monthParam = typeof params.month === 'string' ? params.month : undefined;
  const startParam = typeof params.start === 'string' ? params.start : undefined;
  const endParam = typeof params.end === 'string' ? params.end : undefined;

  const [data, monthOptions] = await Promise.all([
    getAdminReportData(monthParam, startParam, endParam),
    Promise.resolve(getRecentMonthOptions(24)),
  ]);

  return (
    <div className="space-y-6 font-sans">
      <section className="admin-hero-card">
        <div>
          <span className="admin-eyebrow">RELATÓRIOS & DESEMPENHO</span>
          <h1 className="admin-page-title">Indicadores detalhados</h1>
          <p className="admin-page-copy">
            Consolidação de produção, financeiro, cobrança e integrações para {data.period.label}.
          </p>
        </div>
      </section>

      {/* Bar de Filtros Escalável de Período */}
      <AdminPeriodFilterBar
        currentMonthKey={data.period.monthKey}
        monthOptions={monthOptions}
        baseUrl="/admin/relatorios"
      />

      <section className="grid gap-6 xl:grid-cols-[1.1fr_0.9fr]">
        <div className="card no-hover">
          <div className="admin-section-header">
            <div>
              <h2 className="admin-section-title">Cotações por status</h2>
              <p className="admin-section-copy">Distribuição da produção e do volume financeiro por etapa.</p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="table-cards w-full text-left text-sm">
              <thead className="table-head">
                <tr>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  <th className="px-4 py-3 font-semibold">Qtde.</th>
                  <th className="px-4 py-3 font-semibold">Prêmio estimado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {data.quoteStatuses.map((row) => (
                  <tr key={row.status} className="table-row">
                    <td data-label="Status" className="px-4 py-3 font-semibold">{formatStatusLabel(row.status)}</td>
                    <td data-label="Qtde." className="px-4 py-3 text-gray-600">{row.count}</td>
                    <td data-label="Prêmio estimado" className="px-4 py-3 text-gray-600">{formatCurrency(row.premioTotal)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="card no-hover">
          <div className="admin-section-header">
            <div>
              <h2 className="admin-section-title">Cobrança e recebimento</h2>
              <p className="admin-section-copy">Ordens financeiras abertas no período.</p>
            </div>
          </div>
          <div className="space-y-3">
            {data.paymentStatuses.map((row) => (
              <div key={row.status} className="admin-inline-stat">
                <div>
                  <div className="admin-inline-stat-label">{formatStatusLabel(row.status)}</div>
                  <div className="admin-inline-stat-copy">{row.ordersCount} ordens</div>
                </div>
                <div className="text-right">
                  <div className="admin-inline-stat-value">{formatCurrency(row.amountTotal)}</div>
                  <div className="admin-inline-stat-copy">{formatCurrency(row.paidAmount)} recebidos</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="card no-hover">
        <div className="admin-section-header">
          <div>
            <h2 className="admin-section-title">Parceiros e performance</h2>
            <p className="admin-section-copy">Produção, recebimentos e comissões por parceiro.</p>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="table-cards w-full text-left text-sm">
            <thead className="table-head">
              <tr>
                <th className="px-4 py-3 font-semibold">Parceiro</th>
                <th className="px-4 py-3 font-semibold">Cotações</th>
                <th className="px-4 py-3 font-semibold">Vendas</th>
                <th className="px-4 py-3 font-semibold">Prêmio</th>
                <th className="px-4 py-3 font-semibold">Recebido</th>
                <th className="px-4 py-3 font-semibold">Comissão pendente</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {data.partnerRows.map((row) => (
                <tr key={`${row.partnerId || 'direct'}-${row.partnerName}`} className="table-row">
                  <td data-label="Parceiro" className="px-4 py-3 font-semibold">{row.partnerName}</td>
                  <td data-label="Cotações" className="px-4 py-3 text-gray-600">{row.quotesCount}</td>
                  <td data-label="Vendas" className="px-4 py-3 text-gray-600">{row.salesCount}</td>
                  <td data-label="Prêmio" className="px-4 py-3 text-gray-600">{formatCurrency(row.premiumTotal)}</td>
                  <td data-label="Recebido" className="px-4 py-3 text-gray-600">{formatCurrency(row.paidAmount)}</td>
                  <td data-label="Comissão pendente" className="px-4 py-3 text-gray-600">{formatCurrency(row.pendingCommission)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="grid gap-6 xl:grid-cols-[0.95fr_1.05fr]">
        <div className="card no-hover">
          <div className="admin-section-header">
            <div>
              <h2 className="admin-section-title">Pendências financeiras</h2>
              <p className="admin-section-copy">Casos que exigem cobrança ativa ou revisão operacional.</p>
            </div>
          </div>
          <div className="space-y-3">
            {data.overduePayments.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[var(--border)] p-5 text-sm text-[var(--text-secondary)]">
                Nenhuma pendência crítica encontrada neste momento.
              </div>
            ) : (
              data.overduePayments.map((row) => (
                <div key={`${row.clientName}-${row.dueDate || row.status}`} className="admin-inline-stat">
                  <div>
                    <div className="admin-inline-stat-label">{row.clientName}</div>
                    <div className="admin-inline-stat-copy">{row.partnerName} • {row.status}</div>
                  </div>
                  <div className="text-right">
                    <div className="admin-inline-stat-value">{formatCurrency(row.amountTotal)}</div>
                    <div className="admin-inline-stat-copy">{row.dueDate ? formatDateTime(`${row.dueDate}T12:00:00`) : 'Sem vencimento'}</div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="card no-hover">
          <div className="admin-section-header">
            <div>
              <h2 className="admin-section-title">Falhas de sincronização</h2>
              <p className="admin-section-copy">Falhas das integrações externas que exigem acompanhamento.</p>
            </div>
          </div>
          <div className="space-y-3">
            {data.syncErrors.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[var(--border)] p-5 text-sm text-[var(--text-secondary)]">
                Nenhuma falha registrada nas integrações deste período.
              </div>
            ) : (
              data.syncErrors.map((row) => (
                <div key={`${row.sourceSystem}-${row.createdAt}-${row.eventType}`} className="rounded-2xl border border-[var(--border)] bg-white p-4">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <div className="text-sm font-semibold text-[var(--primary)]">
                        {row.sourceSystem} • {row.eventType}
                      </div>
                      <div className="mt-1 text-xs uppercase tracking-[0.18em] text-[var(--text-light)]">
                        {row.entityType}
                      </div>
                    </div>
                    <div className="text-xs text-[var(--text-light)]">{formatDateTime(row.createdAt)}</div>
                  </div>
                  <p className="mt-3 text-sm text-[var(--text-secondary)]">
                    {row.errorMessage || 'Falha sem mensagem detalhada registrada.'}
                  </p>
                </div>
              ))
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
