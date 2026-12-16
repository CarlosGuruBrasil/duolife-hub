'use client';

import { useTransition } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

/** Quantidade de registros por página; grava em `pageSize` e volta para a primeira página. */
export function ItensPorPagina({ pageSize }: { pageSize: number }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [, startTransition] = useTransition();

  const trocar = (valor: string) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set('pageSize', valor);
    params.set('page', '1');
    startTransition(() => router.replace(`${pathname}?${params.toString()}`, { scroll: false }));
  };

  return (
    <label className="ml-auto flex items-center gap-1.5 text-xs text-gray-500">
      Exibir:
      <select
        value={pageSize}
        onChange={(e) => trocar(e.target.value)}
        aria-label="Itens por página"
        className="h-9 rounded-lg border border-gray-200 bg-white px-2 text-xs font-medium text-gray-700 focus:border-[var(--primary)] focus:outline-hidden cursor-pointer"
      >
        {[10, 25, 50, 100].map((n) => (
          <option key={n} value={n}>{n}</option>
        ))}
      </select>
    </label>
  );
}
