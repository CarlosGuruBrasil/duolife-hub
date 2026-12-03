/**
 * Descrição padrão das cobranças enviadas ao Asaas.
 *
 * A DuoLife é o sistema que gerencia as vendas; a corretora é o parceiro da venda. Quando não há
 * parceiro vinculado, a corretora padrão é a NET4LIFE. O nome da corretora vai sempre em maiúsculas.
 *
 * Formatos:
 *  - à vista:   "Parcela única. Seguro RC Advogado - Plano A - Corretora: XYZ"
 *  - parcelado: "Parcela X de Y. Seguro RC Advogado - Plano A - Corretora: XYZ"
 */

export const DEFAULT_BROKER_NAME = 'NET4LIFE';

/** Nome da corretora para a descrição: maiúsculas, espaços normalizados, NET4LIFE quando ausente. */
export function resolveBrokerDisplayName(name: string | null | undefined): string {
  const clean = String(name ?? '').replace(/\s+/g, ' ').trim();
  return clean ? clean.toLocaleUpperCase('pt-BR') : DEFAULT_BROKER_NAME;
}

/** Parte comum a todas as parcelas: "Seguro RC Advogado - Plano A - Corretora: XYZ". */
export function buildChargeBaseDescription(params: {
  isHealthProduct: boolean;
  plano?: string | null;
  brokerName?: string | null;
}): string {
  const produto = params.isHealthProduct ? 'Seguro RC Profissional Saúde' : 'Seguro RC Advogado';
  const plano = String(params.plano ?? '').replace(/\s+/g, ' ').trim();
  const parts = [produto];
  if (plano) parts.push(`Plano ${plano}`);
  parts.push(`Corretora: ${resolveBrokerDisplayName(params.brokerName)}`);
  return parts.join(' - ');
}

/**
 * Regrava no Asaas a descrição de cada cobrança de um parcelamento com a numeração do contrato.
 * O parcelamento do saldo (entrada + Yx) começa na parcela 2, por isso `firstNumber`.
 * Falhas não interrompem a venda: a cobrança continua válida, só com a descrição original.
 */
export async function relabelInstallmentCharges(params: {
  charges: Array<{ id: string; installmentNumber?: number | null }>;
  base: string;
  totalInstallments: number;
  firstNumber?: number;
  update: (paymentId: string, description: string) => Promise<{ ok: boolean; error?: string }>;
}): Promise<{ updated: number; failed: Array<{ id: string; error?: string }> }> {
  const sorted = [...params.charges].sort((a, b) => (a.installmentNumber ?? 0) - (b.installmentNumber ?? 0));
  const first = params.firstNumber ?? 1;
  const result = { updated: 0, failed: [] as Array<{ id: string; error?: string }> };
  for (let i = 0; i < sorted.length; i++) {
    const charge = sorted[i];
    if (!charge.id) continue;
    const description = buildInstallmentDescription(params.base, first + i, params.totalInstallments);
    try {
      const r = await params.update(charge.id, description);
      if (r.ok) result.updated++;
      else result.failed.push({ id: charge.id, error: r.error });
    } catch (err) {
      result.failed.push({ id: charge.id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return result;
}

/** Descrição completa de uma parcela ("Parcela única." quando o total é 1). */
export function buildInstallmentDescription(base: string, installmentNumber: number, totalInstallments: number): string {
  const total = Math.max(1, Math.floor(Number(totalInstallments) || 1));
  if (total === 1) return `Parcela única. ${base}`;
  const n = Math.min(total, Math.max(1, Math.floor(Number(installmentNumber) || 1)));
  return `Parcela ${n} de ${total}. ${base}`;
}

/**
 * Forma de pagamento de uma cobrança nova: 'CREDIT_CARD' ou 'BOLETO'. Usa o primeiro valor
 * informado (vazio e 'UNDEFINED' contam como não informado); qualquer outro valor vira Boleto.
 */
export function resolveOfferedBillingType(...candidates: unknown[]): 'BOLETO' | 'CREDIT_CARD' {
  for (const candidate of candidates) {
    const upper = String(candidate ?? '').trim().toUpperCase();
    if (!upper || upper === 'UNDEFINED') continue;
    return upper === 'CREDIT_CARD' ? 'CREDIT_CARD' : 'BOLETO';
  }
  return 'BOLETO';
}
