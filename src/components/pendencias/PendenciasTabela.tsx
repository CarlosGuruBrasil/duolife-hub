'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  AlertTriangle,
  FileText,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
} from 'lucide-react';
import { apoliceLegivel, formatCurrency, formatDate, formatarDocumento } from '@/lib/format';
import type {
  PendenciaCancelamentoItem,
  PendenciaTab,
  PendenciasFiltros,
  PendenciasSortField,
  SituacaoContrato,
} from '@/types/pendencias-cancelamentos';
import { ParcelasAcordeao } from './ParcelasAcordeao';

export interface PendenciasTabelaProps {
  items: PendenciaCancelamentoItem[];
  tab: PendenciaTab;
  baseRoute: '/portal' | '/admin';
  orderBy?: PendenciasFiltros['orderBy'];
  orderDir?: PendenciasFiltros['orderDir'];
  onSort?: (campo: PendenciasSortField) => void;
  isLoading?: boolean;
}

export function PendenciasTabela({
  items,
  tab,
  baseRoute,
  orderBy = 'dias_atraso',
  orderDir = 'asc',
  onSort,
  isLoading = false,
}: PendenciasTabelaProps) {
  // Set of expanded cotacaoIds for accordion
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const renderSortIndicator = (campo: PendenciasSortField) => {
    if (orderBy !== campo) {
      return (
        <ArrowUpDown
          className="w-3.5 h-3.5 text-slate-400 group-hover:text-slate-600 transition-colors shrink-0 ml-1.5"
          aria-hidden="true"
        />
      );
    }
    return orderDir === 'asc' ? (
      <ArrowUp
        className="w-3.5 h-3.5 text-[var(--primary)] font-bold shrink-0 ml-1.5"
        aria-hidden="true"
      />
    ) : (
      <ArrowDown
        className="w-3.5 h-3.5 text-[var(--primary)] font-bold shrink-0 ml-1.5"
        aria-hidden="true"
      />
    );
  };

  const renderSituacaoBadge = (situacao: SituacaoContrato) => {
    switch (situacao) {
      case 'em_atraso_tolerancia':
        return (
          <span className="selo selo-atencao inline-flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
            Atraso (Tolerância)
          </span>
        );
      case 'em_atraso_critico':
        return (
          <span className="selo selo-perigo inline-flex items-center gap-1">
            <AlertTriangle className="w-3 h-3 text-rose-600" />
            Atraso crítico
          </span>
        );
      case 'cancelada':
        return (
          <span className="selo selo-perigo inline-flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-rose-600" />
            Cancelada
          </span>
        );
      default:
        return (
          <span className="selo selo-neutro">
            {situacao}
          </span>
        );
    }
  };

  // Loading skeleton
  if (isLoading) {
    return (
      <div
        className="bg-white border border-slate-200/80 rounded-2xl overflow-hidden shadow-xs"
        data-testid="tabela-loading-skeleton"
      >
        <div className="p-4 border-b border-slate-200 flex justify-between items-center bg-slate-50/50">
          <div className="h-4 bg-slate-200 rounded w-48 animate-pulse" />
          <div className="h-4 bg-slate-200 rounded w-24 animate-pulse" />
        </div>
        <div className="divide-y divide-slate-100">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="p-6 animate-pulse flex items-center justify-between">
              <div className="space-y-2">
                <div className="h-4 bg-slate-200 rounded w-64" />
                <div className="h-3 bg-slate-200 rounded w-40" />
              </div>
              <div className="h-6 bg-slate-200 rounded-full w-28" />
              <div className="h-4 bg-slate-200 rounded w-20" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  // Empty state
  if (items.length === 0) {
    return (
      <div
        className="bg-white border border-slate-200/80 rounded-2xl p-8 sm:p-14 text-center shadow-xs"
        data-testid="tabela-empty-state"
      >
        <div className="inline-flex items-center justify-center p-4 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-600 mb-4 shadow-2xs">
          {tab === 'em_atraso' ? (
            <CheckCircle2 className="w-9 h-9" />
          ) : (
            <FileText className="w-9 h-9 text-slate-400" />
          )}
        </div>
        <h3 className="text-base sm:text-lg font-bold text-slate-900 mb-1">
          {tab === 'em_atraso'
            ? 'Nenhuma contratação em atraso!'
            : tab === 'canceladas'
            ? 'Nenhuma contratação cancelada no filtro selecionado'
            : 'Nenhum registro encontrado'}
        </h3>
        <p className="text-sm text-slate-500 max-w-md mx-auto">
          {tab === 'em_atraso'
            ? 'Todas as parcelas e cobranças estão em dia ou não há contratos inadimplentes registrados no período.'
            : tab === 'canceladas'
            ? 'Não constam contratações canceladas para os filtros aplicados. Tente ajustar os parâmetros de busca.'
            : 'Tente alterar ou limpar os filtros de pesquisa para visualizar outros registros.'}
        </p>
      </div>
    );
  }

  return (
    <div className="bg-white rounded-[0.875rem] border border-slate-200 overflow-x-auto" data-testid="pendencias-tabela">
      <table className="table-cards w-full text-left text-sm">
          <thead className="border-b border-slate-200">
            <tr>
              <th className="px-4 py-3 text-left">
                <button type="button" onClick={() => onSort?.('cliente')} className="group inline-flex items-center text-xs font-medium text-slate-600" aria-label={'Ordenar por nome do cliente'}>
                  <span>Cliente</span>
                  {renderSortIndicator('cliente')}
                </button>
              </th>
              <th className="px-4 py-3 text-left">
                <button type="button" onClick={() => onSort?.('contratacao')} className="group inline-flex items-center text-xs font-medium text-slate-600" aria-label={'Ordenar por código de contratação ou apólice'}>
                  <span>Contrato</span>
                  {renderSortIndicator('contratacao')}
                </button>
              </th>
              <th className="px-4 py-3 text-left">
                <button type="button" onClick={() => onSort?.(tab === 'canceladas' ? 'data_cancelamento' : 'dias_atraso')} className="group inline-flex items-center text-xs font-medium text-slate-600" aria-label={tab === 'canceladas' ? 'Ordenar por data de cancelamento' : 'Ordenar por dias de atraso'}>
                  <span>Situação</span>
                  {renderSortIndicator(tab === 'canceladas' ? 'data_cancelamento' : 'dias_atraso')}
                </button>
              </th>
              <th className="px-4 py-3 text-right">
                <button type="button" onClick={() => onSort?.('valor')} className="group inline-flex items-center text-xs font-medium text-slate-600" aria-label={'Ordenar por valor total'}>
                  <span>Valor</span>
                  {renderSortIndicator('valor')}
                </button>
              </th>
              <th className="px-4 py-3 text-left">
                <button type="button" onClick={() => onSort?.('corretora')} className="group inline-flex items-center text-xs font-medium text-slate-600" aria-label={'Ordenar por corretora ou parceiro'}>
                  <span>Vendedor</span>
                  {renderSortIndicator('corretora')}
                </button>
              </th>
              <th className="px-4 py-3 text-right">
                <button type="button" onClick={() => onSort?.('vencimento')} className="group inline-flex items-center text-xs font-medium text-slate-600" aria-label={'Ordenar por data de vencimento mais antiga'}>
                  <span>Vencimento</span>
                  {renderSortIndicator('vencimento')}
                </button>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {items.map((item) => {
              const isExpanded = expandedIds.has(item.cotacaoId);
              const linkDestino =
                item.tipoRegistro === 'venda' && item.saleId
                  ? `${baseRoute}/vendas/${item.saleId}`
                  : `${baseRoute}/cotacoes/${item.cotacaoId}`;
              const apolice = apoliceLegivel(item.policyNumber);
              const vendedor = item.vendedorNome || item.managerNome || 'Venda direta';
              const empresa = item.corretoraNome || item.partnerNome;
              const cancelada = item.situacaoContrato === 'cancelada';

              return (
                <React.Fragment key={item.id}>
                  <tr className="align-top hover:bg-slate-50" data-testid={`linha-pendencia-${item.cotacaoId}`}>
                    <td className="px-4 py-3">
                      <Link href={linkDestino} className="font-medium text-slate-900 hover:underline break-words">
                        {item.clientName}
                      </Link>
                      <div className="text-xs text-slate-500 tabular-nums">
                        <span className="block whitespace-nowrap">{formatarDocumento(item.clientCpfCnpj)}</span>
                        {item.clientPhone && <span className="block whitespace-nowrap">{item.clientPhone}</span>}
                      </div>
                    </td>
                    <td data-label="Contrato" className="px-4 py-3">
                      <div>
                        <span className="block text-slate-900">{item.productName || 'Seguro RC Profissional'}</span>
                        <Link href={linkDestino} className="text-xs tabular-nums text-[var(--primary)] hover:underline" title="Abrir a contratação">
                          #{item.cotacaoId.slice(0, 8).toUpperCase()}
                        </Link>
                        {apolice && <span className="text-xs text-slate-500"> · Apólice {apolice}</span>}
                      </div>
                    </td>
                    <td data-label="Situação" className="px-4 py-3">
                      <div className="flex flex-col items-start gap-1">
                        {renderSituacaoBadge(item.situacaoContrato)}
                        <span className="text-xs text-slate-500">
                          {cancelada
                            ? item.motivoCancelamento || 'Inadimplência'
                            : item.maiorDiasAtraso > 0
                            ? `${item.maiorDiasAtraso} ${item.maiorDiasAtraso === 1 ? 'dia' : 'dias'} de atraso`
                            : 'Sem atraso'}
                        </span>
                      </div>
                    </td>
                    <td data-label="Valor" className="px-4 py-3 text-right tabular-nums">
                      <div>
                        <span className="block font-bold text-slate-900">{formatCurrency(item.valorTotalContratacao)}</span>
                        {item.valorTotalAtraso > 0 ? (
                          <span className="block whitespace-nowrap text-xs text-rose-700">{formatCurrency(item.valorTotalAtraso)} em atraso</span>
                        ) : cancelada && item.valorRecebidoAntesCancelamento ? (
                          <span className="block text-xs text-slate-500">{formatCurrency(item.valorRecebidoAntesCancelamento)} recebido</span>
                        ) : null}
                      </div>
                    </td>
                    <td data-label="Vendedor" className="px-4 py-3">
                      <div>
                        <span className="block text-slate-900">{vendedor}</span>
                        {empresa && empresa !== vendedor && <span className="block text-xs text-slate-500">{empresa}</span>}
                      </div>
                    </td>
                    <td data-label="Vencimento" className="px-4 py-3 text-right tabular-nums">
                      <div className="flex flex-col items-end">
                        <span className="text-slate-900">
                          {cancelada
                            ? `Cancelada ${formatDate(item.dataCancelamento)}`
                            : item.dataVencimentoMaisAntiga
                            ? formatDate(item.dataVencimentoMaisAntiga)
                            : '—'}
                        </span>
                        {!cancelada && item.dataLimiteCancelamentoMaisCritica && (
                          <span className="text-xs text-rose-700">Limite {formatDate(item.dataLimiteCancelamentoMaisCritica)}</span>
                        )}
                        <button
                          type="button"
                          onClick={() => toggleExpand(item.cotacaoId)}
                          aria-expanded={isExpanded}
                          aria-controls={`acordeao-detalhe-${item.cotacaoId}`}
                          aria-label={`${isExpanded ? 'Recolher' : 'Expandir'} parcelas da cotação #${item.cotacaoId.slice(0, 8)}`}
                          className="act act-sm act-link mt-1"
                        >
                          {isExpanded ? 'Ocultar' : `Parcelas (${item.parcelas.length})`}
                          {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </td>
                  </tr>
                  {isExpanded && (
                    <tr id={`acordeao-detalhe-${item.cotacaoId}`}>
                      <td data-label="" colSpan={6} className="p-4 bg-slate-50">
                        <ParcelasAcordeao parcelas={item.parcelas} cotacaoId={item.cotacaoId} policyNumber={item.policyNumber} />
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
      </table>
    </div>
  );
}

export default PendenciasTabela;
