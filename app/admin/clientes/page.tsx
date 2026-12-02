import { StatusSelo } from '@/components/common/StatusSelo';
import { statusDoCliente } from '@/lib/status-unico';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { temPesquisaDeCliente } from '@/lib/clientes-pesquisa';
import { ArrowRight, Users, UserCheck, ShieldCheck, MoreHorizontal } from 'lucide-react';
import { verifyAuth, isInternalUser, isDevUser } from '@/lib/auth';
import { ensureSchema } from '@/lib/schema';
import { getAdminClientsList } from '@/lib/admin-clients-service';
import { ExcluirClienteButton } from '@/components/dev';
import TransferirParceiroClienteButton from '@/components/modals/TransferirParceiroClienteButton';
import {
  ClientSortField,
  PageSizeOption,
  PeriodPreset,
  QuotesFilterType,
  SortDirection,
} from '@/types/admin-clients';
import { formatStatusLabel, formatDocument } from '@/lib/format';
import { ClientesSortHeader } from './_components/ClientesSortHeader';
import { ClientesPagination } from './_components/ClientesPagination';
import { ClientesFilterSection } from './_components/ClientesFilterSection';
import { calculateMatrixStatus } from '@/lib/status-matrix';

export const dynamic = 'force-dynamic';

const statusLabel: Record<string, string> = {
  rascunho: 'Rascunho',
  enviada: 'Enviada',
  contrato_gerado: 'Aguard. assinatura',
  assinado: 'Assinado',
  signed: 'Assinado',
  pagamento_gerado: 'Cobrança gerada',
  aprovada: 'Aprovada',
  recusada: 'Recusada',
  expirada: 'Expirada',
  paid: 'Pago',
  confirmed: 'Confirmado',
  received: 'Recebido',
  partially_paid: 'Parcial',
  overdue: 'Vencido',
  pending: 'Pendente',
  refunded: 'Estornado',
  cancelled: 'Cancelado',
  refused: 'Recusado',
};

const statusBadgeColor: Record<string, string> = {
  assinado: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  signed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  paid: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  confirmed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  received: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  partially_paid: 'bg-amber-50 text-amber-800 border-amber-200',
  contrato_gerado: 'bg-amber-50 text-amber-800 border-amber-200',
  pagamento_gerado: 'bg-amber-50 text-amber-800 border-amber-200',
  pending: 'bg-blue-50 text-blue-700 border-blue-200',
  enviada: 'bg-blue-50 text-blue-700 border-blue-200',
  overdue: 'bg-rose-50 text-rose-700 border-rose-200',
  recusada: 'bg-rose-50 text-rose-700 border-rose-200',
  expirada: 'bg-rose-50 text-rose-700 border-rose-200',
  rascunho: 'bg-gray-100 text-gray-700 border-gray-200',
};

function formatDate(value: string) {
  try {
    return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
  } catch {
    return value;
  }
}

