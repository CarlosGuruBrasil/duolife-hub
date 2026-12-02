'use client';

import React from 'react';
import { formatCurrency } from '@/lib/format';
import type { PendenciasKPIs } from '@/types/pendencias-cancelamentos';

export interface PendenciasKpiCardsProps {
  kpis: PendenciasKPIs;
  isLoading?: boolean;
}

/** Só os valores em dinheiro: as quantidades já aparecem nas abas. */
export function PendenciasKpiCards({ kpis, isLoading = false }: PendenciasKpiCardsProps) {
  if (isLoading) {
    return <div className="h-20 rounded-[0.875rem] border border-gray-200 bg-white animate-pulse" data-testid="kpis-loading-skeleton" />;
  }

  return (
    <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 rounded-[0.875rem] border border-gray-200 bg-white p-4" data-testid="kpis-grid">
      <div data-testid="kpi-total-em-atraso">
        <dt className="text-xs font-medium text-gray-500">Parcelas vencidas em aberto</dt>
        <dd className="text-2xl font-bold tabular-nums text-rose-700">{formatCurrency(kpis.valorTotalEmAtraso)}</dd>
      </div>
      <div data-testid="kpi-valor-original-cancelado">
        <dt className="text-xs font-medium text-gray-500">Valor contratado das canceladas (não é prejuízo líquido)</dt>
        <dd className="text-2xl font-bold tabular-nums text-gray-900">{formatCurrency(kpis.valorOriginalTotalCanceladas)}</dd>
      </div>
    </dl>
  );
}

export default PendenciasKpiCards;
