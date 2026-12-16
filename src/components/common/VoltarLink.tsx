'use client';

import React, { useEffect, useRef } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';

/** Entradas do histórico são só deste site; `window.navigation` falta em navegadores antigos. */
function podeVoltar(navegouNoApp: boolean) {
  const nav = (window as Window & { navigation?: { canGoBack: boolean } }).navigation;
  return nav ? nav.canGoBack : navegouNoApp;
}

/**
 * "Voltar" para a tela de onde o usuário veio, com filtros e página.
 * Sem tela anterior (link direto, aba nova), segue o `href`.
 */
export function VoltarLink({ href, onClick, ...props }: React.ComponentProps<typeof Link>) {
  const router = useRouter();
  const pathname = usePathname();
  const inicial = useRef(pathname);
  const navegou = useRef(false);

  useEffect(() => {
    if (pathname !== inicial.current) navegou.current = true;
  }, [pathname]);

  return (
    <Link
      {...props}
      href={href}
      onClick={(e) => {
        onClick?.(e);
        if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        if (podeVoltar(navegou.current)) {
          e.preventDefault();
          router.back();
        }
      }}
    />
  );
}
