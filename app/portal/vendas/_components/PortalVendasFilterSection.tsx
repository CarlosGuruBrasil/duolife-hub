'use client';

import { ItensPorPagina } from '@/components/common/ItensPorPagina';
import React, { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { PortalVendasFilterBar } from './PortalVendasFilterBar';
import { PortalVendasAdvancedFilters } from './PortalVendasAdvancedFilters';
import { PortalVendasActiveBadges } from './PortalVendasActiveBadges';
import { filtrosDeData } from '@/lib/filtros-data';

interface Option {
  id: string;
  name: string;
}

interface PortalVendasFilterSectionProps {
  products: Option[];
  statusLabels: Record<string, string>;
  pageSize: number;
}

export function PortalVendasFilterSection({
  products,
  statusLabels,
  pageSize,
}: PortalVendasFilterSectionProps) {
  const searchParams = useSearchParams();
  const [isOpenAdvanced, setIsOpenAdvanced] = useState(false);

  const activeFiltersCount = [
    searchParams.get('status'),
    searchParams.get('productId'),
    searchParams.get('periodPreset') === 'custom' || searchParams.get('startDate') || searchParams.get('endDate'),
    ...filtrosDeData((chave) => searchParams.get(chave)),
  ].filter(Boolean).length;

  return (
    <div className="space-y-3">
      <PortalVendasFilterBar
        activeFiltersCount={activeFiltersCount}
        isOpenAdvanced={isOpenAdvanced}
        onToggleAdvanced={() => setIsOpenAdvanced((prev) => !prev)}
      />

      <PortalVendasAdvancedFilters
        products={products}
        statusLabels={statusLabels}
        isOpen={isOpenAdvanced}
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <PortalVendasActiveBadges
            products={products}
            statusLabels={statusLabels}
          />
        </div>
        <ItensPorPagina pageSize={pageSize} />
      </div>
    </div>
  );
}
