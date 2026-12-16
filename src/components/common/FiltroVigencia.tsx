'use client';

import React, { useTransition } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { DateFilterInput } from './DateFilterInput';

const CAMPO = 'w-full rounded-xl border border-gray-200 bg-white px-3 py-1.5 text-xs text-gray-800 font-medium focus:border-[var(--primary)] focus:outline-hidden';

/**
 * Intervalo de início de vigência. Com `abrirPeriodo`, a tela tem período padrão de
 * 30 dias (vendas): ao filtrar por vigência, passa para "Todo o período" para o padrão
 * não esconder resultados. Um período escolhido pelo usuário é mantido.
 */
export function FiltroVigencia({ abrirPeriodo = false }: { abrirPeriodo?: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [, startTransition] = useTransition();

  const aplicar = (chave: 'vigenciaDe' | 'vigenciaAte', valor: string) => {
    const params = new URLSearchParams(searchParams.toString());
    if (valor) params.set(chave, valor);
    else params.delete(chave);
    if (abrirPeriodo && valor && !params.get('periodPreset') && !params.get('startDate') && !params.get('endDate')) {
      params.set('periodPreset', 'all');
    }
    params.set('page', '1');
    startTransition(() => router.replace(`${pathname}?${params.toString()}`, { scroll: false }));
  };

  return (
    <fieldset className="mt-4 border-t border-gray-100 pt-3">
      <legend className="mb-1.5 text-xs font-semibold text-gray-700">Início de vigência</legend>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="w-full sm:w-48">
          <DateFilterInput
            value={searchParams.get('vigenciaDe') || ''}
            onCommit={(valor) => aplicar('vigenciaDe', valor)}
            aria-label="Início de vigência: de"
            className={CAMPO}
          />
        </div>
        <span className="text-xs text-gray-400">até</span>
        <div className="w-full sm:w-48">
          <DateFilterInput
            value={searchParams.get('vigenciaAte') || ''}
            onCommit={(valor) => aplicar('vigenciaAte', valor)}
            aria-label="Início de vigência: até"
            className={CAMPO}
          />
        </div>
      </div>
    </fieldset>
  );
}
