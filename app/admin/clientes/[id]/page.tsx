import Link from 'next/link';
import { StatusSelo } from '@/components/common/StatusSelo';
import { statusDaCotacao } from '@/lib/status-unico';
import { calculateMatrixStatus } from '@/lib/status-matrix';
import { notFound, redirect } from 'next/navigation';
import { MoreHorizontal } from 'lucide-react';
import { verifyAuth, isInternalUser, isDevUser } from '@/lib/auth';
import { ensureSchema } from '@/lib/schema';
import { sql } from '@/lib/pg';
import { formatCurrency, formatDateTime as formatDate, formatStatusLabel, formatDocument } from '@/lib/format';
import { safeExternalUrl } from '@/lib/safe-url';
import EditarClienteButton from '@/components/modals/EditarClienteButton';
import EditarPropostaButton from '@/components/modals/EditarPropostaButton';
import TransferirParceiroClienteButton from '@/components/modals/TransferirParceiroClienteButton';
import TransferirParceiroCotacaoButton from '@/components/modals/TransferirParceiroCotacaoButton';
import { ExcluirClienteButton, ExcluirCotacaoButton, ExcluirBoletoButton } from '@/components/dev';

function parseJsonField<T>(field: unknown): T {
  if (!field) return {} as T;
  if (typeof field === 'string') {
    try {
      return JSON.parse(field) as T;
    } catch {
      return {} as T;
    }
  }
  return field as T;
}

const statusLabel: Record<string, string> = {
  rascunho: 'Rascunho',
  enviada: 'Enviada',
  contrato_gerado: 'Aguardando assinatura',
  assinado: 'Assinado',
  signed: 'Assinado',
  pagamento_gerado: 'Cobrança gerada',
  aprovada: 'Aprovada',
  recusada: 'Recusada',
  expirada: 'Expirada',
  paid: 'Pago',
  partially_paid: 'Parcial',
  overdue: 'Vencido',
  pending: 'Pendente',
  refunded: 'Estornado',
  confirmed: 'Confirmado',
  received: 'Recebido',
  cancelled: 'Cancelado',
  canceled: 'Cancelado',
  deleted: 'Removida',
};

