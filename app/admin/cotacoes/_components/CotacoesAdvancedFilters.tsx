'use client';

import { DateFilterInput } from '@/components/common/DateFilterInput';
import React, { useState, useEffect, useTransition } from 'react';
import { useRouter, useSearchParams, usePathname } from 'next/navigation';
import { Filter, RotateCcw, Loader2 } from 'lucide-react';
import { PeriodPreset } from '@/lib/date-filters';

import { maskCnpj } from '@/components/modals/masks';
import {
  STATUS_GERAL_OPTIONS,
  STATUS_PAGAMENTO_OPTIONS,
} from '@/lib/status-matrix';
import { STATUS_ASSINATURA_FILTER_OPTIONS } from '@/lib/assinatura-status';
import { FiltrosDeData } from '@/components/common/FiltrosDeData';
import { chavesDeData } from '@/lib/filtros-data';

export interface CorretoraOption {
  id: string;
  name: string;
  cnpj?: string | null;
}

export interface PartnerOption {
  id: string;
  name: string;
  corretoraId?: string | null;
}

interface Option {
  id: string;
  name: string;
}

interface CotacoesAdvancedFiltersProps {
  products: Option[];
  corretoras: CorretoraOption[];
  partners: PartnerOption[];
  statusLabels: Record<string, string>;
  isOpen: boolean;
}

