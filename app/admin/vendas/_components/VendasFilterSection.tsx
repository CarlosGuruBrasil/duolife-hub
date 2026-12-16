'use client';

import { ItensPorPagina } from '@/components/common/ItensPorPagina';
import React, { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { VendasFilterBar } from './VendasFilterBar';
import { VendasAdvancedFilters, CorretoraOption, PartnerOption } from './VendasAdvancedFilters';
import { VendasActiveBadges } from './VendasActiveBadges';
import { filtrosDeData } from '@/lib/filtros-data';

interface Option {
  id: string;
  name: string;
}

interface VendasFilterSectionProps {
  products: Option[];
  corretoras: CorretoraOption[];
  partners: PartnerOption[];
  statusLabels: Record<string, string>;
  pageSize: number;
}

export function VendasFilterSection({
  products = [],
  corretoras = [],
  partners = [],
  statusLabels = {},
  pageSize,
}: VendasFilterSectionProps) {
  const searchParams = useSearchParams();
  const [isOpenAdvanced, setIsOpenAdvanced] = useState(false);

  const activeFiltersCount = [
    searchParams.get('status'),
    searchParams.get('productId'),
    searchParams.get('corretoraId'),
    searchParams.get('partnerId'),
    searchParams.get('isRenewal'),
    searchParams.get('periodPreset') === 'custom' || searchParams.get('startDate') || searchParams.get('endDate'),
    ...filtrosDeData((chave) => searchParams.get(chave)),
  ].filter(Boolean).length;

  return (
    <div className="space-y-3">
      <VendasFilterBar
        activeFiltersCount={activeFiltersCount}
        isOpenAdvanced={isOpenAdvanced}
        onToggleAdvanced={() => setIsOpenAdvanced((prev) => !prev)}
      />

      <VendasAdvancedFilters
        products={products}
        corretoras={corretoras}
        partners={partners}
        statusLabels={statusLabels}
        isOpen={isOpenAdvanced}
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <VendasActiveBadges
            products={products}
            corretoras={corretoras}
            partners={partners}
            statusLabels={statusLabels}
          />
        </div>
        <ItensPorPagina pageSize={pageSize} />
      </div>
    </div>
  );
}
