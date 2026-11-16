'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  GitCompareArrows,
  RefreshCw,
  Search,
  CheckCircle2,
  AlertTriangle,
  RotateCcw,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Loader2,
  X,
} from 'lucide-react';
import type { AsaasSyncReviewRow } from '@/lib/asaas-sync-review';
import { formatDateTime, formatStatusLabel } from '@/lib/format';
import { toast } from '@/components/ui/toast';

type StatusFilter = 'pendente' | 'revisado' | 'todos';

const SOURCE_LABEL: Record<string, string> = {
  lote: 'Lote (Cotações)',
  lote_pendencias: 'Lote (Pendências)',
  manual_admin: 'Manual (Admin)',
  manual_portal: 'Manual (Portal)',
};

interface ListResponse {
  ok: boolean;
  items: AsaasSyncReviewRow[];
  total: number;
  pendingTotal: number;
  page: number;
  pageSize: number;
  error?: string;
}

function formatValue(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

export function RevisaoSyncAsaasView({ initialRunId }: { initialRunId: string | null }) {
  const [status, setStatus] = useState<StatusFilter>('pendente');
  const [source, setSource] = useState('');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [runId, setRunId] = useState<string | null>(initialRunId);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<ListResponse | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ status, page: String(page), pageSize: '25' });
      if (source) params.set('source', source);
      if (query) params.set('q', query);
      if (runId) params.set('runId', runId);
      const res = await fetch(`/api/admin/sync/asaas/revisoes?${params.toString()}`, { cache: 'no-store' });
      const body = (await res.json().catch(() => ({}))) as ListResponse;
      if (!res.ok || !body.ok) throw new Error(body.error || 'Falha ao carregar revisões');
      setData(body);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Falha ao carregar revisões');
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [status, source, query, runId, page]);

  useEffect(() => {
    load();
  }, [load]);

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  async function updateReview(id: string, reviewed: boolean, outcome?: 'ok' | 'problema') {
    setSavingId(id);
    try {
      const res = await fetch(`/api/admin/sync/asaas/revisoes/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reviewed, outcome: outcome ?? null, note: notes[id] ?? null }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.ok) throw new Error(body.error || 'Falha ao salvar');
      toast.success(reviewed ? 'Revisão registrada.' : 'Revisão reaberta.');
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Falha ao salvar');
    } finally {
      setSavingId(null);
    }
  }

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="space-y-6 pb-12">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-gray-200 pb-5">
        <div className="flex items-center gap-2">
          <span className="p-2 rounded-xl bg-emerald-50 text-emerald-800 border border-emerald-200">
            <GitCompareArrows size={20} />
          </span>
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-gray-900">Revisão da Sincronização Asaas</h1>
            <p className="text-xs sm:text-sm text-gray-600">
              Cada cotação/venda cujo dado local mudou numa sincronização aparece aqui com o antes e o depois, para conferência caso a caso.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={load}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-gray-300 bg-white text-xs font-semibold text-gray-700 hover:bg-gray-50 focus-visible:outline-2 focus-visible:outline-[#0e4a5a] disabled:opacity-50 min-h-[44px] shrink-0"
        >
          <RefreshCw size={14} className={loading ? 'animate-spin motion-reduce:animate-none' : ''} />
          <span>Atualizar</span>
        </button>
      </div>

      <div className="bg-white border border-gray-200 rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Situação da revisão">
          {(['pendente', 'revisado', 'todos'] as StatusFilter[]).map((s) => (
            <button
              key={s}
              type="button"
              role="tab"
              aria-selected={status === s}
              onClick={() => {
                setStatus(s);
                setPage(1);
              }}
              className={`px-3 py-2 rounded-xl text-xs font-bold border min-h-[44px] focus-visible:outline-2 focus-visible:outline-[#0e4a5a] ${
                status === s ? 'bg-[#0e4a5a] text-white border-[#0e4a5a]' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
              }`}
            >
              {s === 'pendente' ? `Pendentes${data ? ` (${data.pendingTotal})` : ''}` : s === 'revisado' ? 'Revisados' : 'Todos'}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-[1fr_220px] gap-2">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setQuery(search.trim());
              setPage(1);
            }}
            className="relative"
          >
            <label htmlFor="rev-search" className="sr-only">Buscar por cliente ou ID da cotação</label>
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" aria-hidden />
            <input
              id="rev-search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por cliente ou ID da cotação e pressionar Enter"
              className="w-full h-11 pl-9 pr-3 text-xs bg-white border border-gray-300 rounded-xl focus:outline-hidden focus:border-[#0e4a5a] focus:ring-1 focus:ring-[#0e4a5a]"
            />
          </form>
          <div>
            <label htmlFor="rev-source" className="sr-only">Origem</label>
            <select
              id="rev-source"
              value={source}
              onChange={(e) => {
                setSource(e.target.value);
                setPage(1);
              }}
              className="w-full h-11 px-3 text-xs bg-white border border-gray-300 rounded-xl focus:outline-hidden focus:border-[#0e4a5a] focus:ring-1 focus:ring-[#0e4a5a]"
            >
              <option value="">Todas as origens</option>
              {Object.entries(SOURCE_LABEL).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </div>
        </div>

        {runId && (
          <div className="flex items-center gap-2 text-xs bg-amber-50 border border-amber-200 text-amber-800 rounded-xl px-3 py-2">
            <span>Filtrando pela execução <code className="font-mono">{runId.slice(0, 8)}</code></span>
            <button
              type="button"
              onClick={() => {
                setRunId(null);
                setPage(1);
              }}
              className="ml-auto inline-flex items-center gap-1 font-semibold hover:underline min-h-[32px]"
            >
              <X size={12} /> Limpar
            </button>
          </div>
        )}
      </div>

      {loading && !data ? (
        <div className="flex items-center justify-center py-16 text-gray-600 text-sm gap-2">
          <Loader2 size={16} className="animate-spin motion-reduce:animate-none" /> Carregando…
        </div>
      ) : !data || data.items.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-2xl p-10 text-center text-sm text-gray-600">
          Nenhuma alteração {status === 'pendente' ? 'pendente de revisão' : 'encontrada'}.
        </div>
      ) : (
        <ul className="space-y-3">
          {data.items.map((item) => {
            const open = expanded.has(item.id);
            const reviewed = Boolean(item.reviewed_at);
            const resultError = typeof item.result?.error === 'string' ? item.result.error : null;
            return (
              <li key={item.id} className="bg-white border border-gray-200 rounded-2xl">
                <button
                  type="button"
                  onClick={() => toggle(item.id)}
                  aria-expanded={open}
                  className="w-full text-left p-4 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4 rounded-2xl hover:bg-gray-50 focus-visible:outline-2 focus-visible:outline-[#0e4a5a]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-sm text-gray-900 truncate">{item.client_name || 'Cliente sem nome'}</span>
                      <span className="text-[11px] px-2 py-0.5 rounded-md border border-gray-200 bg-gray-50 text-gray-700">
                        {SOURCE_LABEL[item.source] || item.source}
                      </span>
                      {reviewed ? (
                        <span className={`text-[11px] px-2 py-0.5 rounded-md border ${item.review_outcome === 'problema' ? 'bg-red-50 border-red-200 text-red-800' : 'bg-emerald-50 border-emerald-200 text-emerald-800'}`}>
                          {item.review_outcome === 'problema' ? 'Problema' : 'Conferido'} · {item.reviewed_by}
                        </span>
                      ) : (
                        <span className="text-[11px] px-2 py-0.5 rounded-md border bg-amber-50 border-amber-200 text-amber-800">Pendente</span>
                      )}
                    </div>
                    <div className="text-xs text-gray-600 mt-1">
                      {formatDateTime(item.created_at)} · {item.changes.length} campo(s) alterado(s)
                      {item.triggered_by ? ` · por ${item.triggered_by}` : ''}
                    </div>
                  </div>
                  <div className="text-xs text-gray-800 shrink-0">
                    <span className="font-semibold">{formatStatusLabel(item.status_before)}</span>
                    <span className="mx-1 text-gray-500">→</span>
                    <span className="font-semibold">{formatStatusLabel(item.status_after)}</span>
                  </div>
                  {open ? <ChevronUp size={16} className="text-gray-500 shrink-0" /> : <ChevronDown size={16} className="text-gray-500 shrink-0" />}
                </button>

                {open && (
                  <div className="border-t border-gray-200 p-4 space-y-4">
                    <div className="flex flex-wrap gap-3 text-xs">
                      <Link
                        href={`/admin/cotacoes/${item.cotacao_id}`}
                        className="inline-flex items-center gap-1 font-semibold text-[#0e4a5a] hover:underline"
                      >
                        Abrir cotação <ExternalLink size={12} />
                      </Link>
                      <span className="text-gray-500 font-mono">{item.cotacao_id}</span>
                    </div>

                    {resultError && (
                      <div className="text-xs bg-red-50 border border-red-200 text-red-800 rounded-xl px-3 py-2">
                        A sincronização terminou com erro: {resultError}
                      </div>
                    )}

                    <div className="overflow-x-auto rounded-xl border border-gray-200" tabIndex={0} aria-label="Campos alterados">
                      <table className="w-full text-xs">
                        <thead className="bg-gray-50 text-gray-700">
                          <tr>
                            <th scope="col" className="text-left font-semibold px-3 py-2">Campo</th>
                            <th scope="col" className="text-left font-semibold px-3 py-2">Antes</th>
                            <th scope="col" className="text-left font-semibold px-3 py-2">Depois</th>
                          </tr>
                        </thead>
                        <tbody>
                          {item.changes.map((c) => (
                            <tr key={c.path} className="border-t border-gray-100 align-top">
                              <td className="px-3 py-2 font-mono text-gray-800 whitespace-nowrap">{c.path}</td>
                              <td className="px-3 py-2 text-red-800 bg-red-50/40 break-all">{formatValue(c.before)}</td>
                              <td className="px-3 py-2 text-emerald-800 bg-emerald-50/40 break-all">{formatValue(c.after)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {reviewed && item.review_note && (
                      <p className="text-xs text-gray-700"><strong>Observação:</strong> {item.review_note}</p>
                    )}

                    {!reviewed ? (
                      <div className="space-y-2">
                        <label htmlFor={`note-${item.id}`} className="text-xs font-bold text-gray-800">Observação (opcional)</label>
                        <textarea
                          id={`note-${item.id}`}
                          rows={2}
                          maxLength={2000}
                          value={notes[item.id] ?? ''}
                          onChange={(e) => setNotes((prev) => ({ ...prev, [item.id]: e.target.value }))}
                          className="w-full px-3 py-2 text-xs bg-white border border-gray-300 rounded-xl focus:outline-hidden focus:border-[#0e4a5a] focus:ring-1 focus:ring-[#0e4a5a]"
                        />
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={savingId === item.id}
                            onClick={() => updateReview(item.id, true, 'ok')}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0e4a5a] text-white text-xs font-bold hover:bg-[#0b3b48] disabled:opacity-50 min-h-[44px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0e4a5a]"
                          >
                            <CheckCircle2 size={14} /> Conferido, está correto
                          </button>
                          <button
                            type="button"
                            disabled={savingId === item.id}
                            onClick={() => updateReview(item.id, true, 'problema')}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-red-300 bg-white text-red-800 text-xs font-bold hover:bg-red-50 disabled:opacity-50 min-h-[44px] focus-visible:outline-2 focus-visible:outline-red-700"
                          >
                            <AlertTriangle size={14} /> Marcar problema
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={savingId === item.id}
                        onClick={() => updateReview(item.id, false)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-gray-300 bg-white text-gray-700 text-xs font-semibold hover:bg-gray-50 disabled:opacity-50 min-h-[44px]"
                      >
                        <RotateCcw size={14} /> Reabrir revisão
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {data && data.total > data.pageSize && (
        <nav className="flex items-center justify-between text-xs text-gray-700" aria-label="Paginação">
          <button
            type="button"
            disabled={page <= 1 || loading}
            onClick={() => setPage((p) => p - 1)}
            className="px-3 py-2 rounded-xl border border-gray-300 bg-white disabled:opacity-50 min-h-[44px]"
          >
            Anterior
          </button>
          <span>Página {page} de {totalPages} · {data.total} registro(s)</span>
          <button
            type="button"
            disabled={page >= totalPages || loading}
            onClick={() => setPage((p) => p + 1)}
            className="px-3 py-2 rounded-xl border border-gray-300 bg-white disabled:opacity-50 min-h-[44px]"
          >
            Próxima
          </button>
        </nav>
      )}
    </div>
  );
}