export default async function AdminClientesPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await verifyAuth();
  if (!user || !isInternalUser(user)) {
    redirect('/login');
  }

  const isDev = isDevUser(user);

  await ensureSchema();

  const rawParams = searchParams ? await searchParams : {};

  const page = Math.max(1, Number(typeof rawParams.page === 'string' ? rawParams.page : '1') || 1);
  const pageSize = ([10, 20, 50, 100].includes(Number(rawParams.pageSize))
    ? Number(rawParams.pageSize)
    : 20) as PageSizeOption;
  const sort = typeof rawParams.sort === 'string' ? (rawParams.sort as ClientSortField) : 'created_at';
  const direction =
    typeof rawParams.direction === 'string' && rawParams.direction.toLowerCase() === 'asc'
      ? ('asc' as SortDirection)
      : ('desc' as SortDirection);
  const q = typeof rawParams.q === 'string' ? rawParams.q : undefined;
  const productId = typeof rawParams.productId === 'string' ? rawParams.productId : undefined;
  const quotesFilter =
    typeof rawParams.quotesFilter === 'string' ? (rawParams.quotesFilter as QuotesFilterType) : undefined;
  const quoteStatus = typeof rawParams.quoteStatus === 'string' ? rawParams.quoteStatus : undefined;
  const signatureStatus = typeof rawParams.signatureStatus === 'string' ? rawParams.signatureStatus : undefined;
  const paymentStatus = typeof rawParams.paymentStatus === 'string' ? rawParams.paymentStatus : undefined;
  const corretoraId = typeof rawParams.corretoraId === 'string' ? rawParams.corretoraId : undefined;
  const partnerId = typeof rawParams.partnerId === 'string' ? rawParams.partnerId : undefined;
  const isRenewal = typeof rawParams.isRenewal === 'string' ? rawParams.isRenewal : undefined;
  const periodPreset =
    typeof rawParams.periodPreset === 'string' ? (rawParams.periodPreset as PeriodPreset) : undefined;
  const startDate = typeof rawParams.startDate === 'string' ? rawParams.startDate : undefined;
  const endDate = typeof rawParams.endDate === 'string' ? rawParams.endDate : undefined;

  const result = await getAdminClientsList({
    page,
    pageSize,
    sort,
    direction,
    q,
    productId,
    quotesFilter,
    quoteStatus,
    signatureStatus,
    paymentStatus,
    corretoraId,
    partnerId,
    isRenewal,
    periodPreset,
    startDate,
    endDate,
  });

  const { pagination, filters } = result;
  // Sem pesquisa nenhum cliente sai do servidor
  const pesquisou = temPesquisaDeCliente(rawParams);
  const clients = pesquisou ? result.items : [];
  const hasActiveFilters = Boolean(
    q ||
    productId ||
    (quotesFilter && quotesFilter !== 'all') ||
    quoteStatus ||
    signatureStatus ||
    paymentStatus ||
    corretoraId ||
    partnerId ||
    isRenewal ||
    (periodPreset && periodPreset !== 'all')
  );

  return (
    <div className="space-y-6">
      {/* Header Oficial no Container admin-hero-card */}
      <section className="admin-hero-card">
        <div>
          <h1 className="admin-page-title">Clientes</h1>
        </div>
      </section>

      {/* Seção de Filtros (Busca universal, filtros avançados e badges) */}
      <ClientesFilterSection
        products={filters.availableProducts}
        corretoras={filters.availableCorretoras}
        partners={filters.availablePartners}
        pageSize={pageSize}
      />

      {/* Container Principal da Tabela / Cards Mobile */}
      <div className="bg-white rounded-2xl border border-gray-200/80 shadow-xs overflow-hidden">
        {!pesquisou ? (
          <div className="px-6 py-16 text-center">
            <h2 className="text-base font-bold text-gray-900">Pesquise para ver clientes</h2>
            <p className="mt-1 text-xs text-gray-500">Digite ao menos 3 caracteres do nome, CPF/CNPJ, e-mail ou telefone, ou aplique um filtro.</p>
          </div>
        ) : clients.length === 0 ? (
          <div className="px-6 py-20 text-center flex flex-col items-center justify-center space-y-3">
            <div className="w-16 h-16 bg-gray-50 rounded-2xl flex items-center justify-center text-gray-400">
              <Users size={28} />
            </div>
            <h2 className="text-lg font-bold text-gray-900">
              {hasActiveFilters ? 'Nenhum cliente encontrado' : 'Nenhum cliente com operação registrada'}
            </h2>
            <p className="text-gray-500 mx-auto max-w-md text-xs font-medium">
              {hasActiveFilters
                ? 'Nenhum registro corresponde aos filtros e buscas aplicados. Ajuste a pesquisa ou os filtros.'
                : 'Assim que as contratações forem processadas, a carteira consolidada aparecerá aqui.'}
            </p>
            {hasActiveFilters && (
              <Link
                href="/admin/clientes"
                className="act act-primary mt-2"
              >
                Limpar todos os filtros
              </Link>
            )}
          </div>
        ) : (
          <>
          <div>
            <table className="table-cards w-full text-left text-sm">
              <thead>
                <tr>
                    <ClientesSortHeader field="full_name" currentSort={sort} currentDirection={direction}>Cliente</ClientesSortHeader>
                    <ClientesSortHeader field="email" currentSort={sort} currentDirection={direction}>Contato</ClientesSortHeader>
                    <ClientesSortHeader field="cotacoes_count" currentSort={sort} currentDirection={direction}>Carteira</ClientesSortHeader>
                    <ClientesSortHeader field="last_signature_status" currentSort={sort} currentDirection={direction}>Situação</ClientesSortHeader>
                    <ClientesSortHeader field="paid_installments" currentSort={sort} currentDirection={direction} align="right" className="text-right">Parcelas</ClientesSortHeader>
                    <ClientesSortHeader field="updated_at" currentSort={sort} currentDirection={direction}>Atualização</ClientesSortHeader>
                    <th className="border-b border-[var(--border)] px-4 py-3"><span className="sr-only">Ações</span></th>
                </tr>
              </thead>
              <tbody>
                    {clients.map((client) => {
                      const isSigned = ['assinado', 'signed', 'pagamento_gerado', 'aprovada', 'emitida'].includes(String(client.last_quote_status || '').toLowerCase()) || String(client.last_signature_status || '').toLowerCase() === 'signed';
                      const isApproved = ['emitida', 'aprovada', 'ativa'].includes(String(client.last_quote_status || '').toLowerCase());

                      const matrixStatus = calculateMatrixStatus({
                        hasCotacao: (client.cotacoes_count ?? 0) > 0,
                        cotacaoStatus: client.last_quote_status,
                        signatureStatus: client.last_signature_status,
                        isContractSigned: isSigned,
                        hasSale: isApproved,
                        paymentStatus: client.last_payment_status,
                        paidInstallments: client.paid_installments,
                        totalInstallments: client.total_installments,
                        isFullyPaid: (client.paid_installments ?? 0) >= (client.total_installments || 1) && (client.total_installments ?? 0) > 0,
                      });
                      return (
                        <tr key={client.id} className="hover:bg-[var(--bg)]">
                          <td data-label="Cliente" className="border-b border-[var(--border)] px-4 py-3 align-middle">
                            <Link href={`/admin/clientes/${client.id}`} className="block font-medium text-[var(--text)] hover:underline">{client.full_name}</Link>
                            <span className="block text-xs text-[var(--text-secondary)] tabular-nums">{formatDocument(client.document_number)}</span>
                          </td>
                          <td data-label="Contato" className="border-b border-[var(--border)] px-4 py-3 align-middle">
                            <span className="block break-all">{client.email || '—'}</span>
                            <span className="block text-xs text-[var(--text-secondary)] tabular-nums">{client.phone || ''}</span>
                          </td>
                          <td data-label="Carteira" className="border-b border-[var(--border)] px-4 py-3 align-middle">
                            <span className="block whitespace-nowrap">{client.cotacoes_count} {client.cotacoes_count === 1 ? 'cotação' : 'cotações'} · {client.products_count} {client.products_count === 1 ? 'produto' : 'produtos'}</span>
                        {client.partner_names && <span className="block text-xs text-[var(--text-secondary)]">{client.partner_names}</span>}
                          </td>
                          <td data-label="Situação" className="border-b border-[var(--border)] px-4 py-3 align-middle"><StatusSelo status={statusDoCliente(matrixStatus.ruleId, client.cotacoes_count ?? 0)} /></td>
                          <td data-label="Parcelas" className="border-b border-[var(--border)] px-4 py-3 align-middle text-right tabular-nums">{client.total_installments > 0 ? `${client.paid_installments} de ${client.total_installments}` : '—'}</td>
                          <td data-label="Atualização" className="border-b border-[var(--border)] px-4 py-3 align-middle whitespace-nowrap tabular-nums">{formatDate(client.updated_at || client.created_at).split(',')[0]}</td>
                          <td data-label="" className="border-b border-[var(--border)] px-4 py-3 align-middle whitespace-nowrap text-right">
                            <Link href={`/admin/clientes/${client.id}`} className="act act-secondary act-sm">Abrir</Link>
                          <details className="mais inline-block align-middle">
                            <summary className="act act-link act-sm" aria-label={`Mais ações de ${client.full_name}`}><MoreHorizontal size={18} /></summary>
                            <div className="mais-itens">
                              <TransferirParceiroClienteButton clienteId={client.id} clienteNome={client.full_name} currentPartner={{ name: client.partner_names || null }} totalQuotesCount={client.cotacoes_count} variant="outline" size="sm" />
                              {isDev && <ExcluirClienteButton clientId={client.id} clientName={client.full_name} variant="table" />}
                            </div>
                          </details>
                          </td>
                        </tr>
                      );
                    })}
              </tbody>
            </table>
          </div>

            {/* Paginação */}
            <ClientesPagination
              currentPage={pagination.page}
              totalPages={pagination.totalPages}
              totalRecords={pagination.total}
              pageSize={pagination.pageSize}
            />
          </>
        )}
      </div>
    </div>
  );
}