export function CotacoesAdvancedFilters({
  products,
  corretoras,
  partners,
  statusLabels,
  isOpen,
}: CotacoesAdvancedFiltersProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();

  const [status, setStatus] = useState(searchParams.get('status') || '');
  const [statusGeral, setStatusGeral] = useState(searchParams.get('statusGeral') || '');
  const [statusPagamento, setStatusPagamento] = useState(searchParams.get('statusPagamento') || '');
  const [statusAssinatura, setStatusAssinatura] = useState(searchParams.get('statusAssinatura') || '');
  const [productId, setProductId] = useState(searchParams.get('productId') || '');
  const [corretoraId, setCorretoraId] = useState(searchParams.get('corretoraId') || '');
  const [partnerId, setPartnerId] = useState(searchParams.get('partnerId') || '');
  const [isRenewal, setIsRenewal] = useState(searchParams.get('isRenewal') || '');
  const [periodPreset, setPeriodPreset] = useState<PeriodPreset>(
    (searchParams.get('periodPreset') as PeriodPreset) || 'all'
  );
  const [startDate, setStartDate] = useState(searchParams.get('startDate') || '');
  const [endDate, setEndDate] = useState(searchParams.get('endDate') || '');

  useEffect(() => {
    setStatus(searchParams.get('status') || '');
    setStatusGeral(searchParams.get('statusGeral') || '');
    setStatusPagamento(searchParams.get('statusPagamento') || '');
    setStatusAssinatura(searchParams.get('statusAssinatura') || '');
    setProductId(searchParams.get('productId') || '');
    setCorretoraId(searchParams.get('corretoraId') || '');
    setPartnerId(searchParams.get('partnerId') || '');
    setIsRenewal(searchParams.get('isRenewal') || '');
    setPeriodPreset((searchParams.get('periodPreset') as PeriodPreset) || 'all');
    setStartDate(searchParams.get('startDate') || '');
    setEndDate(searchParams.get('endDate') || '');
  }, [searchParams]);

  const filteredPartners = React.useMemo(() => {
    if (!corretoraId || corretoraId === 'all') {
      return partners;
    }
    return partners.filter((p) => p.corretoraId === corretoraId);
  }, [partners, corretoraId]);

  const groupedStatusOptions = React.useMemo(() => {
    const clientStatusKeys = ['vigente', 'negociacao', 'cadastrado', 'expirado', 'cancelado'];
    const seen = new Set<string>();
    const clientOptions: { value: string; label: string }[] = [];
    const processOptions: { value: string; label: string }[] = [];

    for (const [key, label] of Object.entries(statusLabels || {})) {
      if (!seen.has(label)) {
        seen.add(label);
        const lowerKey = key.toLowerCase();
        if (clientStatusKeys.includes(lowerKey)) {
          clientOptions.push({ value: lowerKey, label });
        } else {
          processOptions.push({ value: lowerKey, label });
        }
      }
    }
    return { clientOptions, processOptions };
  }, [statusLabels]);

  if (!isOpen) return null;

  const updateSingleFilter = (key: string, value: string) => {
    const params = new URLSearchParams(searchParams.toString());
    if (value && value !== 'all') {
      params.set(key, value);
    } else {
      params.delete(key);
    }
    if (key === 'periodPreset' && value !== 'custom') {
      params.delete('startDate');
      params.delete('endDate');
    }
    params.set('page', '1');

    startTransition(() => {
      router.push(`${pathname}?${params.toString()}`);
    });
  };

  const handleCorretoraChange = (newCorretoraId: string) => {
    setCorretoraId(newCorretoraId);
    const params = new URLSearchParams(searchParams.toString());
    if (newCorretoraId && newCorretoraId !== 'all') {
      params.set('corretoraId', newCorretoraId);
    } else {
      params.delete('corretoraId');
    }

    if (partnerId) {
      const isStillValid = newCorretoraId && newCorretoraId !== 'all'
        ? partners.some((p) => p.id === partnerId && p.corretoraId === newCorretoraId)
        : true;

      if (!isStillValid) {
        setPartnerId('');
        params.delete('partnerId');
      }
    }

    params.set('page', '1');
    startTransition(() => {
      router.push(`${pathname}?${params.toString()}`);
    });
  };

  const handleDateChange = (key: 'startDate' | 'endDate', val: string) => {
    if (key === 'startDate') setStartDate(val);
    if (key === 'endDate') setEndDate(val);
    const params = new URLSearchParams(searchParams.toString());
    if (val) {
      params.set(key, val);
    } else {
      params.delete(key);
    }
    params.set('periodPreset', 'custom');
    params.set('page', '1');
    startTransition(() => {
      router.push(`${pathname}?${params.toString()}`);
    });
  };

  const handleClear = () => {
    setStatus('');
    setStatusGeral('');
    setStatusPagamento('');
    setStatusAssinatura('');
    setProductId('');
    setCorretoraId('');
    setPartnerId('');
    setIsRenewal('');
    setPeriodPreset('all');
    setStartDate('');
    setEndDate('');

    const params = new URLSearchParams(searchParams.toString());
    params.delete('status');
    params.delete('statusGeral');
    params.delete('statusPagamento');
    params.delete('statusAssinatura');
    params.delete('productId');
    params.delete('corretoraId');
    params.delete('partnerId');
    params.delete('isRenewal');
    params.delete('periodPreset');
    params.delete('startDate');
    params.delete('endDate');
    chavesDeData().forEach((chave) => params.delete(chave));
    params.set('page', '1');

    startTransition(() => {
      router.push(`${pathname}?${params.toString()}`);
    });
  };

  return (
    <div className="bg-gray-50/95 backdrop-blur-sm rounded-2xl border border-gray-200/90 p-5 shadow-xs space-y-4">
      <div className="flex items-center justify-between border-b border-gray-200 pb-3">
        <div className="flex items-center gap-2">
          <Filter size={15} className="text-[var(--primary)]" />
          <span className="text-xs font-extrabold uppercase tracking-wider text-[var(--primary)]">
            Filtros Avançados
          </span>
        </div>
        <button
          type="button"
          onClick={handleClear}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-gray-500 hover:text-gray-900 transition-colors"
        >
          <RotateCcw size={12} /> Limpar campos
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3.5">
        {/* 1. Status do Cliente / Cotação */}
        <div>
          <label className="block text-xs font-bold uppercase tracking-wider text-gray-600 mb-1.5">
            Status do Cliente / Cotação
          </label>
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              updateSingleFilter('status', e.target.value);
            }}
            className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-800 focus:border-[var(--brand-sage)] focus:ring-2 focus:ring-[var(--brand-sage)]/20 focus:outline-none cursor-pointer"
          >
            <option value="">Todas as situações</option>
            {groupedStatusOptions.clientOptions.length > 0 && (
              <optgroup label="Status do Cliente (Principal)">
                {groupedStatusOptions.clientOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </optgroup>
            )}
            {groupedStatusOptions.processOptions.length > 0 && (
              <optgroup label="Etapas do Processo">
                {groupedStatusOptions.processOptions.map((opt) => (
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
          <label className="block text-xs font-bold uppercase tracking-wider text-gray-600 mb-1.5">
            Status Geral
          </label>
          <select
            value={statusGeral}
            onChange={(e) => {
              setStatusGeral(e.target.value);
              updateSingleFilter('statusGeral', e.target.value);
            }}
            className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-800 focus:border-[var(--brand-sage)] focus:ring-2 focus:ring-[var(--brand-sage)]/20 focus:outline-none cursor-pointer"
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
          <label className="block text-xs font-bold uppercase tracking-wider text-gray-600 mb-1.5">
            Status de Pagamento
          </label>
          <select
            value={statusPagamento}
            onChange={(e) => {
              setStatusPagamento(e.target.value);
              updateSingleFilter('statusPagamento', e.target.value);
            }}
            className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-800 focus:border-[var(--brand-sage)] focus:ring-2 focus:ring-[var(--brand-sage)]/20 focus:outline-none cursor-pointer"
          >
            <option value="">Todos os status de pagamento</option>
            {STATUS_PAGAMENTO_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {/* 4. Status de Assinatura */}
        <div>
          <label className="block text-xs font-bold uppercase tracking-wider text-gray-600 mb-1.5">
            Status de Assinatura
          </label>
          <select
            value={statusAssinatura}
            onChange={(e) => {
              setStatusAssinatura(e.target.value);
              updateSingleFilter('statusAssinatura', e.target.value);
            }}
            className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-800 focus:border-[var(--brand-sage)] focus:ring-2 focus:ring-[var(--brand-sage)]/20 focus:outline-none cursor-pointer"
          >
            <option value="">Todas as assinaturas</option>
            {STATUS_ASSINATURA_FILTER_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {/* 5. Produto */}
        <div>
          <label className="block text-xs font-bold uppercase tracking-wider text-gray-600 mb-1.5">
            Produto
          </label>
          <select
            value={productId}
            onChange={(e) => {
              setProductId(e.target.value);
              updateSingleFilter('productId', e.target.value);
            }}
            className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-800 focus:border-[var(--brand-sage)] focus:ring-2 focus:ring-[var(--brand-sage)]/20 focus:outline-none cursor-pointer"
          >
            <option value="">Todos os produtos</option>
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        {/* 6. Corretora (empresa CNPJ) */}
        <div>
          <label className="block text-xs font-bold uppercase tracking-wider text-gray-600 mb-1.5">
            Corretora
          </label>
          <select
            value={corretoraId}
            onChange={(e) => handleCorretoraChange(e.target.value)}
            className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-800 focus:border-[var(--brand-sage)] focus:ring-2 focus:ring-[var(--brand-sage)]/20 focus:outline-none cursor-pointer truncate"
          >
            <option value="">Todas as corretoras</option>
            {corretoras.map((c) => {
              const cnpjMasked = c.cnpj ? maskCnpj(c.cnpj) : null;
              return (
                <option key={c.id} value={c.id}>
                  {c.name} {cnpjMasked ? `(${cnpjMasked})` : ''}
                </option>
              );
            })}
          </select>
        </div>

        {/* 7. Vendedor */}
        <div>
          <label className="block text-xs font-bold uppercase tracking-wider text-gray-600 mb-1.5">
            Vendedor
          </label>
          <select
            value={partnerId}
            onChange={(e) => {
              setPartnerId(e.target.value);
              updateSingleFilter('partnerId', e.target.value);
            }}
            className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-800 focus:border-[var(--brand-sage)] focus:ring-2 focus:ring-[var(--brand-sage)]/20 focus:outline-none cursor-pointer truncate"
          >
            <option value="">Todos os vendedores</option>
            {filteredPartners.map((pt) => (
              <option key={pt.id} value={pt.id}>
                {pt.name}
              </option>
            ))}
          </select>
        </div>

        {/* 8. Renovação */}
        <div>
          <label className="block text-xs font-bold uppercase tracking-wider text-gray-600 mb-1.5">
            Renovação
          </label>
          <select
            value={isRenewal}
            onChange={(e) => {
              setIsRenewal(e.target.value);
              updateSingleFilter('isRenewal', e.target.value);
            }}
            className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-800 focus:border-[var(--brand-sage)] focus:ring-2 focus:ring-[var(--brand-sage)]/20 focus:outline-none cursor-pointer truncate"
          >
            <option value="">Todas as cotações</option>
            <option value="true">Apenas Renovações</option>
            <option value="false">Novos Negócios (Sem renovação)</option>
          </select>
        </div>
      </div>

      {/* Linha Secundária: Presets de Datas */}
      <div className="pt-2 border-t border-gray-200/80 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold uppercase tracking-wider text-gray-600 mr-1">
            Data da cotação:
          </span>
          {[
            { key: 'all', label: 'Todo o período' },
            { key: 'today', label: 'Hoje' },
            { key: '7d', label: 'Últimos 7 dias' },
            { key: '30d', label: 'Últimos 30 dias' },
            { key: 'this_month', label: 'Este mês' },
            { key: 'custom', label: 'Personalizado' },
          ].map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => {
                setPeriodPreset(item.key as PeriodPreset);
                updateSingleFilter('periodPreset', item.key);
              }}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                periodPreset === item.key
                  ? 'bg-[var(--primary)] text-white shadow-2xs'
                  : 'bg-white border border-gray-200 text-gray-700 hover:bg-gray-100'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {periodPreset === 'custom' && (
          <div className="flex items-center gap-2">
            <DateFilterInput
              value={startDate}
              onCommit={(valor) => handleDateChange('startDate', valor)}
              aria-label="Data inicial"
              className="rounded-xl border border-gray-200 bg-white px-2.5 py-1 text-xs text-gray-800 focus:outline-none focus:ring-2 focus:ring-[var(--brand-sage)]/20"
            />
            <span className="text-xs text-gray-400">até</span>
            <DateFilterInput
              value={endDate}
              onCommit={(valor) => handleDateChange('endDate', valor)}
              aria-label="Data final"
              className="rounded-xl border border-gray-200 bg-white px-2.5 py-1 text-xs text-gray-800 focus:outline-none focus:ring-2 focus:ring-[var(--brand-sage)]/20"
            />
          </div>
        )}

        <div className="flex items-center gap-3 ml-auto">
          {isPending && (
            <span className="text-xs text-[var(--primary)] font-semibold flex items-center gap-1.5 animate-pulse">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--brand-sage)]" />
              Atualizando...
            </span>
          )}
          <button
            type="button"
            onClick={handleClear}
            className="act act-secondary"
          >
            <RotateCcw size={12} />
            Limpar campos
          </button>
        </div>
      </div>
      <FiltrosDeData />
    </div>
  );
}
