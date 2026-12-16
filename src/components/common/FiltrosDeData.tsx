'use client';

import React, { useTransition } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { DateFilterInput } from './DateFilterInput';
import { CAMPOS_DATA, parametrosDeData } from '@/lib/filtros-data';

const CAMPO = 'w-full rounded-xl border border-gray-200 bg-white px-3 py-1.5 text-xs text-gray-800 font-medium focus:border-[var(--primary)] focus:outline-hidden';

/**
 * Um intervalo para cada data do sistema. Com `abrirPeriodo`, a tela tem período padrão de
 * 30 dias (vendas): ao filtrar por outra data, passa para "Todo o período" para o padrão
 * não esconder resultados. Um período escolhido pelo usuário é mantido.
 */
export function FiltrosDeData({ abrirPeriodo = false }: { abrirPeriodo?: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [, startTransition] = useTransition();

  const aplicar = (chave: string, valor: string) => {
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
    <div className="mt-4 grid grid-cols-1 gap-3.5 border-t border-gray-100 pt-3 lg:grid-cols-2 2xl:grid-cols-3">
      {CAMPOS_DATA.map((campo) => (
        <fieldset key={campo.id}>
          <legend className="mb-1.5 text-xs font-semibold text-gray-700">{campo.rotulo}</legend>
          <div className="flex items-center gap-2">
            {parametrosDeData(campo.id).map((chave, i) => (
              <React.Fragment key={chave}>
                {i === 1 && <span className="text-xs text-gray-400">até</span>}
                <div className="min-w-0 flex-1">
                  <DateFilterInput
                    value={searchParams.get(chave) || ''}
                    onCommit={(valor) => aplicar(chave, valor)}
                    aria-label={`${campo.rotulo}: ${i === 0 ? 'de' : 'até'}`}
                    className={CAMPO}
                  />
                </div>
              </React.Fragment>
            ))}
          </div>
        </fieldset>
      ))}
    </div>
  );
}
