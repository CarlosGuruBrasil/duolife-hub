/**
 * Status de parcelas (payment_installments) compartilhados entre sincronização, webhooks,
 * cálculos de matriz/atraso e telas.
 *
 * Parcelas canceladas ou removidas no Asaas são mantidas no banco como HISTÓRICO e nunca
 * devem entrar em cálculos de atraso, quitação, inadimplência ou cancelamento automático.
 */

/** Status gravado quando a cobrança foi removida/substituída no Asaas (exibido como "Removida"). */
export const DELETED_INSTALLMENT_STATUS = 'deleted';

/** Status (minúsculos) de parcelas inativas: mantidas só como histórico. */
export const INACTIVE_INSTALLMENT_STATUSES = ['cancelled', 'canceled', 'deleted'] as const;

/** Status (minúsculos) de parcelas quitadas. */
export const PAID_INSTALLMENT_STATUSES = ['paid', 'received', 'confirmed', 'received_in_cash'] as const;

export function isInactiveInstallmentStatus(status: string | null | undefined): boolean {
  return (INACTIVE_INSTALLMENT_STATUSES as readonly string[]).includes(String(status || '').toLowerCase());
}

/**
 * Cláusula SQL que mantém apenas parcelas ativas (exclui canceladas/removidas).
 * Ex.: `WHERE pi.cotacao_id = c.id AND ${buildActiveInstallmentSql('pi')}`
 */
export function buildActiveInstallmentSql(installmentAlias: string = 'pi'): string {
  const list = INACTIVE_INSTALLMENT_STATUSES.map((s) => `'${s}'`).join(', ');
  return `LOWER(COALESCE(${installmentAlias}.status, '')) NOT IN (${list})`;
}
