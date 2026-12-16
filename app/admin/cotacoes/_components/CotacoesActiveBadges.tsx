'use client';

import { isoParaBr } from '@/lib/date-filters';
import React, { useTransition } from 'react';
import { useRouter, useSearchParams, usePathname } from 'next/navigation';
import { X } from 'lucide-react';
import {
  formatStatusGeralLabel,
  formatStatusPagamentoLabel,
} from '@/lib/status-matrix';
import { formatStatusAssinaturaFilterLabel } from '@/lib/assinatura-status';
import { lerVigencia, rotuloVigencia } from '@/lib/vigencia';

interface Option {
  id: string;
  name: string;
}

interface CotacoesActiveBadgesProps {
  products: Option[];
  corretoras: Option[];
  partners: Option[];
  statusLabels: Record<string, string>;
}

const periodPresetLabel: Record<string, string> = {
  today: 'Hoje',
  yesterday: 'Ontem',
  '7d': 'Últimos 7 dias',
  '30d': 'Últimos 30 dias',
  this_month: 'Este mês',
  last_month: 'Mês anterior',
  this_year: 'Este ano',
};

export function CotacoesActiveBadges({
  products,
  corretoras,
  partners,
  statusLabels,
}: CotacoesActiveBadgesProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [, startTransition] = useTransition();

  const q = searchParams.get('q');
  const status = searchParams.get('status');
  const statusGeral = searchParams.get('statusGeral');
  const statusPagamento = searchParams.get('statusPagamento');
  const statusAssinatura = searchParams.get('statusAssinatura');
  const productId = searchParams.get('productId');
  const corretoraId = searchParams.get('corretoraId');
  const partnerId = searchParams.get('partnerId');
  const isRenewal = searchParams.get('isRenewal');
  const periodPreset = searchParams.get('periodPreset');
  const startDate = searchParams.get('startDate');
  const endDate = searchParams.get('endDate');

  const removeFilter = (key: string) => {
    const params = new URLSearchParams(searchParams.toString());
    params.delete(key);
    if (key === 'vigenciaDe') params.delete('vigenciaAte');
    if (key === 'periodPreset') {
      params.delete('startDate');
      params.delete('endDate');
    }
    params.set('page', '1');

    startTransition(() => {
      router.push(`${pathname}?${params.toString()}`);
    });
  };

  const clearAllFilters = () => {
    const params = new URLSearchParams(searchParams.toString());
    const pageSize = params.get('pageSize');

    const newParams = new URLSearchParams();
    if (pageSize) newParams.set('pageSize', pageSize);

    startTransition(() => {
      const qs = newParams.toString();
      router.push(`${pathname}${qs ? `?${qs}` : ''}`);
    });
  };

  const badges: Array<{ id: string; label: string; onRemove: () => void }> = [];

  if (q) {
    badges.push({
      id: 'q',
      label: `Busca: "${q}"`,
      onRemove: () => removeFilter('q'),
    });
  }

  if (status) {
    badges.push({
      id: 'status',
      label: `Status Cliente: ${statusLabels[status] || status}`,
      onRemove: () => removeFilter('status'),
    });
  }

  if (statusGeral) {
    const rawLabel = formatStatusGeralLabel(statusGeral);
    if (rawLabel) {
      badges.push({
        id: 'statusGeral',
        label: `Status Geral: ${rawLabel}`,
        onRemove: () => removeFilter('statusGeral'),
      });
    }
  }

  if (statusPagamento) {
    const rawLabel = formatStatusPagamentoLabel(statusPagamento);
    if (rawLabel) {
      badges.push({
        id: 'statusPagamento',
        label: `Status Pagamento: ${rawLabel}`,
        onRemove: () => removeFilter('statusPagamento'),
      });
    }
  }

  if (statusAssinatura) {
    const rawLabel = formatStatusAssinaturaFilterLabel(statusAssinatura);
    if (rawLabel) {
      badges.push({
        id: 'statusAssinatura',
        label: `Assinatura: ${rawLabel}`,
        onRemove: () => removeFilter('statusAssinatura'),
      });
    }
  }

  if (productId) {
    const prod = products.find((p) => p.id === productId);
    badges.push({
      id: 'productId',
      label: `Produto: ${prod ? prod.name : productId}`,
      onRemove: () => removeFilter('productId'),
    });
  }

  if (corretoraId) {
    const corr = corretoras.find((c) => c.id === corretoraId);
    badges.push({
      id: 'corretoraId',
      label: `Corretora: ${corr ? corr.name : corretoraId}`,
      onRemove: () => removeFilter('corretoraId'),
    });
  }

  if (partnerId) {
    const part = partners.find((p) => p.id === partnerId);
    badges.push({
      id: 'partnerId',
      label: `Vendedor: ${part ? part.name : partnerId}`,
      onRemove: () => removeFilter('partnerId'),
    });
  }

  if (isRenewal) {
    badges.push({
      id: 'isRenewal',
      label: isRenewal === 'true' || isRenewal === 'sim' ? 'Renovação: Sim' : 'Renovação: Não (Novo Negócio)',
      onRemove: () => removeFilter('isRenewal'),
    });
  }

  if (periodPreset && periodPreset !== 'all') {
    if (periodPreset === 'custom' && (startDate || endDate)) {
      badges.push({
        id: 'periodPreset',
        label: `Data: ${isoParaBr(startDate || '') || 'início'} até ${isoParaBr(endDate || '') || 'fim'}`,
        onRemove: () => removeFilter('periodPreset'),
      });
    } else {
      badges.push({
        id: 'periodPreset',
        label: `Data: ${periodPresetLabel[periodPreset] || periodPreset}`,
        onRemove: () => removeFilter('periodPreset'),
      });
    }
  }

  const vigencia = lerVigencia(searchParams.get('vigenciaDe'), searchParams.get('vigenciaAte'));
  if (vigencia.de || vigencia.ate) {
    badges.push({
      id: 'vigencia',
      label: rotuloVigencia(vigencia.de, vigencia.ate),
      onRemove: () => removeFilter('vigenciaDe'),
    });
  }

  if (badges.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-2 pt-1 pb-1">
      <span className="text-xs font-bold text-gray-400 uppercase tracking-wider">
        Filtros ativos:
      </span>

      {badges.map((b) => (
        <span
          key={b.id}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-gray-100 border border-gray-200 text-gray-700 hover:bg-gray-200/80 transition-colors shadow-2xs"
        >
          <span>{b.label}</span>
          <button
            type="button"
            onClick={b.onRemove}
            className="text-gray-400 hover:text-red-600 rounded-full p-0.5 transition-colors cursor-pointer"
            aria-label={`Remover filtro ${b.label}`}
          >
            <X size={12} />
          </button>
        </span>
      ))}

      <button
        type="button"
        onClick={clearAllFilters}
        className="text-xs font-bold text-rose-600 hover:text-rose-700 underline underline-offset-2 ml-1 cursor-pointer transition-colors"
      >
        Limpar todos
      </button>
    </div>
  );
}
