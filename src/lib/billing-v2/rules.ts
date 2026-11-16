/**
 * Regras de decisão puras (sem I/O) da arquitetura de cobranças v2.
 * Todas as funções aqui são determinísticas e cobertas por testes unitários.
 */
import { addBusinessDays, compareDatesOnly } from '../business-days';
import { toCents, fromCents } from './schedule';

// ---------------------------------------------------------------------------------------------
// Modelos de cobrança
// ---------------------------------------------------------------------------------------------
export const BILLING_MODELS = {
  LEGACY: 'legacy',
  BOLETO_ENTRY_BALANCE_V2: 'boleto_entry_balance_v2',
  SINGLE_V2: 'single_v2',
  CARD_NATIVE_V2: 'card_native_v2',
} as const;

export type BillingModel = (typeof BILLING_MODELS)[keyof typeof BILLING_MODELS];

export function isV2Model(model: string | null | undefined): boolean {
  return (
    model === BILLING_MODELS.BOLETO_ENTRY_BALANCE_V2 ||
    model === BILLING_MODELS.SINGLE_V2 ||
    model === BILLING_MODELS.CARD_NATIVE_V2
  );
}

/**
 * Prazos bancários (cancelamento automático do REGISTRO do boleto pelo Asaas).
 * Não confundir com prazos contratuais (BR-031), tratados em business-days.ts.
 */
export const ENTRY_REGISTRATION_CANCELLATION_DAYS = 2;
export const BALANCE_REGISTRATION_CANCELLATION_DAYS = 20;

/** Tolerância contratual da entrada / pagamento inicial (BR-031 e item 8.1): 2 dias úteis. */
export const ENTRY_TOLERANCE_BUSINESS_DAYS = 2;

/** Limite de recusas efetivas de cartão por contratação. */
export const MAX_CARD_REFUSALS = 3;

export type V2Route =
  | { route: 'legacy'; reason: string }
  | { route: 'boleto_entry_balance'; totalPayments: number }
  | { route: 'single'; billingType: 'PIX' | 'BOLETO' }
  | { route: 'card_native'; totalPayments: number }
  | { route: 'reject'; error: string };

/**
 * Decide qual arquitetura será aplicada a uma NOVA contratação.
 * Só é chamada quando a v2 está habilitada; ordens existentes nunca passam por aqui.
 */
export function resolveV2Route(params: {
  enabled: boolean;
  billingType: string;
  totalPayments: number;
  forceRecreate?: boolean;
}): V2Route {
  if (!params.enabled) return { route: 'legacy', reason: 'v2_disabled' };
  if (params.forceRecreate) return { route: 'legacy', reason: 'force_recreate_uses_legacy_flow' };

  const billingType = String(params.billingType || '').toUpperCase();
  const n = Math.max(1, Math.floor(Number(params.totalPayments) || 1));

  if (billingType === 'PIX') {
    if (n > 1) {
      return { route: 'reject', error: 'Pix está disponível somente para pagamento à vista.' };
    }
    return { route: 'single', billingType: 'PIX' };
  }
  if (billingType === 'BOLETO') {
    return n > 1 ? { route: 'boleto_entry_balance', totalPayments: n } : { route: 'single', billingType: 'BOLETO' };
  }
  if (billingType === 'CREDIT_CARD') {
    return { route: 'card_native', totalPayments: n };
  }
  // UNDEFINED (fatura aberta, cliente escolhe no Asaas) continua no fluxo legado: a v2 exige
  // modalidade explícita para garantir "Pix somente à vista" e "entrada + saldo" no boleto.
  return { route: 'legacy', reason: 'billing_type_not_explicit' };
}

export interface CommercialTerms {
  contractTotal: number;
  installmentValue: number | null;
  totalPayments: number;
  hasEmbeddedCharges: boolean;
}

/**
 * Interpreta o resultado do motor de precificação (que lê as condições cadastradas) sem
 * recalcular juros: se a tabela comercial informa um valor de parcela cujo produto difere do
 * valor à vista além do arredondamento, o encargo comercial já está embutido e o total do
 * contrato é parcela × quantidade. Caso contrário (divisão linear), o total é o valor à vista.
 */
