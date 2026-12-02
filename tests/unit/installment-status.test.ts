import { describe, it, expect } from 'vitest';
import {
  buildActiveInstallmentSql,
  isInactiveInstallmentStatus,
} from '@/lib/installment-status';
import {
  buildMaxOverdueSql,
  buildExcludeOrphanInstallmentSql,
  getCotacaoMatrixFilterSql,
  getSaleMatrixFilterSql,
} from '@/lib/status-matrix';
import { formatStatusLabel } from '@/lib/format';

describe('Parcelas canceladas/removidas — histórico fora dos cálculos', () => {
  it('identifica status inativos sem diferenciar maiúsculas', () => {
    expect(isInactiveInstallmentStatus('deleted')).toBe(true);
    expect(isInactiveInstallmentStatus('CANCELLED')).toBe(true);
    expect(isInactiveInstallmentStatus('canceled')).toBe(true);
    expect(isInactiveInstallmentStatus('pending')).toBe(false);
    expect(isInactiveInstallmentStatus('overdue')).toBe(false);
    expect(isInactiveInstallmentStatus(null)).toBe(false);
  });

  it('gera cláusula SQL de parcelas ativas para o alias informado', () => {
    expect(buildActiveInstallmentSql('pi_x')).toBe(
      "LOWER(COALESCE(pi_x.status, '')) NOT IN ('cancelled', 'canceled', 'deleted')"
    );
  });

  it('cálculo de dias de atraso ignora parcelas canceladas/removidas', () => {
    const overdueSql = buildMaxOverdueSql('c.id', 's');
    expect(overdueSql).toContain("LOWER(COALESCE(pi_o.status, '')) NOT IN ('cancelled', 'canceled', 'deleted')");
    expect(overdueSql).toContain("LOWER(COALESCE(pi_sub.status, '')) NOT IN ('cancelled', 'canceled', 'deleted')");
  });

  it('regra de cobrança substituída considera apenas parcelas ativas do carnê', () => {
    expect(buildExcludeOrphanInstallmentSql('pi')).toContain(
      "LOWER(COALESCE(pi_sub.status, '')) NOT IN ('cancelled', 'canceled', 'deleted')"
    );
  });

  it('filtros de quitação (cotações e vendas) ignoram parcelas inativas', () => {
    const cot = getCotacaoMatrixFilterSql(null, 'em_dia', 'c', 's').join(' ');
    const sale = getSaleMatrixFilterSql(null, 'em_dia', 's', 'c').join(' ');
    for (const clause of [cot, sale]) {
      expect(clause).toContain("LOWER(COALESCE(pi_f.status, '')) NOT IN ('cancelled', 'canceled', 'deleted')");
    }
  });

  it('exibe parcela removida como "Removida"', () => {
    expect(formatStatusLabel('deleted')).toBe('Removida');
    expect(formatStatusLabel('canceled')).toBe('Cancelado');
  });
});
