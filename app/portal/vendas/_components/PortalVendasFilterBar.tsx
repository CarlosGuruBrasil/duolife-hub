'use client';

import React, { useState, useEffect, useTransition, useRef } from 'react';
import { useRouter, useSearchParams, usePathname } from 'next/navigation';
import { Search, X, SlidersHorizontal, Loader2 } from 'lucide-react';
import { PeriodPreset } from '@/lib/date-filters';
import ExportarVendasCsvButton from '@/components/vendas/ExportarVendasCsvButton';

interface PortalVendasFilterBarProps {
  activeFiltersCount: number;
  isOpenAdvanced: boolean;
  onToggleAdvanced: () => void;
}

export function PortalVendasFilterBar({
  activeFiltersCount,
  isOpenAdvanced,
  onToggleAdvanced,
}: PortalVendasFilterBarProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();

  const currentSearch = searchParams.get('q') || '';
  const [searchValue, setSearchValue] = useState(currentSearch);
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const isFocusedRef = useRef(false);

  // Determina o preset atual: fallback para '30d' se não houver parâmetro e nem datas customizadas
  const currentPreset: PeriodPreset =
    (searchParams.get('periodPreset') as PeriodPreset) ||
    (searchParams.get('startDate') || searchParams.get('endDate') ? 'custom' : '30d');

  // Sincroniza o input APENAS se o usuário NÃO estiver com foco nele (evita apagar o texto durante a digitação)
  useEffect(() => {
    if (!isFocusedRef.current) {
      setSearchValue(currentSearch);
    }
  }, [currentSearch]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextVal = e.target.value;
    setSearchValue(nextVal);

    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    debounceTimerRef.current = setTimeout(() => {
      const params = new URLSearchParams(searchParams.toString());
      const clean = nextVal.trim();
      if (clean) {
        params.set('q', clean);
      } else {
        params.delete('q');
      }
      params.set('page', '1');

      startTransition(() => {
        router.replace(`${pathname}?${params.toString()}`, { scroll: false });
      });
    }, 380);
  };

  const handleClear = () => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    setSearchValue('');
    const params = new URLSearchParams(searchParams.toString());
    params.delete('q');
    params.set('page', '1');

    startTransition(() => {
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    });
  };

  const handleClearAll = () => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    setSearchValue('');
    startTransition(() => {
      router.replace(pathname, { scroll: false });
    });
  };

  const isPeriodModified = currentPreset !== '30d';
  const hasAnyFilter = Boolean(searchValue || activeFiltersCount > 0 || isPeriodModified);

  return (
    <div className="flex flex-wrap items-center gap-2">
      {/* Campo de Busca Reativa */}
      <div className="relative w-full sm:w-auto sm:min-w-56 sm:flex-1">
        <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3.5 text-gray-400">
          {isPending ? (
            <Loader2 className="h-4 w-4 animate-spin text-[var(--primary)]" />
          ) : (
            <Search className="h-4 w-4" />
          )}
        </div>
        <input
          type="text"
          value={searchValue}
          onChange={handleChange}
          onFocus={() => {
            isFocusedRef.current = true;
          }}
          onBlur={() => {
            isFocusedRef.current = false;
          }}
          placeholder="Cliente, documento ou apólice" aria-label="Buscar por cliente, documento ou apólice"
          className="w-full rounded-xl border border-gray-200 bg-white py-2.5 pl-10 pr-9 text-sm text-gray-900 placeholder:text-gray-400 focus:border-[var(--primary)] focus:outline-hidden focus:ring-2 focus:ring-[var(--primary)]/15 transition-all shadow-2xs"
        />
        {searchValue && (
          <button
            type="button"
            onClick={handleClear}
            className="absolute inset-y-0 right-0 flex items-center pr-3 text-gray-400 hover:text-gray-600 cursor-pointer"
            title="Limpar busca"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Ações da Barra */}
      <div className="barra-acoes">
        {/* Botão de Filtros Avançados */}
        <button
          type="button"
          onClick={onToggleAdvanced}
          className={`act ${isOpenAdvanced || activeFiltersCount > 0 ? 'act-primary' : 'act-secondary'}`}
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
          <span>Filtros</span>
          {activeFiltersCount > 0 && (
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-white text-xs font-bold text-[var(--primary)]">
              {activeFiltersCount}
            </span>
          )}
        </button>

        {/* Botão de Limpar Filtros */}
        {hasAnyFilter && (
          <button
            type="button"
            onClick={handleClearAll}
            className="act act-secondary"
            title="Voltar para a visualização padrão dos últimos 30 dias"
          >
            <X className="h-3.5 w-3.5" />
            <span>Limpar</span>
          </button>
        )}

        {/* Gerar Relatório Baseado nos Filtros */}
        <ExportarVendasCsvButton endpoint="/api/portal/vendas/exportar" label="Relatório" />

      </div>
    </div>
  );
}
