import { describe, it, expect } from 'vitest';
import {
  addMonthsClamped,
  buildBoletoEntryBalanceSchedule,
  buildSingleSchedule,
  sumScheduleCents,
  toCents,
} from '@/lib/billing-v2/schedule';
import {
  BALANCE_REGISTRATION_CANCELLATION_DAYS,
  ENTRY_REGISTRATION_CANCELLATION_DAYS,
  canAttemptCard,
  classifyCardAttempt,
  decideDelinquencyOutcome,
  decideEntryConfirmation,
  decideModalityChange,
  entryPaymentDeadline,
  resolveCommercialTerms,
  resolveEffectivePaymentDate,
  resolveV2Route,
  shouldKeepPaidStatus,
} from '@/lib/billing-v2/rules';
import {
  calculateBillingDueDate,
  calculateCancellationDeadlineForModel,
  isInstallmentPastCancellationDeadline,
} from '@/lib/business-days';

describe('billing v2 — vencimentos mensais', () => {
  it('usa o último dia do mês a partir da data-base original, sem acumular deslocamentos', () => {
    expect(addMonthsClamped('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonthsClamped('2028-01-31', 1)).toBe('2028-02-29'); // ano bissexto
    expect(addMonthsClamped('2027-01-31', 2)).toBe('2027-03-31');
    expect(addMonthsClamped('2027-01-31', 3)).toBe('2027-04-30');
    expect(addMonthsClamped('2027-01-30', 1)).toBe('2027-02-28');
    expect(addMonthsClamped('2026-12-20', 1)).toBe('2027-01-20');
    expect(addMonthsClamped('2026-12-20', 3)).toBe('2027-03-20');
  });

  it('não transfere vencimentos contratuais para dias úteis (fim de semana/feriado permanecem)', () => {
    // 21/04/2027 é feriado (Tiradentes); 20/03/2027 é sábado
    expect(addMonthsClamped('2027-02-21', 2)).toBe('2027-04-21');
    expect(addMonthsClamped('2026-12-20', 3)).toBe('2027-03-20');
  });

  it('rejeita data inválida', () => {
    expect(() => addMonthsClamped('20/12/2026', 1)).toThrow();
  });
});

describe('billing v2 — cronograma boleto entrada + saldo', () => {
  it('4x = entrada + 3 parcelas, vencimentos a partir da entrada', () => {
    const items = buildBoletoEntryBalanceSchedule({
      contractTotal: 1200,
      installmentValue: 300,
      totalPayments: 4,
      entryDueDate: '2026-12-20',
    });
    expect(items).toHaveLength(4);
    expect(items.map((i) => i.role)).toEqual(['entry', 'balance', 'balance', 'balance']);
    expect(items.map((i) => i.dueDate)).toEqual(['2026-12-20', '2027-01-20', '2027-02-20', '2027-03-20']);
    expect(items.map((i) => i.amount)).toEqual([300, 300, 300, 300]);
    expect(sumScheduleCents(items)).toBe(toCents(1200));
  });

  it('divisão linear: resíduo de centavos vai para a entrada e o somatório é exato', () => {
    const items = buildBoletoEntryBalanceSchedule({ contractTotal: 100, totalPayments: 3, entryDueDate: '2027-01-31' });
    expect(items.map((i) => i.amount)).toEqual([33.34, 33.33, 33.33]);
    expect(sumScheduleCents(items)).toBe(10000);
    expect(items.map((i) => i.dueDate)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31']);
  });

  it('meses com 28, 29, 30 e 31 dias', () => {
    const items = buildBoletoEntryBalanceSchedule({ contractTotal: 500, totalPayments: 5, entryDueDate: '2028-01-31' });
    expect(items.map((i) => i.dueDate)).toEqual(['2028-01-31', '2028-02-29', '2028-03-31', '2028-04-30', '2028-05-31']);
  });

  it('exige ao menos 2 pagamentos e valores consistentes', () => {
    expect(() => buildBoletoEntryBalanceSchedule({ contractTotal: 100, totalPayments: 1, entryDueDate: '2027-01-10' })).toThrow();
    expect(() =>
      buildBoletoEntryBalanceSchedule({ contractTotal: 100, installmentValue: 60, totalPayments: 3, entryDueDate: '2027-01-10' })
    ).toThrow();
  });

  it('à vista gera uma única cobrança', () => {
    expect(buildSingleSchedule(999.9, '2027-01-10')).toEqual([{ sequence: 1, role: 'single', amount: 999.9, dueDate: '2027-01-10' }]);
  });

  it('vencimento da entrada = início da vigência + 2 dias úteis (regra existente reutilizada)', () => {
    // Vigência sexta 18/12/2026 -> segunda 21/12 (1) -> terça 22/12 (2)
    const r = calculateBillingDueDate({ rawVigencia: '2026-12-18', todayDate: '2026-12-10' });
    expect(r.ok).toBe(true);
    expect(r.dueDate).toBe('2026-12-22');
    // Vigência 23/12/2026 (quarta) -> 24/12 (1), 25/12 Natal, 26-27 fim de semana -> 28/12 (2)
    expect(calculateBillingDueDate({ rawVigencia: '2026-12-23', todayDate: '2026-12-10' }).dueDate).toBe('2026-12-28');
  });

  it('prazos bancários configurados: entrada D+2 e saldo D+20', () => {
    expect(ENTRY_REGISTRATION_CANCELLATION_DAYS).toBe(2);
    expect(BALANCE_REGISTRATION_CANCELLATION_DAYS).toBe(20);
  });
});

describe('billing v2 — roteamento e condições comerciais', () => {
  it('desligado: sempre legado', () => {
    expect(resolveV2Route({ enabled: false, billingType: 'BOLETO', totalPayments: 4 }).route).toBe('legacy');
  });
  it('Pix somente à vista', () => {
    expect(resolveV2Route({ enabled: true, billingType: 'PIX', totalPayments: 1 })).toEqual({ route: 'single', billingType: 'PIX' });
    expect(resolveV2Route({ enabled: true, billingType: 'PIX', totalPayments: 3 }).route).toBe('reject');
  });
  it('boleto parcelado -> entrada + saldo; boleto 1x -> cobrança única', () => {
    expect(resolveV2Route({ enabled: true, billingType: 'BOLETO', totalPayments: 4 })).toEqual({ route: 'boleto_entry_balance', totalPayments: 4 });
    expect(resolveV2Route({ enabled: true, billingType: 'BOLETO', totalPayments: 1 }).route).toBe('single');
  });
  it('cartão mantém parcelamento nativo; UNDEFINED e regeração forçada permanecem no legado', () => {
    expect(resolveV2Route({ enabled: true, billingType: 'CREDIT_CARD', totalPayments: 6 }).route).toBe('card_native');
    expect(resolveV2Route({ enabled: true, billingType: 'UNDEFINED', totalPayments: 4 }).route).toBe('legacy');
    expect(resolveV2Route({ enabled: true, billingType: 'BOLETO', totalPayments: 4, forceRecreate: true }).route).toBe('legacy');
  });
  it('preserva encargo comercial embutido na tabela sem reaplicar juros', () => {
    const t = resolveCommercialTerms({ valorTotal: 1000, valorParcela: 275, qtdParcelas: 4 });
    expect(t).toEqual({ contractTotal: 1100, installmentValue: 275, totalPayments: 4, hasEmbeddedCharges: true });
  });
  it('divisão linear usa o valor à vista como total', () => {
    const t = resolveCommercialTerms({ valorTotal: 100, valorParcela: 33.33, qtdParcelas: 3 });
    expect(t).toEqual({ contractTotal: 100, installmentValue: null, totalPayments: 3, hasEmbeddedCharges: false });
  });
});

describe('billing v2 — confirmação da entrada', () => {
  const base = { entryDueDate: '2026-12-22', cotacaoStatus: 'pagamento_gerado', cancelledByEntryDelinquency: false };
  // prazo = 22/12 + 2 úteis = 24/12/2026
  it('prazo final da entrada = vencimento + 2 dias úteis', () => {
    expect(entryPaymentDeadline('2026-12-22')).toBe('2026-12-24');
  });
  it('pagamento antecipado, no vencimento e na tolerância emitem o saldo', () => {
    for (const d of ['2026-12-15', '2026-12-22', '2026-12-24']) {
      expect(decideEntryConfirmation({ ...base, effectivePaymentDate: d, todayIso: d }).action).toBe('issue_balance');
    }
  });
  it('pagamento feito no prazo mas confirmado depois continua válido', () => {
    const r = decideEntryConfirmation({ ...base, effectivePaymentDate: '2026-12-24', todayIso: '2027-01-04' });
    expect(r).toEqual({ action: 'issue_balance', lateConfirmation: true });
  });
  it('pagamento realmente tardio vai para análise', () => {
    expect(decideEntryConfirmation({ ...base, effectivePaymentDate: '2026-12-28', todayIso: '2026-12-28' }).action).toBe('review');
  });
  it('contrato cancelado pela rotina da entrada e pagamento no prazo: corrige o estado', () => {
    const r = decideEntryConfirmation({
      ...base,
      cotacaoStatus: 'cancelada',
      cancelledByEntryDelinquency: true,
      effectivePaymentDate: '2026-12-23',
      todayIso: '2027-01-05',
    });
    expect(r.action).toBe('issue_balance_and_restore');
  });
  it('contrato cancelado por outro motivo: análise, sem reativação', () => {
    const r = decideEntryConfirmation({ ...base, cotacaoStatus: 'cancelada', effectivePaymentDate: '2026-12-23', todayIso: '2026-12-23' });
    expect(r.action).toBe('review');
  });
  it('sem data efetiva: nunca presume pagamento no prazo', () => {
    expect(decideEntryConfirmation({ ...base, effectivePaymentDate: null, todayIso: '2026-12-23' }).action).toBe('review');
  });
  it('data efetiva prioriza clientPaymentDate', () => {
    expect(resolveEffectivePaymentDate({ clientPaymentDate: '2026-12-23', paymentDate: '2026-12-26' })).toBe('2026-12-23');
    expect(resolveEffectivePaymentDate({ paymentDate: '2026-12-26' })).toBe('2026-12-26');
    expect(resolveEffectivePaymentDate({})).toBeNull();
  });
});

describe('billing v2 — inadimplência sem exclusões', () => {
  it('entrada não paga: cancela contrato mesmo com parcelas futuras', () => {
    expect(decideDelinquencyOutcome({ contractSequence: 1, hasAnyPaid: false, hasActiveSale: false }).action).toBe('cancel_contract');
  });
  it('parcela anterior paga não impede o cancelamento contratual da recorrente', () => {
    expect(decideDelinquencyOutcome({ contractSequence: 3, hasAnyPaid: true, hasActiveSale: true })).toEqual({
      action: 'cancel_contract',
      reason: 'parcela_recorrente_apos_prazo_br031',
    });
  });
  it('cobrança inicial substituída (já há pagamento): só marcação administrativa', () => {
    expect(decideDelinquencyOutcome({ contractSequence: 1, hasAnyPaid: true, hasActiveSale: false }).action).toBe('cancel_installment_only');
  });
  it('análise antifraude pendente não é inadimplência', () => {
    expect(decideDelinquencyOutcome({ contractSequence: 1, hasAnyPaid: false, hasActiveSale: false, hasPendingRiskAnalysis: true }).action).toBe('skip');
  });
});

describe('BR-031 — prazos pelo modelo persistido', () => {
  it('saldo v2: 20 dias úteis após o vencimento', () => {
    // 04/06/2027 (sexta) + 20 dias úteis = 02/07/2027 (sexta) — sem feriados no período
    expect(calculateCancellationDeadlineForModel('2027-06-04', 2, 'boleto_entry_balance_v2').deadlineDate).toBe('2027-07-02');
    expect(isInstallmentPastCancellationDeadline('2027-06-04', 2, '2027-07-02', 'boleto_entry_balance_v2')).toBe(false);
    expect(isInstallmentPastCancellationDeadline('2027-06-04', 2, '2027-07-05', 'boleto_entry_balance_v2')).toBe(true);
  });
  it('saldo v2 considera feriados (Carnaval 09/02/2027)', () => {
    expect(calculateCancellationDeadlineForModel('2027-01-22', 2, 'boleto_entry_balance_v2').deadlineDate).toBe('2027-02-22');
  });
  it('legado: mantém 30 dias corridos (prorrogados ao próximo dia útil)', () => {
    expect(calculateCancellationDeadlineForModel('2026-09-18', 2, 'legacy').deadlineDate).toBe('2026-10-19');
    expect(calculateCancellationDeadlineForModel('2026-09-18', 2, null).deadlineDate).toBe('2026-10-19');
  });
  it('entrada: 2 dias úteis em qualquer modelo', () => {
    expect(calculateCancellationDeadlineForModel('2026-12-22', 1, 'boleto_entry_balance_v2').deadlineDate).toBe('2026-12-24');
    expect(calculateCancellationDeadlineForModel('2026-12-22', 1, 'legacy').deadlineDate).toBe('2026-12-24');
  });
});

describe('billing v2 — cartão de crédito', () => {
  it('timeout/falha de rede/5xx não contam como recusa', () => {
    expect(classifyCardAttempt({ networkError: true })).toEqual({ outcome: 'communication_error', countsAsRefusal: false });
    expect(classifyCardAttempt({ httpStatus: 502 }).countsAsRefusal).toBe(false);
    expect(classifyCardAttempt({ httpStatus: 0 }).countsAsRefusal).toBe(false);
  });
  it('recusa explícita do Asaas conta', () => {
    expect(classifyCardAttempt({ httpStatus: 400 })).toEqual({ outcome: 'refused', countsAsRefusal: true });
    expect(classifyCardAttempt({ webhookEvent: 'PAYMENT_REPROVED_BY_RISK_ANALYSIS' }).countsAsRefusal).toBe(true);
    expect(classifyCardAttempt({ webhookEvent: 'PAYMENT_CREDIT_CARD_CAPTURE_REFUSED' }).countsAsRefusal).toBe(true);
  });
  it('análise antifraude não é recusa', () => {
    expect(classifyCardAttempt({ webhookEvent: 'PAYMENT_AWAITING_RISK_ANALYSIS' })).toEqual({ outcome: 'pending_risk_analysis', countsAsRefusal: false });
    expect(classifyCardAttempt({ httpStatus: 200, paymentStatus: 'AWAITING_RISK_ANALYSIS' }).outcome).toBe('pending_risk_analysis');
  });
  it('1ª e 2ª recusas permitem nova tentativa; 3ª bloqueia (contador da contratação)', () => {
    expect(canAttemptCard({ refusalCount: 1, hasPendingAttempt: false }).allowed).toBe(true);
    expect(canAttemptCard({ refusalCount: 2, hasPendingAttempt: false }).allowed).toBe(true);
    expect(canAttemptCard({ refusalCount: 3, hasPendingAttempt: false }).allowed).toBe(false);
  });
  it('tentativa pendente bloqueia transação concorrente', () => {
    expect(canAttemptCard({ refusalCount: 0, hasPendingAttempt: true }).allowed).toBe(false);
  });
});

describe('billing v2 — troca de modalidade', () => {
  const base = {
    originalDueDate: '2026-12-22',
    hasPendingOperation: false,
    hasConfirmedPayment: false,
    targetBillingType: 'BOLETO',
    targetInstallments: 4,
    cardRefusalCount: 1,
  };
  it('antes e no dia do vencimento: automática', () => {
    expect(decideModalityChange({ ...base, todayIso: '2026-12-20' }).status).toBe('auto_approved');
    expect(decideModalityChange({ ...base, todayIso: '2026-12-22' }).status).toBe('auto_approved');
  });
  it('após o vencimento, dentro da tolerância: análise da corretora', () => {
    expect(decideModalityChange({ ...base, todayIso: '2026-12-24' }).status).toBe('pending_broker_review');
  });
  it('após a tolerância: bloqueada', () => {
    expect(decideModalityChange({ ...base, todayIso: '2026-12-28' }).status).toBe('blocked');
  });
  it('operação pendente ou pagamento confirmado bloqueiam (sem cobranças concorrentes)', () => {
    expect(decideModalityChange({ ...base, todayIso: '2026-12-20', hasPendingOperation: true }).status).toBe('blocked');
    expect(decideModalityChange({ ...base, todayIso: '2026-12-20', hasConfirmedPayment: true }).status).toBe('blocked');
  });
  it('cartão -> Pix somente à vista; cartão bloqueado após 3 recusas', () => {
    expect(decideModalityChange({ ...base, todayIso: '2026-12-20', targetBillingType: 'PIX', targetInstallments: 1 }).status).toBe('auto_approved');
    expect(decideModalityChange({ ...base, todayIso: '2026-12-20', targetBillingType: 'PIX', targetInstallments: 2 }).status).toBe('blocked');
    expect(decideModalityChange({ ...base, todayIso: '2026-12-20', targetBillingType: 'CREDIT_CARD', cardRefusalCount: 3 }).status).toBe('blocked');
  });
});

describe('webhooks — eventos fora de ordem', () => {
  it('OVERDUE/UPDATED atrasado não rebaixa cobrança paga', () => {
    expect(shouldKeepPaidStatus('received', 'PAYMENT_OVERDUE')).toBe(true);
    expect(shouldKeepPaidStatus('confirmed', 'PAYMENT_UPDATED')).toBe(true);
  });
  it('estorno e chargeback podem alterar cobrança paga', () => {
    expect(shouldKeepPaidStatus('received', 'PAYMENT_REFUNDED')).toBe(false);
    expect(shouldKeepPaidStatus('received', 'PAYMENT_CHARGEBACK_REQUESTED')).toBe(false);
  });
  it('cobrança não paga segue o evento', () => {
    expect(shouldKeepPaidStatus('pending', 'PAYMENT_OVERDUE')).toBe(false);
  });
});
