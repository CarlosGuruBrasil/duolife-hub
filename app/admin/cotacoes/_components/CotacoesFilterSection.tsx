'use client';

import { ItensPorPagina } from '@/components/common/ItensPorPagina';
import React, { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { CotacoesFilterBar } from './CotacoesFilterBar';
import { CotacoesAdvancedFilters, CorretoraOption, PartnerOption } from './CotacoesAdvancedFilters';
import { CotacoesActiveBadges } from './CotacoesActiveBadges';
import { filtrosDeData } from '@/lib/filtros-data';

interface Option {
  id: string;
  name: string;
}

interface CotacoesFilterSectionProps {
  products: Option[];
  corretoras: CorretoraOption[];
  partners: PartnerOption[];
  statusLabels: Record<string, string>;
  pageSize: number;
}

export function CotacoesFilterSection({
  products,
  corretoras,
  partners,
  statusLabels,
  pageSize,
}: CotacoesFilterSectionProps) {
  const searchParams = useSearchParams();
  const [isOpenAdvanced, setIsOpenAdvanced] = useState(false);

  const activeFiltersCount = [
    searchParams.get('status'),
    searchParams.get('statusGeral'),
    searchParams.get('statusPagamento'),
    searchParams.get('statusAssinatura'),
    searchParams.get('productId'),
    searchParams.get('corretoraId'),
    searchParams.get('partnerId'),
    searchParams.get('isRenewal'),
    searchParams.get('periodPreset') && searchParams.get('periodPreset') !== 'all',
    ...filtrosDeData((chave) => searchParams.get(chave)),
  ].filter(Boolean).length;

  return (
    <div className="space-y-3">
      <CotacoesFilterBar
        activeFiltersCount={activeFiltersCount}
        isOpenAdvanced={isOpenAdvanced}
        onToggleAdvanced={() => setIsOpenAdvanced((prev) => !prev)}
      />

      <CotacoesAdvancedFilters
        products={products}
        corretoras={corretoras}
        partners={partners}
        statusLabels={statusLabels}
        isOpen={isOpenAdvanced}
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <CotacoesActiveBadges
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
