'use client';

import { Fragment, useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import {
  RotateCcw,
  Search,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  RefreshCw,
  Copy,
} from 'lucide-react';
import type { AuthUser } from '@/lib/auth';
import type { CanceladoIndevidoItem } from '@/lib/cancelamentos-indevidos-service';
import { apoliceLegivel, formatCurrency, formatDate, formatarDocumento } from '@/lib/format';
import { toast } from '@/components/ui/toast';

interface CanceladosIndevidosViewProps {
  user: AuthUser;
}

interface ApiResponse {
  ok: boolean;
  kpis: {
    totalContratos: number;
    totalValorContratado: number;
    totalValorPago: number;
    totalSaldoFaltante: number;
    totalReativados: number;
    totalPendentes: number;
  };
  items: CanceladoIndevidoItem[];
}

const PAGE_SIZE = 25;

export function CanceladosIndevidosView({ user }: CanceladosIndevidosViewProps) {
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<ApiResponse | null>(null);
  const [search, setSearch] = useState('');
  const [filterStatus, setFilterStatus] = useState<'todos' | 'oficiais' | 'pendente' | 'reativado'>('todos');
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [batchLoading, setBatchLoading] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Modal de resultado após reativação
  const [resultModal, setResultModal] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    linkBoleto?: string;
  } | null>(null);

  async function loadData() {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/cancelamentos-indevidos');
      if (!res.ok) throw new Error('Falha ao carregar dados');
      const json: ApiResponse = await res.json();
      setData(json);
    } catch (err: any) {
      toast.error('Erro ao carregar levantamento de cancelamentos indevidos.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadData();
  }, []);

  function toggleExpand(id: string) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  // marca ou desmarca só os contratos visíveis: reativar gera cobrança
  function toggleSelectAll(visiveis: CanceladoIndevidoItem[]) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const todos = visiveis.every((i) => next.has(i.cotacaoId));
      for (const i of visiveis) {
        if (todos) next.delete(i.cotacaoId);
        else next.add(i.cotacaoId);
      }
      return next;
    });
  }

  async function handleReativar(item: CanceladoIndevidoItem) {
    const { cotacaoId, qtdParcelasRestantes: qtd } = item;
    const aviso = item.statusReativacao === 'reativado' ? 'Este contrato já foi reativado.\n\n' : '';
    const parcelas = `${qtd} ${qtd === 1 ? 'parcela' : 'parcelas'}`;
    if (!confirm(`${aviso}Gerar no Asaas a cobrança de ${formatCurrency(item.saldoFaltante)} (${parcelas}) para ${item.clienteNome} e reativar a apólice?`)) {
      return;
    }

    setActionLoadingId(cotacaoId);
    try {
      const res = await fetch('/api/admin/cancelamentos-indevidos/reativar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cotacaoId }),
      });

      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || 'Falha ao reativar');
      }

      toast.success('Cobrança reativada e apólice restabelecida com sucesso!');
      setResultModal({
        isOpen: true,
        title: 'Faturas Restantes Reativadas!',
        message: json.message || 'Apólice restaurada e faturas residuais geradas com sucesso.',
        linkBoleto: json.linkBoleto || undefined,
      });

      // Recarrega a listagem
      await loadData();
    } catch (err: any) {
      toast.error(err.message || 'Erro ao reativar cobrança.');
    } finally {
      setActionLoadingId(null);
    }
  }

  async function handleReativarBatch() {
    if (selectedIds.size === 0) {
      toast.error('Selecione pelo menos um contrato para reativar.');
      return;
    }

    if (!confirm(`Deseja reativar o saldo faltante de ${selectedIds.size} contrato(s) selecionado(s)?`)) {
      return;
    }

    setBatchLoading(true);
    try {
      const res = await fetch('/api/admin/cancelamentos-indevidos/reativar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cotacaoIds: Array.from(selectedIds) }),
      });

      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || 'Falha no processamento em lote');
      }

      toast.success(
        `Lote processado! ${json.successCount} reativado(s) com sucesso${
          json.errorCount > 0 ? `, ${json.errorCount} falha(s).` : '.'
        }`
      );

      setSelectedIds(new Set());
      await loadData();
    } catch (err: any) {
      toast.error(err.message || 'Erro ao reativar lote.');
    } finally {
      setBatchLoading(false);
    }
  }

  // Filtragem da lista
  const filteredItems = useMemo(() => {
    if (!data?.items) return [];
    return data.items.filter((item) => {
      // Filtro de status
      if (filterStatus === 'oficiais' && !item.isDaListaOficial) {
        return false;
      }
      if (filterStatus === 'pendente' && item.statusReativacao !== 'pendente') {
        return false;
      }
      if (filterStatus === 'reativado' && item.statusReativacao !== 'reativado') {
        return false;
      }

      // Busca textual
      if (!search.trim()) return true;
      const q = search.toLowerCase();
      const nome = (item.clienteNome || '').toLowerCase();
      const cpf = (item.clienteCpfCnpj || '').replace(/\D/g, '');
      const policy = (item.policyNumber || '').toLowerCase();
      const cotId = item.cotacaoId.toLowerCase();

      return (
        nome.includes(q) ||
        cpf.includes(q.replace(/\D/g, '')) ||
        policy.includes(q) ||
        cotId.includes(q)
      );
    });
  }, [data, search, filterStatus]);

  // ponytail: pagina no navegador; a rota ainda devolve a lista inteira
  const totalPages = Math.max(1, Math.ceil(filteredItems.length / PAGE_SIZE));
  const paginaAtual = Math.min(page, totalPages);
  const pageItems = filteredItems.slice((paginaAtual - 1) * PAGE_SIZE, paginaAtual * PAGE_SIZE);

  return (
    <div className="space-y-6 pb-12">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <h1 className="text-[1.375rem] font-bold text-gray-900">Cancelamentos indevidos</h1>
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={loadData}
            disabled={loading}
            className="act act-secondary"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            <span>Atualizar</span>
          </button>

          {selectedIds.size > 0 && (
            <button
              onClick={handleReativarBatch}
              disabled={batchLoading}
              className="act act-primary"
            >
              {batchLoading ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <RotateCcw size={14} />
              )}
              <span>Reativar Selecionados ({selectedIds.size})</span>
            </button>
          )}
        </div>
      </div>

      <details className="text-sm text-gray-600">
        <summary className="cursor-pointer font-medium text-[var(--primary)]">Como funciona a retomada</summary>
        <p className="mt-2 max-w-[65ch]">
          Reativar restabelece a proposta e a apólice, restaura as comissões e gera no Asaas uma cobrança somente do saldo
          faltante, com vencimentos na mesma cadência das parcelas já pagas.
        </p>
      </details>

      {data?.kpis && (
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 rounded-[0.875rem] border border-gray-200 bg-white p-4">
          <div>
            <dt className="text-xs font-medium text-gray-500">Já pago pelos clientes</dt>
            <dd className="text-2xl font-bold tabular-nums text-emerald-700">{formatCurrency(data.kpis.totalValorPago)}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-gray-500">Saldo a cobrar</dt>
            <dd className="text-2xl font-bold tabular-nums text-amber-700">{formatCurrency(data.kpis.totalSaldoFaltante)}</dd>
          </div>
        </dl>
      )}

      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2">
        <div className="relative flex-1 max-w-xl">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            placeholder="Buscar por segurado, CPF, apólice ou cotação..."
            aria-label="Buscar contrato"
            className="form-input w-full !pl-9"
          />
        </div>
        <div className="flex gap-2 flex-wrap">
          {([
            ['todos', 'Todos', data?.items.length],
            ['oficiais', 'Lista oficial', data?.items.filter((i) => i.isDaListaOficial).length],
            ['pendente', 'Pendentes', data?.kpis.totalPendentes],
            ['reativado', 'Reativados', data?.kpis.totalReativados],
          ] as const).map(([id, rotulo, total]) => (
            <button
              key={id}
              type="button"
              aria-pressed={filterStatus === id}
              onClick={() => { setFilterStatus(id); setPage(1); }}
              className={`act ${filterStatus === id ? 'act-primary' : 'act-secondary'}`}
            >
              {rotulo} <span className="tabular-nums opacity-80">{total ?? 0}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="bg-white border border-gray-200 rounded-[0.875rem] overflow-x-auto">
        {loading ? (
          <div className="p-12 flex flex-col items-center justify-center text-center gap-3">
            <Loader2 size={32} className="animate-spin text-[var(--primary)]" />
            <span className="text-sm text-gray-600">Carregando contratos...</span>
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="p-12 text-center space-y-1">
            <p className="text-sm font-bold text-gray-800">Nenhum contrato encontrado</p>
            <p className="text-xs text-gray-500">Ajuste a busca ou o filtro.</p>
          </div>
        ) : (
          <table className="table-cards w-full text-left text-sm">
            <thead className="border-b border-gray-200 text-xs text-gray-600">
              <tr>
                <th className="px-4 py-3 font-medium">
                  <label className="flex items-center gap-3">
                    <input
                      type="checkbox"
                      checked={pageItems.every((i) => selectedIds.has(i.cotacaoId))}
                      onChange={() => toggleSelectAll(pageItems)}
                      title="Selecionar os contratos desta página"
                      aria-label="Selecionar os contratos desta página"
                    />
                    Segurado
                  </label>
                </th>
                <th className="px-4 py-3 font-medium text-right">Contratado</th>
                <th className="px-4 py-3 font-medium text-right">Pago</th>
                <th className="px-4 py-3 font-medium text-right">Saldo</th>
                <th className="px-4 py-3 font-medium">Situação</th>
                <th className="px-4 py-3 font-medium text-right">Ação</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {pageItems.map((item) => {
                const isExpanded = expandedIds.has(item.cotacaoId);
                const busy = actionLoadingId === item.cotacaoId;
                const reativado = item.statusReativacao === 'reativado';
                const apolice = apoliceLegivel(item.policyNumber);
                const proxima = item.qtdParcelasRestantes > 0 ? item.datasProjetadasRestantes[0] : undefined;

                return (
                  <Fragment key={item.cotacaoId}>
                    <tr className="align-top hover:bg-gray-50">
                      <td data-label="Segurado" className="px-4 py-3">
                        <label className="flex !items-start !justify-start gap-3 text-left">
                          <input
                            type="checkbox"
                            className="mt-1 shrink-0"
                            checked={selectedIds.has(item.cotacaoId)}
                            onChange={() => toggleSelect(item.cotacaoId)}
                            aria-label={`Selecionar ${item.clienteNome}`}
                          />
                          <span className="min-w-0">
                            <span className="block font-medium text-gray-900 break-words">{item.clienteNome}</span>
                            <span className="block text-xs text-gray-500 tabular-nums">
                              {item.clienteCpfCnpj ? formatarDocumento(item.clienteCpfCnpj) : 'CPF não informado'}
                              {' · '}
                              <Link href={`/admin/cotacoes/${item.cotacaoId}`} className="text-[var(--primary)] hover:underline">
                                #{item.cotacaoId.slice(0, 8).toUpperCase()}
                              </Link>
                              {apolice && ` · Apólice ${apolice}`}
                              {item.isDaListaOficial && ' · Lista oficial'}
                            </span>
                          </span>
                        </label>
                      </td>
                      <td data-label="Contratado" className="px-4 py-3 text-right tabular-nums">
                        <div>
                          <span className="block text-gray-900">{formatCurrency(item.valorTotalContratado)}</span>
                          <span className="block text-xs text-gray-500">em {item.totalParcelasContratadas}x</span>
                        </div>
                      </td>
                      <td data-label="Pago" className="px-4 py-3 text-right tabular-nums">
                        <div>
                          <span className="block text-gray-900">{formatCurrency(item.totalPago)}</span>
                          <span className="block text-xs text-gray-500">{item.parcelasPagasCount} de {item.totalParcelasContratadas}</span>
                        </div>
                      </td>
                      <td data-label="Saldo" className="px-4 py-3 text-right tabular-nums">
                        <div>
                          <span className="block font-bold text-gray-900">{formatCurrency(item.saldoFaltante)}</span>
                          {proxima && <span className="block text-xs text-gray-500">vence {proxima.dueDateFormatted}</span>}
                        </div>
                      </td>
                      <td data-label="Situação" className="px-4 py-3">
                        <span className={`selo ${reativado ? 'selo-sucesso' : 'selo-atencao'}`}>{reativado ? 'Reativado' : 'Pendente'}</span>
                      </td>
                      <td data-label="Ação" className="px-4 py-3">
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => handleReativar(item)}
                            disabled={busy}
                            className={`act act-sm ${reativado ? 'act-link' : 'act-secondary'}`}
                            title={reativado ? 'Gerar a cobrança novamente' : 'Reativar a cobrança do saldo faltante'}
                          >
                            {busy ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />}
                            {reativado ? 'Regerar' : 'Reativar'}
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleExpand(item.cotacaoId)}
                            aria-expanded={isExpanded}
                            aria-label={isExpanded ? 'Recolher parcelas' : 'Ver parcelas'}
                            className="act act-sm act-link"
                          >
                            {isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                          </button>
                        </div>
                      </td>
                    </tr>
                    {isExpanded && (
                      <tr>
                        <td data-label="" colSpan={6} className="p-4 bg-gray-50">
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                            <div className="space-y-1">
                              <span className="block font-bold text-gray-900">Parcelas pagas ({item.parcelasPagas.length})</span>
                              {item.parcelasPagas.length === 0 && <p className="text-gray-500">Nenhuma parcela paga.</p>}
                              {item.parcelasPagas.map((p) => (
                                <div key={p.id} className="flex justify-between gap-3 border-b border-gray-200 py-1 tabular-nums">
                                  <span>Parcela {p.numero} · {formatCurrency(p.amount)}</span>
                                  <span className="text-gray-500">{p.paidAt ? `paga em ${formatDate(p.paidAt)}` : `venceu em ${formatDate(p.dueDate)}`}</span>
                                </div>
                              ))}
                            </div>
                            <div className="space-y-1">
                              <span className="block font-bold text-gray-900">A cobrar ({item.datasProjetadasRestantes.length})</span>
                              {item.datasProjetadasRestantes.map((proj) => (
                                <div key={proj.numero} className="flex justify-between gap-3 border-b border-gray-200 py-1 tabular-nums">
                                  <span>Parcela {proj.numero} de {item.totalParcelasContratadas}</span>
                                  <span className="text-gray-500">novo vencimento {proj.dueDateFormatted}</span>
                                </div>
                              ))}
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {!loading && filteredItems.length > 0 && (
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 text-sm text-gray-600">
          <span>
            {(paginaAtual - 1) * PAGE_SIZE + 1} a {(paginaAtual - 1) * PAGE_SIZE + pageItems.length} de {filteredItems.length}
          </span>
          <div className="flex items-center gap-2">
            <button type="button" className="act act-secondary" disabled={paginaAtual === 1} onClick={() => setPage(paginaAtual - 1)}>Anterior</button>
            <span className="tabular-nums">{paginaAtual} / {totalPages}</span>
            <button type="button" className="act act-secondary" disabled={paginaAtual === totalPages} onClick={() => setPage(paginaAtual + 1)}>Próxima</button>
          </div>
        </div>
      )}

      {/* Modal de Sucesso com Link de Fatura */}
      {resultModal?.isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs">
          <div className="bg-white rounded-2xl border border-gray-200 shadow-xl max-w-md w-full p-6 space-y-4 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center gap-2.5 text-emerald-800">
              <span className="p-2 rounded-xl bg-emerald-100 text-emerald-800">
                <CheckCircle2 size={24} />
              </span>
              <h3 className="font-bold text-gray-900 text-base">{resultModal.title}</h3>
            </div>

            <p className="text-xs text-gray-600 leading-relaxed">{resultModal.message}</p>

            {resultModal.linkBoleto && (
              <div className="p-3 bg-gray-50 border border-gray-200 rounded-xl space-y-2">
                <span className="text-xs font-semibold text-gray-500 uppercase tracking-wider block">
                  Link de Pagamento Gerado (Asaas):
                </span>
                <div className="flex items-center gap-2">
                  <a
                    href={resultModal.linkBoleto}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs font-bold text-[var(--primary)] hover:underline truncate flex-1"
                  >
                    {resultModal.linkBoleto}
                  </a>
                  <button
                    onClick={() => {
                      if (resultModal.linkBoleto) {
                        navigator.clipboard.writeText(resultModal.linkBoleto);
                        toast.success('Link copiado!');
                      }
                    }}
                    className="p-1.5 rounded-lg border border-gray-300 hover:bg-gray-100 text-gray-600"
                    title="Copiar Link"
                  >
                    <Copy size={14} />
                  </button>
                </div>
              </div>
            )}

            <div className="pt-2 flex justify-end">
              <button
                onClick={() => setResultModal(null)}
                className="act act-primary"
              >
                Concluir
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
