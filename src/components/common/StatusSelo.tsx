import type { StatusUnico } from '@/lib/status-unico';

export function StatusSelo({ status, apoio }: { status: StatusUnico; apoio?: string }) {
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <span className={`selo selo-${status.tom}`}>{status.label}</span>
      {apoio && <span className="text-xs text-[var(--text-secondary)]">{apoio}</span>}
    </span>
  );
}
