import Link from 'next/link';
import CotacaoInformacoesProfissionaisCard from '@/components/cotacao/CotacaoInformacoesProfissionaisCard';
import { DadosCadastrais } from '@/components/common/DadosCadastrais';
import { StatusSelo } from '@/components/common/StatusSelo';
import { statusDaCotacao } from '@/lib/status-unico';
import { calculateMatrixStatus } from '@/lib/status-matrix';
import { notFound, redirect } from 'next/navigation';
import { MoreHorizontal, ArrowLeft, FileText } from 'lucide-react';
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
import { VoltarLink } from '@/components/common/VoltarLink';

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

export default async function AdminClienteDetalhePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ de?: string }> }) {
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
      c.product_id,
      (SELECT flow_key FROM products WHERE id = c.product_id) AS product_flow_key,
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
    LEFT JOIN LATERAL (SELECT status, installment_count, paid_installments FROM payment_orders WHERE cotacao_id = c.id ORDER BY created_at DESC LIMIT 1) po ON true
    LEFT JOIN LATERAL (SELECT status, signed_file_url FROM signature_documents WHERE cotacao_id = c.id ORDER BY (status = 'signed') DESC, created_at DESC LIMIT 1) sd ON true
    WHERE c.client_id = ${id}
       OR (c.client_cpf_cnpj = ${client.document_number} AND ${client.document_number} != '')
    ORDER BY c.created_at DESC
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

  const { de } = await searchParams;
  const voltar = quotes.find((q) => q.id === de)?.id;
  const proposta = quotes.find((q) => Object.keys(parseJsonField<Record<string, unknown>>(q.client_data)).length > 0);

  return (
    <div>
      <div className="space-y-6">
        {voltar && (
          <VoltarLink href={`/admin/cotacoes/${voltar}`} className="act act-secondary w-fit">
            <ArrowLeft size={16} /> Voltar
          </VoltarLink>
        )}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="admin-page-title">{client.full_name}</h1>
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
            <details className="mais">
              <summary className="act act-secondary" aria-label="Mais ações"><MoreHorizontal size={18} /></summary>
              <div className="mais-itens">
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
              size="sm"
            />
            {isDev && (
              <ExcluirClienteButton
                clientId={client.id}
                clientName={client.full_name}
                variant="table"
                redirectTo="/admin/clientes"
              />
            )}
              </div>
            </details>
          </div>
        </div>

        <DadosCadastrais
          campos={[
            ['CPF/CNPJ', formatDocument(client.document_number)],
            ['Nascimento', client.birth_date && new Date(client.birth_date).toLocaleDateString('pt-BR', { timeZone: 'UTC' })],
            ['E-mail', client.email],
            ['Telefone', client.phone],
            ['OAB', oab],
            ['Atua desde', dataAtividade && new Date(dataAtividade).toLocaleDateString('pt-BR', { timeZone: 'UTC' })],
            ['Endereço', clientAddress.logradouro && `${clientAddress.logradouro}, ${clientAddress.numero || 'S/N'}`],
            ['Bairro', clientAddress.bairro],
            ['Cidade', clientAddress.cidade && `${clientAddress.cidade}/${clientAddress.uf || ''}`],
            ['CEP', clientAddress.cep],
          ]}
        />

        <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
          <div className="border-b border-gray-200 px-6 py-4">
            <h2 className="text-lg font-semibold text-gray-900">Seguros contratados</h2>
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
                        <a href={`/api/cotacoes/${quote.id}/contrato-pdf?download=false`} target="_blank" rel="noreferrer" className="act act-secondary act-sm"><FileText size={14} /> Contrato</a>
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

        {proposta && (
          <>
            <CotacaoInformacoesProfissionaisCard
              titulo={`O que o cliente enviou na proposta de ${formatDate(proposta.created_at).split(',')[0]}`}
              somenteLeitura
              cotacao={{
                id: proposta.id,
                status: proposta.status,
                client_name: client.full_name,
                client_cpf_cnpj: client.document_number,
                product_id: proposta.product_id,
                product_flow_key: proposta.product_flow_key,
              }}
              clientData={parseJsonField<Record<string, unknown>>(proposta.client_data)}
            />
          </>
        )}

      </div>
    </div>
  );
}
