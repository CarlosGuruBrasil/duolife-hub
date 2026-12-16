'use client';

import React, { useTransition } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { X } from 'lucide-react';
import { DateFilterInput } from './DateFilterInput';
import { CAMPOS_DATA, parametrosDeData, type IdData } from '@/lib/filtros-data';

const CAMPO = 'w-full rounded-xl border border-gray-200 bg-white px-2.5 py-1.5 text-xs text-gray-800 font-medium focus:border-[var(--primary)] focus:outline-hidden';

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

  // Só aparecem as datas em uso: as que estão na URL e as que o usuário acabou de escolher.
  const [escolhidas, setEscolhidas] = React.useState<string[]>([]);
  const emUso = (id: IdData) => escolhidas.includes(id) || parametrosDeData(id).some((chave) => searchParams.get(chave));
  const visiveis = CAMPOS_DATA.filter((campo) => emUso(campo.id));
  const disponiveis = CAMPOS_DATA.filter((campo) => !emUso(campo.id));

  const remover = (id: IdData) => {
    setEscolhidas((atual) => atual.filter((item) => item !== id));
    const chaves = parametrosDeData(id);
    if (!chaves.some((chave) => searchParams.get(chave))) return;
    const params = new URLSearchParams(searchParams.toString());
    chaves.forEach((chave) => params.delete(chave));
    params.set('page', '1');
    startTransition(() => router.replace(`${pathname}?${params.toString()}`, { scroll: false }));
  };

  return (
    <div className="mt-5 space-y-4 border-t border-gray-100 pt-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-xs font-semibold text-gray-700">Filtrar por data</span>
        <select
          value=""
          onChange={(e) => e.target.value && setEscolhidas((atual) => [...atual, e.target.value])}
          aria-label="Adicionar filtro de data"
          disabled={disponiveis.length === 0}
          className={`${CAMPO} h-10 w-full sm:w-64 cursor-pointer`}
        >
          <option value="">+ Escolher a data…</option>
          {disponiveis.map((campo) => (
            <option key={campo.id} value={campo.id}>{campo.rotulo}</option>
          ))}
        </select>
      </div>

      {visiveis.map((campo) => (
        <fieldset key={campo.id} className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
          <legend className="sr-only">{campo.rotulo}</legend>
          <span aria-hidden="true" className="text-xs font-medium text-gray-700 sm:w-48">{campo.rotulo}</span>
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-1.5 sm:grid-cols-[11rem_11rem_auto] sm:gap-2">
            {parametrosDeData(campo.id).map((chave, i) => (
              <div key={chave} className="min-w-0">
                <DateFilterInput
                  value={searchParams.get(chave) || ''}
                  onCommit={(valor) => aplicar(chave, valor)}
                  aria-label={`${campo.rotulo}: ${i === 0 ? 'de' : 'até'}`}
                  className={`${CAMPO} h-10`}
                />
              </div>
            ))}
            <button
              type="button"
              onClick={() => remover(campo.id)}
              aria-label={`Remover o filtro ${campo.rotulo}`}
              className="flex h-10 w-8 cursor-pointer items-center justify-center rounded-xl text-gray-400 hover:bg-gray-100 hover:text-gray-700"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </fieldset>
      ))}
    </div>
  );
}
