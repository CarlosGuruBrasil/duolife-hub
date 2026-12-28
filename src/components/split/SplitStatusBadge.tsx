'use client';

import { useEffect, useState } from 'react';
import { splitActivity } from '@/lib/split/ui-helpers';

const SELO = { ok: 'selo-sucesso', warn: 'selo-atencao', off: 'selo-perigo' } as const;

/** Mostra se o split está valendo para esta corretora/parceiro (carteira + chave geral + tabela ligada). */
export function SplitStatusBadge({ hasWallet, showDetail = false }: { hasWallet: boolean; showDetail?: boolean }) {
  const [globalOn, setGlobalOn] = useState<boolean | null>(null);
  const [anyTableOn, setAnyTableOn] = useState<boolean | null>(null);

  useEffect(() => {
    let vivo = true;
    (async () => {
      try {
        const [c, p] = await Promise.all([
          fetch('/api/admin/split/config', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)),
          fetch('/api/admin/split/produtos', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)),
        ]);
        if (!vivo) return;
        setGlobalOn(c ? c.split_enabled === 'true' : null);
        setAnyTableOn(p ? (p.products ?? []).some((x: any) => x.tables.some((t: any) => t.enabled)) : null);
      } catch { /* sem permissão ou rede: mostra "não foi possível conferir" */ }
    })();
    return () => { vivo = false; };
  }, []);

  const a = splitActivity({ hasWallet, globalOn: hasWallet ? globalOn : true, anyTableOn: hasWallet ? anyTableOn : true });
  return (
    <span className="inline-flex flex-col gap-0.5">
      <span className={`selo ${SELO[a.tone]}`} title={a.detail}>{a.label}</span>
      {showDetail && <span className="text-xs text-gray-500">{a.detail}</span>}
    </span>
  );
}
