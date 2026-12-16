'use client';

import { DateFilterInput } from '@/components/common/DateFilterInput';
import React, { useTransition } from 'react';
import { useRouter, useSearchParams, usePathname } from 'next/navigation';
import { Calendar, Filter, RotateCcw } from 'lucide-react';
import { DATE_PRESET_OPTIONS, PeriodPreset } from '@/lib/date-filters';
import {
  STATUS_GERAL_OPTIONS,
  STATUS_PAGAMENTO_OPTIONS,
} from '@/lib/status-matrix';
import { FiltrosDeData } from '@/components/common/FiltrosDeData';
import { chavesDeData } from '@/lib/filtros-data';

interface Option {
  id: string;
  name: string;
}

interface PortalVendasAdvancedFiltersProps {
  products: Option[];
  statusLabels: Record<string, string>;
  isOpen: boolean;
}

export function PortalVendasAdvancedFilters({
  products,
  statusLabels,
  isOpen,
}: PortalVendasAdvancedFiltersProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [, startTransition] = useTransition();

  const currentStatusRaw = (searchParams.get('status') || '').toLowerCase().trim();
  const currentStatus =
    currentStatusRaw === 'active'
      ? 'ativa'
      : currentStatusRaw === 'cancelled'
        ? 'cancelada'
        : currentStatusRaw === 'expired'
          ? 'expirada'
          : currentStatusRaw === 'suspended'
            ? 'suspensa'
            : currentStatusRaw;
  const currentStatusGeral = (searchParams.get('statusGeral') || '').toLowerCase().trim();
  const currentStatusPagamento = (searchParams.get('statusPagamento') || '').toLowerCase().trim();
  const currentProduct = searchParams.get('productId') || '';
  const currentPreset: PeriodPreset =
    (searchParams.get('periodPreset') as PeriodPreset) ||
    (searchParams.get('startDate') || searchParams.get('endDate') ? 'custom' : '30d');
  const currentStart = searchParams.get('startDate') || '';
  const currentEnd = searchParams.get('endDate') || '';

  const groupedStatusOptions = React.useMemo(() => {
    const clientStatusKeys = ['vigente', 'cancelado', 'expirado'];
    const seen = new Set<string>();
    const clientOptions: { value: string; label: string }[] = [];
    const policyOptions: { value: string; label: string }[] = [];

    for (const [key, label] of Object.entries(statusLabels || {})) {
      if (!seen.has(label)) {
        seen.add(label);
        const lowerKey = key.toLowerCase();
        if (clientStatusKeys.includes(lowerKey)) {
          clientOptions.push({ value: lowerKey, label });
        } else {
          policyOptions.push({ value: lowerKey, label });
        }
      }
    }
    return { clientOptions, policyOptions };
  }, [statusLabels]);

  if (!isOpen) return null;

  const updateParam = (key: string, value: string) => {
    const params = new URLSearchParams(searchParams.toString());
    if (value && value !== 'all') {
      params.set(key, value);
    } else {
      params.delete(key);
    }
    params.set('page', '1');

    startTransition(() => {
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    });
  };

  const handleDatePresetChange = (preset: string) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set('periodPreset', preset);
    if (preset !== 'custom') {
      params.delete('startDate');
      params.delete('endDate');
    }
    params.set('page', '1');

    startTransition(() => {
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    });
  };

  const handleCustomDateChange = (start: string, end: string) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set('periodPreset', 'custom');
    if (start) params.set('startDate', start);
    else params.delete('startDate');

    if (end) params.set('endDate', end);
    else params.delete('endDate');

    params.set('page', '1');

    startTransition(() => {
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    });
  };

  const handleResetAdvanced = () => {
    const params = new URLSearchParams(searchParams.toString());
    params.delete('status');
    params.delete('statusGeral');
    params.delete('statusPagamento');
    params.delete('productId');
    params.delete('startDate');
    params.delete('endDate');
    chavesDeData().forEach((chave) => params.delete(chave));
    // Volta para o período padrão dos últimos 30 dias
    params.set('periodPreset', '30d');
    params.set('page', '1');

    startTransition(() => {
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    });
  };

  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-xs transition-all animate-in fade-in duration-150">
      <div className="flex items-center justify-between pb-3 mb-4 border-b border-gray-100">
        <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-gray-500">
          <Filter className="h-3.5 w-3.5 text-[var(--primary)]" />
          <span>Filtros Avançados de Vendas</span>
        </div>
        <button
          type="button"
          onClick={handleResetAdvanced}
          className="inline-flex items-center gap-1 text-xs font-semibold text-gray-500 hover:text-rose-600 transition-colors cursor-pointer"
        >
          <RotateCcw className="h-3 w-3" />
          <span>Restaurar filtros</span>
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        {/* 1. Status do Cliente / Venda */}
        <div>
          <label className="block text-xs font-semibold text-gray-700 mb-1.5">
            Status do Cliente / Apólice
          </label>
          <select
            value={currentStatus}
            onChange={(e) => updateParam('status', e.target.value)}
            className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs text-gray-800 font-medium focus:border-[var(--primary)] focus:outline-hidden focus:ring-2 focus:ring-[var(--primary)]/10 cursor-pointer"
          >
            <option value="">Todos os status</option>
            {groupedStatusOptions.clientOptions.length > 0 && (
              <optgroup label="Status do Cliente (Principal)">
                {groupedStatusOptions.clientOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </optgroup>
            )}
            {groupedStatusOptions.policyOptions.length > 0 && (
              <optgroup label="Status da Apólice">
                {groupedStatusOptions.policyOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>

        {/* 2. Status Geral */}
        <div>
          <label className="block text-xs font-semibold text-gray-700 mb-1.5">
            Status Geral
          </label>
          <select
            value={currentStatusGeral}
            onChange={(e) => updateParam('statusGeral', e.target.value)}
            className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs text-gray-800 font-medium focus:border-[var(--primary)] focus:outline-hidden focus:ring-2 focus:ring-[var(--primary)]/10 cursor-pointer"
          >
            <option value="">Todos os status gerais</option>
            {STATUS_GERAL_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {/* 3. Status de Pagamento */}
        <div>
          <label className="block text-xs font-semibold text-gray-700 mb-1.5">
            Status de Pagamento
          </label>
          <select
            value={currentStatusPagamento}
            onChange={(e) => updateParam('statusPagamento', e.target.value)}
            className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs text-gray-800 font-medium focus:border-[var(--primary)] focus:outline-hidden focus:ring-2 focus:ring-[var(--primary)]/10 cursor-pointer"
          >
            <option value="">Todos os status de pagamento</option>
            {STATUS_PAGAMENTO_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {/* 4. Produto Contratado */}
        <div>
          <label className="block text-xs font-semibold text-gray-700 mb-1.5">
            Produto Contratado
          </label>
          <select
            value={currentProduct}
            onChange={(e) => updateParam('productId', e.target.value)}
            className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs text-gray-800 font-medium focus:border-[var(--primary)] focus:outline-hidden focus:ring-2 focus:ring-[var(--primary)]/10 cursor-pointer"
          >
            <option value="">Todos os produtos</option>
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        {/* Período de Emissão */}
        <div>
          <label className="block text-xs font-semibold text-gray-700 mb-1.5">
            Data da venda (registro)
          </label>
          <select
            value={currentPreset}
            onChange={(e) => handleDatePresetChange(e.target.value)}
            className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs text-gray-800 font-medium focus:border-[var(--primary)] focus:outline-hidden focus:ring-2 focus:ring-[var(--primary)]/10 cursor-pointer"
          >
            {DATE_PRESET_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Inputs Customizados de Data quando 'Personalizado' estiver ativo */}
      {currentPreset === 'custom' && (
        <div className="mt-4 pt-3 border-t border-gray-100 grid grid-cols-1 sm:grid-cols-2 gap-4 animate-in fade-in duration-100">
          <div>
            <label className="block text-xs font-semibold text-gray-600 mb-1 flex items-center gap-1.5">
              <Calendar className="h-3.5 w-3.5 text-gray-400" />
              <span>Data Inicial</span>
            </label>
            <DateFilterInput
              value={currentStart}
              onCommit={(valor) => handleCustomDateChange(valor, currentEnd)}
              className="w-full rounded-xl border border-gray-200 bg-white px-3 py-1.5 text-xs text-gray-800 font-medium focus:border-[var(--primary)] focus:outline-hidden"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-gray-600 mb-1 flex items-center gap-1.5">
              <Calendar className="h-3.5 w-3.5 text-gray-400" />
              <span>Data Final</span>
            </label>
            <DateFilterInput
              value={currentEnd}
              onCommit={(valor) => handleCustomDateChange(currentStart, valor)}
              className="w-full rounded-xl border border-gray-200 bg-white px-3 py-1.5 text-xs text-gray-800 font-medium focus:border-[var(--primary)] focus:outline-hidden"
            />
          </div>
        </div>
      )}
      <FiltrosDeData abrirPeriodo />
    </div>
  );
}