export function resolveCommercialTerms(params: {
  valorTotal: number;
  valorParcela: number;
  qtdParcelas: number;
}): CommercialTerms {
  const n = Math.max(1, Math.floor(Number(params.qtdParcelas) || 1));
  const totalCents = toCents(params.valorTotal);
  if (n === 1) {
    return { contractTotal: fromCents(totalCents), installmentValue: null, totalPayments: 1, hasEmbeddedCharges: false };
  }
  const parcelCents = toCents(params.valorParcela);
  const productCents = parcelCents * n;
  const isLinear = Math.abs(productCents - totalCents) <= n; // diferença só de arredondamento
  if (isLinear) {
    return { contractTotal: fromCents(totalCents), installmentValue: null, totalPayments: n, hasEmbeddedCharges: false };
  }
  return {
    contractTotal: fromCents(productCents),
    installmentValue: fromCents(parcelCents),
    totalPayments: n,
    hasEmbeddedCharges: productCents > totalCents,
  };
}

// ---------------------------------------------------------------------------------------------
// Datas efetivas de pagamento e prazos
// ---------------------------------------------------------------------------------------------

/**
 * Data efetiva em que o cliente pagou, segundo o Asaas.
 * Ordem de confiança: clientPaymentDate (data do pagamento pelo cliente) > paymentDate
 * (liquidação) > confirmedDate. Retorna null se nenhuma estiver presente — nesse caso o chamador
 * deve consultar a cobrança no Asaas antes de concluir qualquer coisa.
 */
export function resolveEffectivePaymentDate(payment: Record<string, unknown> | null | undefined): string | null {
  if (!payment) return null;
  for (const key of ['clientPaymentDate', 'paymentDate', 'confirmedDate']) {
    const raw = payment[key];
    if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  }
  return null;
}

/** Prazo final (inclusive) para pagamento da entrada: vencimento + 2 dias úteis. */
export function entryPaymentDeadline(entryDueDate: string): string {
  return addBusinessDays(entryDueDate, ENTRY_TOLERANCE_BUSINESS_DAYS);
}

export function isPaidWithinDeadline(effectivePaymentDate: string, deadline: string): boolean {
  return compareDatesOnly(effectivePaymentDate, deadline) <= 0;
}

export type EntryConfirmationDecision =
  | { action: 'issue_balance'; lateConfirmation: boolean }
  | { action: 'issue_balance_and_restore'; reason: string }
  | { action: 'review'; reason: string }
  | { action: 'ignore'; reason: string };

/**
 * Decide o que fazer quando a ENTRADA de um contrato v2 é confirmada como paga.
 *  - Pago dentro do prazo e contrato ativo: emite o saldo (mesmo que a confirmação chegue depois).
 *  - Pago dentro do prazo mas contrato cancelado pela própria rotina de inadimplência da entrada:
 *    corrige o estado (o cliente não pode ser penalizado por atraso de comunicação).
 *  - Pago depois do prazo (ou cancelado por outro motivo): análise administrativa, sem reativação.
 */
export function decideEntryConfirmation(params: {
  effectivePaymentDate: string | null;
  entryDueDate: string;
  todayIso: string;
  cotacaoStatus: string;
  cancelledByEntryDelinquency: boolean;
}): EntryConfirmationDecision {
  const deadline = entryPaymentDeadline(params.entryDueDate);
  if (!params.effectivePaymentDate) {
    return { action: 'review', reason: 'data_efetiva_de_pagamento_indisponivel' };
  }
  const onTime = isPaidWithinDeadline(params.effectivePaymentDate, deadline);
  const cancelled = params.cotacaoStatus === 'cancelada' || params.cotacaoStatus === 'recusada';

  if (!onTime) {
    return { action: 'review', reason: cancelled ? 'pagamento_tardio_contrato_cancelado' : 'pagamento_apos_prazo_da_entrada' };
  }
  if (cancelled) {
    if (params.cotacaoStatus === 'cancelada' && params.cancelledByEntryDelinquency) {
      return { action: 'issue_balance_and_restore', reason: 'pagamento_no_prazo_confirmado_apos_cancelamento' };
    }
    return { action: 'review', reason: 'contrato_cancelado_por_outro_motivo' };
  }
  const lateConfirmation = compareDatesOnly(params.todayIso, deadline) > 0;
  return { action: 'issue_balance', lateConfirmation };
}

