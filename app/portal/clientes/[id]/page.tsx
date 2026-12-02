import Link from 'next/link';
import { DadosCadastrais } from '@/components/common/DadosCadastrais';
import { StatusSelo } from '@/components/common/StatusSelo';
import { statusDaCotacao } from '@/lib/status-unico';
import { calculateMatrixStatus } from '@/lib/status-matrix';
import { notFound, redirect } from 'next/navigation';
import { MoreHorizontal } from 'lucide-react';
import { getPartnerAccessContext, verifyPartnerAuth } from '@/lib/auth';
import { sql } from '@/lib/pg';
import { ensureSchema } from '@/lib/schema';
import { formatCurrency, formatDateTime as formatDate, formatStatusLabel, formatDocument } from '@/lib/format';
import { safeExternalUrl } from '@/lib/safe-url';
import EditarClienteButton from '@/components/modals/EditarClienteButton';
import EditarPropostaButton from '@/components/modals/EditarPropostaButton';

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
};

export default async function PortalClienteDetalhePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await verifyPartnerAuth();
  if (!user) redirect('/login');
  const access = await getPartnerAccessContext(user);
  if (!access) redirect('/login');

  await ensureSchema();
  const { id } = await params;

  const isCorretora = Boolean(access.isCorretoraUser && access.corretoraId);
  const hasVisibleUsers = access.visibleUserIds !== null && access.visibleUserIds.length > 0;

  const [client] = isCorretora
    ? await sql`
        SELECT id, full_name, document_number, email, phone, birth_date, metadata
        FROM insurance_clients
        WHERE id = ${id}
          AND EXISTS (
            SELECT 1
            FROM cotacoes c
            WHERE c.client_id = insurance_clients.id
              AND c.corretora_id = ${access.corretoraId}
          )
        LIMIT 1
      `
    : access.visibleUserIds === null
    ? await sql`
        SELECT id, full_name, document_number, email, phone, birth_date, metadata
        FROM insurance_clients
        WHERE id = ${id}
          AND EXISTS (
            SELECT 1
            FROM cotacoes c
            WHERE c.client_id = insurance_clients.id
              AND c.partner_id = ${access.partnerId}
          )
        LIMIT 1
      `
    : hasVisibleUsers
    ? await sql`
        SELECT id, full_name, document_number, email, phone, birth_date, metadata
        FROM insurance_clients
        WHERE id = ${id}
          AND EXISTS (
            SELECT 1
            FROM cotacoes c
            WHERE c.client_id = insurance_clients.id
              AND c.partner_id = ${access.partnerId}
              AND c.partner_user_id IN ${sql(access.visibleUserIds)}
          )
        LIMIT 1
      `
    : [];

  if (!client) notFound();

  const quotes = isCorretora
    ? await sql`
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
          p.name AS product_name,
          po.status AS payment_status,
          po.installment_count,
          po.paid_installments,
          sd.status AS signature_status,
          sd.signed_file_url
        FROM cotacoes c
        JOIN products p ON p.id = c.product_id
        LEFT JOIN payment_orders po ON po.cotacao_id = c.id
        LEFT JOIN signature_documents sd ON sd.cotacao_id = c.id
        WHERE c.client_id = ${id}
          AND c.corretora_id = ${access.corretoraId}
        ORDER BY c.created_at DESC
      `
    : access.visibleUserIds === null
    ? await sql`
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
          p.name AS product_name,
          po.status AS payment_status,
          po.installment_count,
          po.paid_installments,
          sd.status AS signature_status,
          sd.signed_file_url
        FROM cotacoes c
        JOIN products p ON p.id = c.product_id
        LEFT JOIN payment_orders po ON po.cotacao_id = c.id
        LEFT JOIN signature_documents sd ON sd.cotacao_id = c.id
        WHERE c.client_id = ${id}
          AND c.partner_id = ${access.partnerId}
        ORDER BY c.created_at DESC
      `
    : hasVisibleUsers
    ? await sql`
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
          p.name AS product_name,
          po.status AS payment_status,
          po.installment_count,
          po.paid_installments,
          sd.status AS signature_status,
          sd.signed_file_url
        FROM cotacoes c
        JOIN products p ON p.id = c.product_id
        LEFT JOIN payment_orders po ON po.cotacao_id = c.id
        LEFT JOIN signature_documents sd ON sd.cotacao_id = c.id
        WHERE c.client_id = ${id}
          AND c.partner_id = ${access.partnerId}
          AND c.partner_user_id IN ${sql(access.visibleUserIds)}
        ORDER BY c.created_at DESC
      `
    : [];

  const installments = isCorretora
    ? await sql`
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
          p.name AS product_name
        FROM payment_installments pi
        JOIN cotacoes c ON c.id = pi.cotacao_id
        JOIN products p ON p.id = c.product_id
        WHERE pi.client_id = ${id}
          AND c.corretora_id = ${access.corretoraId}
        ORDER BY pi.due_date ASC NULLS LAST, pi.installment_number ASC
      `
    : access.visibleUserIds === null
    ? await sql`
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
          p.name AS product_name
        FROM payment_installments pi
        JOIN cotacoes c ON c.id = pi.cotacao_id
        JOIN products p ON p.id = c.product_id
        WHERE pi.client_id = ${id}
          AND c.partner_id = ${access.partnerId}
        ORDER BY pi.due_date ASC NULLS LAST, pi.installment_number ASC
      `
    : hasVisibleUsers
    ? await sql`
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
          p.name AS product_name
        FROM payment_installments pi
        JOIN cotacoes c ON c.id = pi.cotacao_id
        JOIN products p ON p.id = c.product_id
        WHERE pi.client_id = ${id}
          AND c.partner_id = ${access.partnerId}
          AND c.partner_user_id IN ${sql(access.visibleUserIds)}
        ORDER BY pi.due_date ASC NULLS LAST, pi.installment_number ASC
      `
    : [];

  const clientMeta = parseJsonField<Record<string, unknown>>(client.metadata);
  const latestQuoteData = quotes[0] ? parseJsonField<Record<string, unknown>>(quotes[0].client_data) : {};
  const dataAtividade = (clientMeta.dataAtividade as string) || (latestQuoteData.dataAtividade as string) || (latestQuoteData.inicioProfissional as string) || null;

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
    <div className="space-y-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="admin-page-title">{client.full_name}</h1>
        </div>
        <DadosCadastrais
          campos={[
            ['CPF/CNPJ', formatDocument(client.document_number)],
            ['Nascimento', client.birth_date && new Date(client.birth_date).toLocaleDateString('pt-BR', { timeZone: 'UTC' })],
            ['E-mail', client.email],
            ['Telefone', client.phone],
            ['Atua desde', dataAtividade && new Date(dataAtividade).toLocaleDateString('pt-BR', { timeZone: 'UTC' })],
            ['Endereço', clientAddress.logradouro && `${clientAddress.logradouro}, ${clientAddress.numero || 'S/N'}`],
            ['Bairro', clientAddress.bairro],
            ['Cidade', clientAddress.cidade && `${clientAddress.cidade}/${clientAddress.uf || ''}`],
            ['CEP', clientAddress.cep],
          ]}
        />

        <div className="flex items-center gap-3">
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
            variant="primary"
            size="md"
          />
        </div>
      </div>

      <section className="card no-hover overflow-hidden p-0">
        <div className="border-b border-gray-100 px-6 py-4">
          <h2 className="text-lg font-bold" style={{ color: 'var(--primary)' }}>Produtos e operações</h2>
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
                  const detalhe = `/portal/cotacoes/${quote.id}`;
                  return (
                  <tr key={quote.id} className="hover:bg-[var(--bg)]">
                    <td data-label="Produto" className="min-w-[220px] border-b border-[var(--border)] px-4 py-3 align-middle">
                      <Link href={detalhe} className="block font-medium text-[var(--text)] hover:underline">{quote.product_name}</Link>
                    </td>
                    <td data-label="Situação" className="border-b border-[var(--border)] px-4 py-3 align-middle"><StatusSelo status={statusDaCotacao(matriz.ruleId, quote.status)} /></td>
                    <td data-label="Pagamento" className="border-b border-[var(--border)] px-4 py-3 align-middle tabular-nums">{quote.installment_count ? `${quote.paid_installments || 0} de ${quote.installment_count} pagas` : '—'}</td>
                    <td data-label="Prêmio" className="border-b border-[var(--border)] px-4 py-3 align-middle whitespace-nowrap text-right tabular-nums font-medium">{formatCurrency(quote.premio_final)}</td>
                    <td data-label="Criada em" className="border-b border-[var(--border)] px-4 py-3 align-middle whitespace-nowrap text-right tabular-nums">{formatDate(quote.created_at).split(',')[0]}</td>
                    <td data-label="" className="border-b border-[var(--border)] px-4 py-3 align-middle whitespace-nowrap text-right">
                      {assinado ? (
                        <a href={`/api/portal/cotacoes/${quote.id}/contrato-pdf?download=false`} target="_blank" rel="noreferrer" className="act act-secondary act-sm">Ver contrato</a>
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
                        </div>
                      </details>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
        </div>
      </section>

      <section className="card no-hover overflow-hidden p-0">
        <div className="border-b border-gray-100 px-6 py-4">
          <h2 className="text-lg font-bold" style={{ color: 'var(--primary)' }}>Parcelas</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="table-cards w-full text-left text-sm">
            <thead className="table-head">
              <tr>
                <th className="px-5 py-3 font-semibold">Produto</th>
                <th className="px-5 py-3 font-semibold">Parcela</th>
                <th className="px-5 py-3 font-semibold">Status</th>
                <th className="px-5 py-3 font-semibold">Valor</th>
                <th className="px-5 py-3 font-semibold">Vencimento</th>
                <th className="px-5 py-3 font-semibold">Pagamento</th>
                <th className="px-5 py-3 font-semibold">Boleto</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {installments.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-8 text-center text-sm text-gray-500">
                    Nenhuma parcela gerada para este cliente ainda.
                  </td>
                </tr>
              ) : installments.map((item) => (
                <tr key={item.id} className="table-row">
                  <td data-label="Produto" className="px-5 py-4 font-medium text-slate-700">{item.product_name}</td>
                  <td data-label="Parcela" className="px-5 py-4">{item.installment_number}</td>
                  <td data-label="Status" className="px-5 py-4">{formatStatusLabel(item.status)}</td>
                  <td data-label="Valor" className="px-5 py-4">{formatCurrency(item.amount)}</td>
                  <td data-label="Vencimento" className="px-5 py-4">{formatDate(item.due_date).split(',')[0]}</td>
                  <td data-label="Pagamento" className="px-5 py-4">{formatDate(item.paid_at)}</td>
                  <td data-label="Boleto" className="px-5 py-4">
                    {safeExternalUrl(item.bank_slip_url || item.invoice_url) ? (
                      <a
                        href={safeExternalUrl(item.bank_slip_url || item.invoice_url)}
                        target="_blank"
                        rel="noreferrer"
                        className="text-sm font-semibold text-sky-700 underline"
                      >
                        Abrir boleto
                      </a>
                    ) : '-'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