export default async function AdminClienteDetalhePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await verifyAuth();
  if (!user || !isInternalUser(user)) {
    redirect('/login');
  }

  const isDev = isDevUser(user);

  await ensureSchema();
  const { id } = await params;

  const [client] = await sql`
    SELECT id, full_name, document_number, email, phone, birth_date, metadata
    FROM insurance_clients
    WHERE id = ${id}
    LIMIT 1
  `;

  if (!client) notFound();

  const quotes = await sql`
    SELECT
      c.id,
      c.status,
      c.created_at,
      c.premio_final,
      c.importancia_segurada,
      c.client_name,
      c.client_cpf_cnpj,
      c.client_email,
      c.client_phone,
      c.client_data,
      c.notes,
      c.partner_id,
      c.partner_user_id,
      COALESCE(p.name, 'RC Profissional') AS product_name,
      COALESCE(pr.nome_fantasia, pr.razao_social, 'NET4Life') AS partner_name,
      pr.status AS partner_status,
      pu.name AS partner_user_name,
      po.status AS payment_status,
      po.installment_count,
      po.paid_installments,
      sd.status AS signature_status,
      sd.signed_file_url
    FROM cotacoes c
    LEFT JOIN products p ON p.id = c.product_id
    LEFT JOIN partners pr ON pr.id = c.partner_id
    LEFT JOIN partner_users pu ON pu.id = c.partner_user_id
    LEFT JOIN payment_orders po ON po.cotacao_id = c.id
    LEFT JOIN signature_documents sd ON sd.cotacao_id = c.id
    WHERE c.client_id = ${id}
       OR (c.client_cpf_cnpj = ${client.document_number} AND ${client.document_number} != '')
    ORDER BY c.created_at DESC
  `;

  const installments = await sql`
    SELECT
      pi.id,
      pi.cotacao_id,
      pi.installment_number,
      pi.status,
      pi.amount,
      pi.due_date,
      pi.paid_at,
      pi.bank_slip_url,
      pi.invoice_url,
      COALESCE(p.name, 'RC Profissional') AS product_name,
      COALESCE(pr.nome_fantasia, pr.razao_social, 'NET4Life') AS partner_name
    FROM payment_installments pi
    JOIN cotacoes c ON c.id = pi.cotacao_id
    LEFT JOIN products p ON p.id = c.product_id
    LEFT JOIN partners pr ON pr.id = c.partner_id
    WHERE pi.client_id = ${id}
       OR c.client_id = ${id}
       OR (c.client_cpf_cnpj = ${client.document_number} AND ${client.document_number} != '')
    ORDER BY pi.due_date ASC NULLS LAST, pi.installment_number ASC
  `;

  const clientMeta = parseJsonField<Record<string, unknown>>(client.metadata);
  const rawWix = (clientMeta.wix && typeof clientMeta.wix === 'object') ? (clientMeta.wix as Record<string, unknown>) : {};
  const latestQuoteData = quotes[0] ? parseJsonField<Record<string, unknown>>(quotes[0].client_data) : {};
  const quoteWix = (latestQuoteData.wix && typeof latestQuoteData.wix === 'object') ? (latestQuoteData.wix as Record<string, unknown>) : {};
  const dataAtividade = (clientMeta.dataAtividade as string) || (rawWix.dataAtividade as string) || (latestQuoteData.dataAtividade as string) || (latestQuoteData.inicioProfissional as string) || null;

  const oab = String(clientMeta.oab || rawWix.oab || rawWix.numeroOab || latestQuoteData.oab || quoteWix.oab || quoteWix.numeroOab || '').trim();
  const escritorio = String(clientMeta.escritorio || rawWix.escritorioAssociado || rawWix.escritorio || latestQuoteData.escritorio || quoteWix.escritorio || quoteWix.escritorioAssociado || '').trim();
  const asaasCustomer = String(clientMeta.asaasCustomerId || rawWix.codigoAsaas || latestQuoteData.codigoAsaas || quoteWix.codigoAsaas || '').trim();
  const zapsignToken = String(clientMeta.zapsignToken || rawWix.tokenZapsign || latestQuoteData.tokenZapsign || quoteWix.tokenZapsign || '').trim();

  const clientAddress = (clientMeta.address && typeof clientMeta.address === 'object')
    ? (clientMeta.address as Record<string, string>)
    : {
        cep: String(latestQuoteData.cep || ''),
        logradouro: String(latestQuoteData.logradouro || latestQuoteData.rua || ''),
        numero: String(latestQuoteData.numero || ''),
        complemento: String(latestQuoteData.complemento || ''),
        bairro: String(latestQuoteData.bairro || ''),
        cidade: String(latestQuoteData.cidade || ''),
        uf: String(latestQuoteData.uf || ''),
      };

  return (
    <div>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="admin-page-title">{client.full_name}</h1>
            <p className="text-sm text-gray-500 mt-2">
              {formatDocument(client.document_number)} • {client.email || '-'} • {client.phone || '-'}
              {client.birth_date ? ` • Nasc: ${new Date(client.birth_date).toLocaleDateString('pt-BR', { timeZone: 'UTC' })}` : ''}
            </p>
            {clientAddress.logradouro && (
              <p className="text-xs text-gray-500 mt-1">
                {clientAddress.logradouro}, {clientAddress.numero || 'S/N'} {clientAddress.bairro ? `· ${clientAddress.bairro}` : ''} {clientAddress.cidade ? `· ${clientAddress.cidade}/${clientAddress.uf}` : ''} {clientAddress.cep ? `· CEP: ${clientAddress.cep}` : ''}
              </p>
            )}

            {(oab || escritorio || dataAtividade) && (
              <p className="mt-1 text-sm text-[var(--text-secondary)]">
                {[oab && `OAB ${oab}`, escritorio, dataAtividade && `atua desde ${new Date(dataAtividade).toLocaleDateString('pt-BR', { timeZone: 'UTC' })}`].filter(Boolean).join(' · ')}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <EditarClienteButton
              cliente={{
                id: client.id,
                full_name: client.full_name,
                document_number: client.document_number,
                email: client.email,
                phone: client.phone,
                birth_date: client.birth_date ? String(client.birth_date).slice(0, 10) : null,
                dataAtividade: dataAtividade ? String(dataAtividade).slice(0, 10) : null,
                address: clientAddress,
              }}
              variant="outline"
              size="md"
            />
            <TransferirParceiroClienteButton
              clienteId={client.id}
              clienteNome={client.full_name}
              currentPartner={{
                id: quotes[0]?.partner_id || (clientMeta.partnerId as string) || null,
                name: quotes[0]?.partner_name || (clientMeta.partnerName as string) || null,
                userName: quotes[0]?.partner_user_name || null,
                isActive: quotes[0]?.partner_status === 'active',
              }}
              totalQuotesCount={quotes.length}
              variant="outline"
              size="md"
            />
            {isDev && (
              <ExcluirClienteButton
                clientId={client.id}
                clientName={client.full_name}
                variant="header"
                redirectTo="/admin/clientes"
              />
            )}
          </div>
        </div>

        <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
          <div className="border-b border-gray-200 px-6 py-4">
            <h2 className="text-lg font-semibold text-gray-900">Produtos e operações</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="table-cards w-full text-left text-sm">
              <thead className="text-xs text-[var(--text-secondary)]">
                <tr>
                  {['Produto', 'Situação', 'Pagamento', 'Prêmio', 'Criada em', ''].map((h, i) => (
                    <th key={h || 'acoes'} className={`border-b border-[var(--border)] px-4 py-3 font-medium ${i >= 3 ? 'text-right' : ''}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {quotes.length === 0 ? (
                  <tr><td data-label="" colSpan={6} className="px-4 py-10 text-center text-sm text-[var(--text-secondary)]">Nenhuma operação para este cliente.</td></tr>
                ) : quotes.map((quote) => {
                  const assinado = Boolean(quote.signed_file_url) || ['signed', 'completed', 'assinado'].includes(String(quote.signature_status || '').toLowerCase());
                  const matriz = calculateMatrixStatus({
                    hasCotacao: true,
                    cotacaoStatus: quote.status,
                    signatureStatus: quote.signature_status,
                    isContractSigned: assinado,
                    paymentStatus: quote.payment_status,
                    paidInstallments: Number(quote.paid_installments || 0),
                    totalInstallments: Number(quote.installment_count || 0),
                    isFullyPaid: Number(quote.installment_count || 0) > 0 && Number(quote.paid_installments || 0) >= Number(quote.installment_count),
                  });
                  const detalhe = `/admin/cotacoes/${quote.id}`;
                  return (
                  <tr key={quote.id} className="hover:bg-[var(--bg)]">
                    <td data-label="Produto" className="min-w-[220px] border-b border-[var(--border)] px-4 py-3 align-middle">
                      <Link href={detalhe} className="block font-medium text-[var(--text)] hover:underline">{quote.product_name}</Link>
                      <span className="block text-xs text-[var(--text-secondary)]">{quote.partner_name || 'DuoLife'}</span>
                    </td>
                    <td data-label="Situação" className="border-b border-[var(--border)] px-4 py-3 align-middle"><StatusSelo status={statusDaCotacao(matriz.ruleId, quote.status)} /></td>
                    <td data-label="Pagamento" className="border-b border-[var(--border)] px-4 py-3 align-middle tabular-nums">{quote.installment_count ? `${quote.paid_installments || 0} de ${quote.installment_count} pagas` : '—'}</td>
                    <td data-label="Prêmio" className="border-b border-[var(--border)] px-4 py-3 align-middle whitespace-nowrap text-right tabular-nums font-medium">{formatCurrency(quote.premio_final)}</td>
                    <td data-label="Criada em" className="border-b border-[var(--border)] px-4 py-3 align-middle whitespace-nowrap text-right tabular-nums">{formatDate(quote.created_at).split(',')[0]}</td>
                    <td data-label="" className="border-b border-[var(--border)] px-4 py-3 align-middle whitespace-nowrap text-right">
                      {assinado ? (
                        <a href={`/api/cotacoes/${quote.id}/contrato-pdf?download=false`} target="_blank" rel="noreferrer" className="act act-secondary act-sm">Ver contrato</a>
                      ) : (
                        <Link href={detalhe} className="act act-secondary act-sm">Abrir</Link>
                      )}
                      <details className="mais ml-1 inline-block align-middle">
                        <summary className="act act-link act-sm" aria-label="Mais ações"><MoreHorizontal size={18} /></summary>
                        <div className="mais-itens">
                              <EditarPropostaButton
                          cotacao={{
                            id: quote.id,
                            status: quote.status,
                            client_name: quote.client_name,
                            client_cpf_cnpj: quote.client_cpf_cnpj,
                            client_email: quote.client_email,
                            client_phone: quote.client_phone,
                            importancia_segurada: quote.importancia_segurada,
                            premio_final: quote.premio_final,
                            notes: quote.notes,
                            client_data: parseJsonField(quote.client_data),
                          }}
                          variant="outline"
                          size="sm"
                          className="act act-secondary act-sm"
                        >
                          <span>Editar</span>
                        </EditarPropostaButton>
                              <TransferirParceiroCotacaoButton
                          cotacaoId={quote.id}
                          cotacaoTitle={`Cotação #${quote.id.slice(0, 8)} · ${quote.product_name}`}
                          currentPartner={{
                            id: quote.partner_id,
                            name: quote.partner_name,
                            userName: quote.partner_user_name,
                            isActive: quote.partner_status === 'active',
                          }}
                          variant="outline"
                          className="act act-secondary act-sm"
                          size="sm"
                        />
                              {isDev && <ExcluirCotacaoButton cotacaoId={quote.id} clientName={quote.client_name} variant="table" />}
                        </div>
                      </details>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
          <div className="border-b border-gray-200 px-6 py-4">
            <h2 className="text-lg font-semibold text-gray-900">Parcelas</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="table-cards w-full text-left text-sm whitespace-nowrap">
              <thead className="bg-gray-50/80 border-b border-gray-200">
                <tr>
                  <th className="px-6 py-4 font-semibold text-gray-500 uppercase tracking-wider text-xs">Parceiro</th>
                  <th className="px-6 py-4 font-semibold text-gray-500 uppercase tracking-wider text-xs">Produto</th>
                  <th className="px-6 py-4 font-semibold text-gray-500 uppercase tracking-wider text-xs">Parcela</th>
                  <th className="px-6 py-4 font-semibold text-gray-500 uppercase tracking-wider text-xs">Status</th>
                  <th className="px-6 py-4 font-semibold text-gray-500 uppercase tracking-wider text-xs text-right">Valor</th>
                  <th className="px-6 py-4 font-semibold text-gray-500 uppercase tracking-wider text-xs">Vencimento</th>
                  <th className="px-6 py-4 font-semibold text-gray-500 uppercase tracking-wider text-xs">Pagamento</th>
                  <th className="px-6 py-4 font-semibold text-gray-500 uppercase tracking-wider text-xs">Boleto</th>
                  {isDev && (
                    <th className="px-6 py-4 font-semibold text-gray-500 uppercase tracking-wider text-xs text-center">Ações</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {installments.length === 0 ? (
                  <tr>
                    <td colSpan={isDev ? 9 : 8} className="px-6 py-10 text-center text-sm text-gray-500">
                      Nenhuma parcela gerada para este cliente ainda.
                    </td>
                  </tr>
                ) : installments.map((item) => (
                  <tr key={item.id} className="hover:bg-gray-50/80 transition-colors duration-150">
                    <td data-label="Parceiro" className="px-6 py-4 font-medium text-gray-700">{item.partner_name || 'DuoLife'}</td>
                    <td data-label="Produto" className="px-6 py-4 font-medium text-gray-700">{item.product_name}</td>
                    <td data-label="Parcela" className="px-6 py-4 text-gray-600">{item.installment_number}</td>
                    <td data-label="Status" className="px-6 py-4 text-gray-600">{statusLabel[item.status] || item.status}</td>
                    <td data-label="Valor" className="px-6 py-4 text-right font-semibold text-gray-900">{formatCurrency(item.amount)}</td>
                    <td data-label="Vencimento" className="px-6 py-4 text-gray-600">{formatDate(item.due_date)}</td>
                    <td data-label="Pagamento" className="px-6 py-4 text-gray-600">{formatDate(item.paid_at)}</td>
                    <td data-label="Boleto" className="px-6 py-4">
                      {safeExternalUrl(item.bank_slip_url || item.invoice_url) ? (
                        <a href={safeExternalUrl(item.bank_slip_url || item.invoice_url)} target="_blank" rel="noreferrer" className="text-sm font-semibold text-sky-700 underline">
                          Abrir boleto
                        </a>
                      ) : '-'}
                    </td>
                    {isDev && (
                      <td data-label="Ações" className="px-6 py-4 text-center">
                        <ExcluirBoletoButton
                          id={item.id}
                          variant="icon"
                        />
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