// ---------------------------------------------------------------------------------------------
// Inadimplência (BR-031) — decisão contratual sem exclusões
// ---------------------------------------------------------------------------------------------
export type DelinquencyDecision =
  | { action: 'cancel_contract'; reason: 'entrada_nao_paga_no_prazo' | 'parcela_recorrente_apos_prazo_br031' }
  | { action: 'cancel_installment_only'; reason: string }
  | { action: 'skip'; reason: string };

/**
 * Decide o efeito contratual de uma parcela que ultrapassou o prazo da BR-031 (o prazo já foi
 * verificado pelo chamador com o billing_model persistido). Nunca envolve DELETE no Asaas.
 *  - Análise antifraude pendente: nenhuma ação.
 *  - Entrada (sequência 1) não paga, sem pagamentos e sem apólice ativa: cancela o contrato na
 *    DuoLife (parcelas futuras, legadas ou previstas, não impedem mais o cancelamento).
 *  - Entrada não paga com outro pagamento já existente (cobrança inicial substituída por carnê no
 *    legado): apenas marca a cobrança inicial administrativamente.
 *  - Parcela recorrente após o prazo: cancela o contrato na DuoLife (BR-031), mesmo havendo
 *    parcelas anteriores pagas. O cancelamento junto à seguradora segue o processo manual.
 */
export function decideDelinquencyOutcome(params: {
  contractSequence: number;
  hasAnyPaid: boolean;
  hasActiveSale: boolean;
  hasPendingRiskAnalysis?: boolean;
}): DelinquencyDecision {
  if (params.hasPendingRiskAnalysis) {
    return { action: 'skip', reason: 'analise_antifraude_pendente' };
  }
  if (params.contractSequence <= 1) {
    if (!params.hasAnyPaid && !params.hasActiveSale) {
      return { action: 'cancel_contract', reason: 'entrada_nao_paga_no_prazo' };
    }
    return { action: 'cancel_installment_only', reason: 'entrada_substituida_ou_contrato_com_pagamento' };
  }
  return { action: 'cancel_contract', reason: 'parcela_recorrente_apos_prazo_br031' };
}

// ---------------------------------------------------------------------------------------------
// Cartão de crédito — tentativas
// ---------------------------------------------------------------------------------------------
export type CardAttemptOutcome =
  | 'approved'
  | 'refused'
  | 'pending_risk_analysis'
  | 'communication_error'
  | 'unknown';

/**
 * Classifica o resultado de uma tentativa de cartão. Somente respostas explícitas do Asaas
 * contam como recusa; timeouts, erros de rede e 5xx são "communication_error" e exigem consulta
 * ao estado da cobrança antes de qualquer nova tentativa.
 */
export function classifyCardAttempt(params: {
  networkError?: boolean;
  httpStatus?: number | null;
  paymentStatus?: string | null;
  webhookEvent?: string | null;
}): { outcome: CardAttemptOutcome; countsAsRefusal: boolean } {
  const event = String(params.webhookEvent || '').toUpperCase();
  if (event) {
    if (event === 'PAYMENT_REPROVED_BY_RISK_ANALYSIS' || event === 'PAYMENT_CREDIT_CARD_CAPTURE_REFUSED') {
      return { outcome: 'refused', countsAsRefusal: true };
    }
    if (event === 'PAYMENT_AWAITING_RISK_ANALYSIS') return { outcome: 'pending_risk_analysis', countsAsRefusal: false };
    if (event === 'PAYMENT_CONFIRMED' || event === 'PAYMENT_RECEIVED' || event === 'PAYMENT_APPROVED_BY_RISK_ANALYSIS' || event === 'PAYMENT_AUTHORIZED') {
      return { outcome: 'approved', countsAsRefusal: false };
    }
    return { outcome: 'unknown', countsAsRefusal: false };
  }
  if (params.networkError) return { outcome: 'communication_error', countsAsRefusal: false };
  const status = Number(params.httpStatus || 0);
  if (!status || status >= 500 || status === 408 || status === 429) {
    return { outcome: 'communication_error', countsAsRefusal: false };
  }
  if (status >= 200 && status < 300) {
    const ps = String(params.paymentStatus || '').toUpperCase();
    if (ps === 'AWAITING_RISK_ANALYSIS') return { outcome: 'pending_risk_analysis', countsAsRefusal: false };
    if (ps === 'CONFIRMED' || ps === 'RECEIVED' || ps === 'AUTHORIZED') return { outcome: 'approved', countsAsRefusal: false };
    return { outcome: 'unknown', countsAsRefusal: false };
  }
  if (status === 400) return { outcome: 'refused', countsAsRefusal: true };
  // 401/403/404 etc.: erro de integração, não recusa do emissor
  return { outcome: 'communication_error', countsAsRefusal: false };
}

