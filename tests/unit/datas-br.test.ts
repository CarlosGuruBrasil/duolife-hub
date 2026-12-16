import { describe, expect, it } from 'vitest';
import { brParaIso, formatDate, formatPolicyValidity } from '../../src/lib/format';
import { gerarVendasCSV } from '../../src/lib/vendas-csv';
import { toIsoDate } from '../../src/lib/csv-row-mapper';
import { parseDateFlexible } from '../../src/lib/csv-import';

describe('datas em dd/mm/aaaa nunca são lidas como mm/dd', () => {
  it('converte barra para ISO e não mexe no resto', () => {
    expect(brParaIso('1/11/2025')).toBe('2025-11-01');
    expect(brParaIso('2026-11-01')).toBe('2026-11-01');
  });

  it('telas e vigência', () => {
    expect(formatDate('01/11/2026')).toBe('01/11/2026');
    expect(formatDate('25/11/2026')).toBe('25/11/2026');
    expect(formatPolicyValidity('01/11/2026')).toBe('01/11/2026 — 31/10/2027');
  });

  it('importação', () => {
    expect(toIsoDate('01/11/2026')).toBe('2026-11-01');
    expect(parseDateFlexible('01/11/2026')?.toISOString().slice(0, 10)).toBe('2026-11-01');
  });

  it('relatório CSV', () => {
    const csv = gerarVendasCSV([
      { id: '1', premio_total: 1, client_data: { dataInicioVigencia: '25/11/2026', dataRetroativa: '1/11/2025' } },
      { id: '2', premio_total: 1, created_at: new Date('2026-11-05T12:00:00Z'), client_data: {} },
    ]);
    expect(csv).toContain('25/11/2026 — 24/11/2027');
    expect(csv).toContain('01/11/2025');
    expect(csv).toContain('05/11/2026 — 04/11/2027');
  });
});
