'use client';

import { useEffect } from 'react';

/** Fecha os menus "mais" (<details class="mais">) ao clicar fora ou apertar Esc. Montado uma vez em cada shell. */
export function FechaMenusFora() {
  useEffect(() => {
    const fechar = (alvo: Node | null) => {
      document.querySelectorAll<HTMLDetailsElement>('details.mais[open]').forEach((menu) => {
        if (!alvo || !menu.contains(alvo)) menu.open = false;
      });
    };
    const clique = (e: PointerEvent) => fechar(e.target as Node);
    const tecla = (e: KeyboardEvent) => { if (e.key === 'Escape') fechar(null); };
    document.addEventListener('pointerdown', clique);
    document.addEventListener('keydown', tecla);
    return () => {
      document.removeEventListener('pointerdown', clique);
      document.removeEventListener('keydown', tecla);
    };
  }, []);
  return null;
}