export function canAttemptCard(params: { refusalCount: number; hasPendingAttempt: boolean }): {
  allowed: boolean;
  reason?: string;
} {
  if (params.hasPendingAttempt) {
    return { allowed: false, reason: 'Existe tentativa em processamento ou análise; aguarde o resultado.' };
  }
  if (params.refusalCount >= MAX_CARD_REFUSALS) {
    return { allowed: false, reason: `Limite de ${MAX_CARD_REFUSALS} recusas de cartão atingido nesta contratação.` };
  }
  return { allowed: true };
}

// ---------------------------------------------------------------------------------------------
// Troca de modalidade
// ---------------------------------------------------------------------------------------------
export type ModalityChangeDecision =
  | { status: 'auto_approved' }
  | { status: 'pending_broker_review'; reason: string }
  | { status: 'blocked'; reason: string };

export function decideModalityChange(params: {
  todayIso: string;
  originalDueDate: string;
  hasPendingOperation: boolean;
  hasConfirmedPayment: boolean;
  targetBillingType: string;
  targetInstallments: number;
  cardRefusalCount: number;
}): ModalityChangeDecision {
  const target = String(params.targetBillingType || '').toUpperCase();
  if (params.hasConfirmedPayment) {
    return { status: 'blocked', reason: 'Já existe pagamento confirmado nesta contratação.' };
  }
  if (params.hasPendingOperation) {
    return { status: 'blocked', reason: 'Existe operação anterior pendente que ainda pode resultar em pagamento.' };
  }
  if (target === 'PIX' && params.targetInstallments > 1) {
    return { status: 'blocked', reason: 'Pix está disponível somente à vista.' };
  }
  if (target === 'CREDIT_CARD' && params.cardRefusalCount >= MAX_CARD_REFUSALS) {
    return { status: 'blocked', reason: `Limite de ${MAX_CARD_REFUSALS} recusas de cartão atingido.` };
  }
  if (!['PIX', 'BOLETO', 'CREDIT_CARD'].includes(target)) {
    return { status: 'blocked', reason: 'Modalidade de destino não permitida.' };
  }

  const deadline = entryPaymentDeadline(params.originalDueDate);
  if (compareDatesOnly(params.todayIso, params.originalDueDate) <= 0) {
    return { status: 'auto_approved' };
  }
  if (compareDatesOnly(params.todayIso, deadline) <= 0) {
    return { status: 'pending_broker_review', reason: 'Solicitação após o vencimento, dentro da tolerância de 2 dias úteis.' };
  }
  return { status: 'blocked', reason: 'Prazo de tolerância encerrado; aplica-se o fluxo contratual de cancelamento.' };
}

// ---------------------------------------------------------------------------------------------
// Proteção contra eventos fora de ordem
// ---------------------------------------------------------------------------------------------
export const PAID_STATUSES = ['paid', 'received', 'confirmed', 'received_in_cash'];

/** Eventos que podem legitimamente tirar uma cobrança do estado "paga". */
export const PAID_REVERSAL_EVENTS = [
  'PAYMENT_REFUNDED',
  'PAYMENT_PARTIALLY_REFUNDED',
  'PAYMENT_REFUND_IN_PROGRESS',
  'PAYMENT_CHARGEBACK_REQUESTED',
  'PAYMENT_CHARGEBACK_DISPUTE',
  'PAYMENT_AWAITING_CHARGEBACK_REVERSAL',
  'PAYMENT_RECEIVED_IN_CASH_UNDONE',
];

export function shouldKeepPaidStatus(currentStatus: string | null | undefined, event: string): boolean {
  const isPaid = PAID_STATUSES.includes(String(currentStatus || '').toLowerCase());
  if (!isPaid) return false;
  return !PAID_REVERSAL_EVENTS.includes(String(event || '').toUpperCase());
}
