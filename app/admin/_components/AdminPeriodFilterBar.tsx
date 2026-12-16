'use client';

import { DateInput } from '@/components/common/DateInput';
import { useState, useEffect, useTransition, Suspense } from 'react';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import { Calendar, Filter, ChevronDown, Check, RefreshCw } from 'lucide-react';

interface MonthOption {
  value: string;
  label: string;
}

interface AdminPeriodFilterBarProps {
  currentMonthKey: string;
  monthOptions: MonthOption[];
  baseUrl?: string;
}

function AdminPeriodFilterBarInner({
  currentMonthKey,
  monthOptions,
  baseUrl = '/admin',
}: AdminPeriodFilterBarProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();

  const currentMonthParam = searchParams.get('month') || currentMonthKey;
  const currentStartParam = searchParams.get('start') || '';
  const currentEndParam = searchParams.get('end') || '';

  const isCustomActive = Boolean(currentStartParam && currentEndParam);

  const [customStart, setCustomStart] = useState(currentStartParam);
  const [customEnd, setCustomEnd] = useState(currentEndParam);
  const [showCustomRange, setShowCustomRange] = useState(isCustomActive);

  // Sincroniza os campos e fecha o painel caso os parâmetros sejam limpos externamente
  useEffect(() => {
    if (currentStartParam) setCustomStart(currentStartParam);
    if (currentEndParam) setCustomEnd(currentEndParam);
    if (!currentStartParam && !currentEndParam) {
      setShowCustomRange(false);
    }
  }, [currentStartParam, currentEndParam]);

  const now = new Date();
  const currentYear = now.getFullYear();
  const actualCurrentMonthKey = `${currentYear}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const prevDate = new Date(currentYear, now.getMonth() - 1, 1);
  const actualPreviousMonthKey = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, '0')}`;

  const pureMonthOptions = monthOptions.filter((opt) => opt.value !== 'all');
  const currentMonthValue = pureMonthOptions[0]?.value || actualCurrentMonthKey;
  const previousMonthValue = pureMonthOptions[1]?.value || actualPreviousMonthKey;

  const isPredefinedActive = !isCustomActive && !showCustomRange;

  const isCurrentMonthActive =
    isPredefinedActive &&
    (currentMonthParam === currentMonthValue ||
      (!searchParams.get('month') && !searchParams.get('start') && !searchParams.get('end')));

  const isPreviousMonthActive =
    isPredefinedActive && currentMonthParam === previousMonthValue;

  function handleSelectPeriod(monthVal: string) {
    setShowCustomRange(false);
    startTransition(() => {
      const params = new URLSearchParams(searchParams.toString());
      params.delete('start');
      params.delete('end');
      if (monthVal) {
        params.set('month', monthVal);
      } else {
        params.delete('month');
      }
      router.push(`${pathname}?${params.toString()}`);
    });
  }

  function handleApplyCustomRange(e: React.FormEvent) {
    e.preventDefault();
    if (!customStart || !customEnd) return;
    startTransition(() => {
      const params = new URLSearchParams(searchParams.toString());
      params.delete('month');
      params.set('start', customStart);
      params.set('end', customEnd);
      router.push(`${pathname}?${params.toString()}`);
    });
  }

  return (
    <div className="bg-white/90 backdrop-blur-md rounded-2xl border border-gray-200/80 p-4 shadow-xs space-y-3 font-sans">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        {/* Lado Esquerdo: Atalhos Rápidos */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-xs font-extrabold uppercase tracking-wider text-[var(--primary)] flex items-center gap-1.5 mr-2">
            <Filter className="h-3.5 w-3.5 text-[var(--brand-sage)]" /> Período:
          </span>

          <button
            type="button"
            onClick={() => handleSelectPeriod(currentMonthValue)}
            className={`px-3 py-1.5 rounded-xl text-xs font-extrabold transition-all ${
              isCurrentMonthActive
                ? 'bg-[var(--primary-dark)] text-[var(--brand-sage)] shadow-xs'
                : 'bg-gray-50 text-gray-700 hover:bg-gray-100 border border-gray-200/60'
            }`}
          >
            Mês Atual
          </button>

          <button
            type="button"
            onClick={() => handleSelectPeriod(previousMonthValue)}
            className={`px-3 py-1.5 rounded-xl text-xs font-extrabold transition-all ${
              isPreviousMonthActive
                ? 'bg-[var(--primary-dark)] text-[var(--brand-sage)] shadow-xs'
                : 'bg-gray-50 text-gray-700 hover:bg-gray-100 border border-gray-200/60'
            }`}
          >
            Mês Anterior
          </button>

          <button
            type="button"
            onClick={() => handleSelectPeriod('last-3-months')}
            className={`px-3 py-1.5 rounded-xl text-xs font-extrabold transition-all ${
              isPredefinedActive && currentMonthParam === 'last-3-months'
                ? 'bg-[var(--primary-dark)] text-[var(--brand-sage)] shadow-xs'
                : 'bg-gray-50 text-gray-700 hover:bg-gray-100 border border-gray-200/60'
            }`}
          >
            Últimos 3 Meses
          </button>

          <button
            type="button"
            onClick={() => handleSelectPeriod(`year-${currentYear}`)}
            className={`px-3 py-1.5 rounded-xl text-xs font-extrabold transition-all ${
              isPredefinedActive && currentMonthParam === `year-${currentYear}`
                ? 'bg-[var(--primary-dark)] text-[var(--brand-sage)] shadow-xs'
                : 'bg-gray-50 text-gray-700 hover:bg-gray-100 border border-gray-200/60'
            }`}
          >
            Ano Atual ({currentYear})
          </button>

          <button
            type="button"
            onClick={() => setShowCustomRange((v) => !v)}
            className={`px-3 py-1.5 rounded-xl text-xs font-extrabold transition-all flex items-center gap-1 ${
              showCustomRange || isCustomActive
                ? 'bg-[var(--bg-gray)] border border-[var(--border)] text-[var(--primary)]'
                : 'bg-gray-50 text-gray-700 hover:bg-gray-100 border border-gray-200/60'
            }`}
          >
            <Calendar className="h-3.5 w-3.5 text-[var(--brand-sage)]" />
            Intervalo Customizado
          </button>
        </div>

        {/* Lado Direito: Dropdown de Seleção de Mês Histórico (Escalável para anos!) */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="relative">
            <select
              value={showCustomRange || isCustomActive ? '' : currentMonthParam}
              onChange={(e) => handleSelectPeriod(e.target.value)}
              className="appearance-none bg-gray-50 border border-gray-200 rounded-xl pl-3.5 pr-8 py-1.5 text-xs font-extrabold text-gray-800 focus:bg-white focus:border-[var(--brand-sage)] focus:ring-2 focus:ring-[var(--brand-sage)]/20 focus:outline-none cursor-pointer transition-all"
            >
              {(showCustomRange || isCustomActive) && (
                <option value="" disabled hidden>
                  Intervalo Customizado
                </option>
              )}
              <optgroup label="Seleção Rápida">
                <option value="all">Todo o Histórico</option>
                <option value="last-3-months">Últimos 3 Meses</option>
                <option value={`year-${currentYear}`}>Ano Completo ({currentYear})</option>
              </optgroup>
              <optgroup label="Histórico Mensal">
                {pureMonthOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </optgroup>
            </select>
            <ChevronDown className="absolute right-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-400 pointer-events-none" />
          </div>

          {isPending && <RefreshCw className="h-4 w-4 text-[var(--brand-sage)] animate-spin" />}
        </div>
      </div>

      {/* Formulário Expandível de Data Inicial e Data Final */}
      {showCustomRange && (
        <form
          onSubmit={handleApplyCustomRange}
          className="pt-3 border-t border-gray-100 flex flex-col sm:flex-row items-center gap-3 animate-in fade-in duration-150"
        >
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <span className="text-xs font-extrabold text-gray-600">De:</span>
            <DateInput
              required
              value={customStart}
              onChange={(e) => setCustomStart(e.target.value)}
              className="rounded-xl border border-gray-200 bg-gray-50 px-3 py-1.5 text-xs font-bold text-gray-900 focus:bg-white focus:border-[var(--brand-sage)] focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <span className="text-xs font-extrabold text-gray-600">Até:</span>
            <DateInput
              required
              value={customEnd}
              onChange={(e) => setCustomEnd(e.target.value)}
              className="rounded-xl border border-gray-200 bg-gray-50 px-3 py-1.5 text-xs font-bold text-gray-900 focus:bg-white focus:border-[var(--brand-sage)] focus:outline-none"
            />
          </div>

          <button
            type="submit"
            className="act act-primary"
          >
            <Check className="h-3.5 w-3.5" /> Filtrar Período
          </button>
        </form>
      )}
    </div>
  );
}

export default function AdminPeriodFilterBar(props: AdminPeriodFilterBarProps) {
  return (
    <Suspense fallback={<div className="h-16 bg-white/50 backdrop-blur-md rounded-2xl border border-gray-200/80 animate-pulse" />}>
      <AdminPeriodFilterBarInner {...props} />
    </Suspense>
  );
}
