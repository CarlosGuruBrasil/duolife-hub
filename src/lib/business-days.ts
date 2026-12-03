/**
 * Utilitário para cálculo de dias úteis e manipulação de datas no padrão brasileiro (America/Sao_Paulo).
 */

function getEasterDate(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31) - 1; // 0-indexed
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month, day, 12, 0, 0);
}

function padZero(num: number): string {
  return num < 10 ? `0${num}` : `${num}`;
}

function formatDateKey(date: Date): string {
  return `${padZero(date.getMonth() + 1)}-${padZero(date.getDate())}`;
}

/**
 * Retorna os feriados nacionais fixos e móveis do Brasil para um determinado ano.
 */
function getBrazilianHolidays(year: number): Set<string> {
  const holidays = new Set<string>([
    '01-01', // Confraternização Universal
    '04-21', // Tiradentes
    '05-01', // Dia do Trabalhador
    '09-07', // Independência do Brasil
    '10-12', // Nossa Senhora Aparecida
    '11-02', // Finados
    '11-15', // Proclamação da República
    '11-20', // Dia Nacional de Zumbi e da Consciência Negra (Lei 14.759/2023)
    '12-25', // Natal
  ]);

  // Feriados móveis baseados na Páscoa
  const easter = getEasterDate(year);

  // Carnaval: 47 dias antes da Páscoa
  const carnival = new Date(easter.getTime() - 47 * 24 * 60 * 60 * 1000);
  holidays.add(formatDateKey(carnival));

  // Sexta-feira Santa (Paixão de Cristo): 2 dias antes da Páscoa
  const goodFriday = new Date(easter.getTime() - 2 * 24 * 60 * 60 * 1000);
  holidays.add(formatDateKey(goodFriday));

  // Corpus Christi: 60 dias após a Páscoa
  const corpusChristi = new Date(easter.getTime() + 60 * 24 * 60 * 60 * 1000);
  holidays.add(formatDateKey(corpusChristi));

  return holidays;
}

/**
 * Converte qualquer valor de data (Date, string ISO, YYYY-MM-DD, DD/MM/YYYY) para um Date seguro ao meio-dia.
 */
export function parseDateSafe(input: Date | string | null | undefined): Date | null {
  if (!input) return null;
  if (input instanceof Date) {
    if (isNaN(input.getTime())) return null;
    return new Date(input.getFullYear(), input.getMonth(), input.getDate(), 12, 0, 0);
  }

  const str = String(input).trim();
  if (!str) return null;

  // Formato YYYY-MM-DD ou YYYY-MM-DDT...
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
    const parts = str.slice(0, 10).split('-');
    const year = Number(parts[0]);
    const month = Number(parts[1]) - 1;
    const day = Number(parts[2]);
    return new Date(year, month, day, 12, 0, 0);
  }

  // Formato DD/MM/YYYY
  if (/^\d{2}\/\d{2}\/\d{4}/.test(str)) {
    const parts = str.slice(0, 10).split('/');
    const day = Number(parts[0]);
    const month = Number(parts[1]) - 1;
    const year = Number(parts[2]);
    return new Date(year, month, day, 12, 0, 0);
  }

  const parsed = new Date(str);
  if (isNaN(parsed.getTime())) return null;
  return new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate(), 12, 0, 0);
}

/**
 * Retorna uma data no formato string 'YYYY-MM-DD'.
 */
export function formatToISODate(date: Date): string {
  const y = date.getFullYear();
  const m = padZero(date.getMonth() + 1);
  const d = padZero(date.getDate());
  return `${y}-${m}-${d}`;
}

/**
 * Retorna a data atual (hoje) no fuso horário de Brasília no formato 'YYYY-MM-DD'.
 */
export function getTodayISODate(): string {
  return toSaoPauloISODate(new Date());
}

function toSaoPauloISODate(instant: Date): string {
  const spDateStr = instant.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const [day, month, year] = spDateStr.split('/').map(Number);
  return `${year}-${padZero(month)}-${padZero(day)}`;
}

/**
 * Converte um instante (ex.: horário de assinatura) para o dia civil de Brasília (YYYY-MM-DD).
 * Datas puras (YYYY-MM-DD, DD/MM/YYYY) e strings sem fuso explícito seguem a leitura de parseDateSafe.
 * Instantes com fuso (Z ou ±hh:mm) e objetos Date são convertidos para America/Sao_Paulo:
 * 2026-12-09T01:30:00Z (22h30 de 08/12 em Brasília) → '2026-12-08'.
 */
export function instantToSaoPauloISODate(input: Date | string | null | undefined): string | null {
  if (!input) return null;
  const hasExplicitZone =
    typeof input === 'string' && /^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:?\d{2})$/i.test(input.trim());
  if (input instanceof Date || hasExplicitZone) {
    const instant = input instanceof Date ? input : new Date(input.trim());
    if (!isNaN(instant.getTime())) return toSaoPauloISODate(instant);
  }
  const fallback = parseDateSafe(input);
  return fallback ? formatToISODate(fallback) : null;
}

/**
 * Verifica se um dia é dia útil (segunda a sexta e não feriado nacional).
 */
export function isBusinessDay(date: Date): boolean {
  const dayOfWeek = date.getDay();
  // 0 = Domingo, 6 = Sábado
  if (dayOfWeek === 0 || dayOfWeek === 6) {
    return false;
  }

  const holidays = getBrazilianHolidays(date.getFullYear());
  const key = formatDateKey(date);
  if (holidays.has(key)) {
    return false;
  }

  return true;
}

/**
 * Adiciona uma quantidade de dias úteis a uma data base.
 * Retorna no formato 'YYYY-MM-DD'.
 */
export function addBusinessDays(baseDate: Date | string, days: number): string {
  const start = parseDateSafe(baseDate) || parseDateSafe(getTodayISODate())!;
  const current = new Date(start.getTime());
  let count = 0;

  while (count < days) {
    current.setDate(current.getDate() + 1);
    if (isBusinessDay(current)) {
      count++;
    }
  }

  return formatToISODate(current);
}

/**
 * Compara duas datas considerando apenas o dia (YYYY-MM-DD).
 * Retorna:
 *  - negativo se dateA < dateB
 *  - 0 se dateA === dateB
 *  - positivo se dateA > dateB
 */
export function compareDatesOnly(dateA: Date | string, dateB: Date | string): number {
  const aSafe = parseDateSafe(dateA);
  const bSafe = parseDateSafe(dateB);

  if (!aSafe && !bSafe) return 0;
  if (!aSafe) return -1;
  if (!bSafe) return 1;

  const isoA = formatToISODate(aSafe);
  const isoB = formatToISODate(bSafe);

  return isoA.localeCompare(isoB);
}

/**
 * Verifica se uma data é estritamente anterior à data de hoje no fuso de São Paulo.
 */
export function isDateBeforeToday(date: Date | string): boolean {
  return compareDatesOnly(date, getTodayISODate()) < 0;
}

export interface CalculateBillingDueDateParams {
  rawVigencia?: Date | string | null;
  rawAssinatura?: Date | string | null;
  createdAt?: Date | string | null;
  isManualAdmin?: boolean;
  todayDate?: string; // Formato YYYY-MM-DD para testes/simulações
}

export interface CalculateBillingDueDateResult {
  ok: boolean;
  dueDate?: string;
  error?: string;
  isPastVigencia: boolean;
  isAssinadoNoPrazo: boolean;
  vigenciaIso: string;
  assinaturaIso?: string;
  maxAssinaturaToleradaIso: string;
  reason:
    | 'normal'
    | 'late_signed_on_time'
    | 'admin_override'
    | 'blocked_late_signature'
    | 'blocked_not_signed'
    | 'blocked_expired_due_date';
}

/**
 * Calcula a data de vencimento e permissão de emissão de cobrança:
 *
 * 1. Regra Padrão (Vigência futura ou presente >= hoje):
 *    - Vencimento = Data de Vigência + 2 dias úteis.
 *    - Permitido tanto para Vendedor quanto para Administrador.
 *
 * 2. Nova Regra para Contratos com Vigência no Passado (< hoje):
 *    - Se o contrato foi assinado em no máximo 2 dias úteis após a vigência:
 *      - Vendedor PODE gerar a cobrança.
 *      - Vencimento = Data da Assinatura + 2 dias úteis.
 *    - Se o contrato NÃO foi assinado no prazo tolerado (ou ainda não foi assinado):
 *      - Vendedor NÃO pode gerar (bloqueado com erro orientativo).
 *      - Administrador PODE emitir manualmente com vencimento na Data Atual + 2 dias úteis.
 */
export function calculateBillingDueDate(
  params: CalculateBillingDueDateParams
): CalculateBillingDueDateResult {
  const todayStr = params.todayDate || getTodayISODate();
  const todayDate = parseDateSafe(todayStr)!;

  const rawVigencia = params.rawVigencia || params.createdAt || todayStr;
  const vigenciaDate = parseDateSafe(rawVigencia) || todayDate;
  const vigenciaIso = formatToISODate(vigenciaDate);

  const isPastVigencia = compareDatesOnly(vigenciaDate, todayStr) < 0;
  const maxAssinaturaToleradaIso = addBusinessDays(vigenciaDate, 2);

  // A assinatura é um instante (gravado em UTC); conta o dia em que ocorreu em Brasília.
  const assinaturaDate = parseDateSafe(instantToSaoPauloISODate(params.rawAssinatura));
  const assinaturaIso = assinaturaDate ? formatToISODate(assinaturaDate) : undefined;

  // Assinatura é considerada no prazo tolerado se ocorreu em até 2 dias úteis após a vigência
  const isAssinadoNoPrazo = Boolean(
    assinaturaDate && compareDatesOnly(assinaturaDate, maxAssinaturaToleradaIso) <= 0
  );

  // 1. Cenário Normal: Vigência igual ou posterior à data atual
  if (!isPastVigencia) {
    const dueDate = addBusinessDays(vigenciaDate, 2);
    return {
      ok: true,
      dueDate,
      isPastVigencia: false,
      isAssinadoNoPrazo: !!isAssinadoNoPrazo,
      vigenciaIso,
      assinaturaIso,
      maxAssinaturaToleradaIso,
      reason: 'normal',
    };
  }

  // 2. Cenário Vigência no Passado + Assinado dentro de 2 dias úteis da vigência
  if (isAssinadoNoPrazo && assinaturaDate) {
    const vencimentoPorAssinatura = addBusinessDays(assinaturaDate, 2);

    // Salvaguarda: a API do Asaas não permite gerar cobrança com vencimento anterior à data de hoje
    if (compareDatesOnly(vencimentoPorAssinatura, todayStr) < 0) {
      if (!params.isManualAdmin) {
        return {
          ok: false,
          error: `O contrato foi assinado em ${assinaturaIso}, mas a data de vencimento da fatura correspondente (${vencimentoPorAssinatura}) já expirou. Solicite a um administrador a emissão da cobrança.`,
          isPastVigencia: true,
          isAssinadoNoPrazo: true,
          vigenciaIso,
          assinaturaIso,
          maxAssinaturaToleradaIso,
          reason: 'blocked_expired_due_date',
        };
      }
      // Se for Admin emitindo manualmente, ajusta para Hoje + 2 dias úteis
      return {
        ok: true,
        dueDate: addBusinessDays(todayStr, 2),
        isPastVigencia: true,
        isAssinadoNoPrazo: true,
        vigenciaIso,
        assinaturaIso,
        maxAssinaturaToleradaIso,
        reason: 'admin_override',
      };
    }

    return {
      ok: true,
      dueDate: vencimentoPorAssinatura,
      isPastVigencia: true,
      isAssinadoNoPrazo: true,
      vigenciaIso,
      assinaturaIso,
      maxAssinaturaToleradaIso,
      reason: 'late_signed_on_time',
    };
  }

  // 3. Cenário Vigência no Passado + Fora do prazo tolerado (ou sem assinatura)
  if (!params.isManualAdmin) {
    const error = assinaturaDate
      ? `A data de vigência do contrato (${vigenciaIso}) já passou e a assinatura (${assinaturaIso}) ultrapassou o limite de 2 dias úteis após a vigência (limite tolerado: ${maxAssinaturaToleradaIso}). Apenas administradores podem emitir esta cobrança.`
      : `A data de vigência do contrato (${vigenciaIso}) é anterior à data atual. A cobrança só pode ser gerada pelo vendedor se o contrato for assinado em até 2 dias úteis após a vigência (limite tolerado: ${maxAssinaturaToleradaIso}).`;

    return {
      ok: false,
      error,
      isPastVigencia: true,
      isAssinadoNoPrazo: false,
      vigenciaIso,
      assinaturaIso,
      maxAssinaturaToleradaIso,
      reason: assinaturaDate ? 'blocked_late_signature' : 'blocked_not_signed',
    };
  }

  // 4. Cenário Vigência no Passado + Admin emitindo com override
  return {
    ok: true,
    dueDate: addBusinessDays(todayStr, 2),
    isPastVigencia: true,
    isAssinadoNoPrazo: false,
    vigenciaIso,
    assinaturaIso,
    maxAssinaturaToleradaIso,
    reason: 'admin_override',
  };
}

/**
 * Garante que a data seja um dia útil. Se cair em sábado, domingo ou feriado nacional,
 * avança sucessivamente até o primeiro dia útil subsequente.
 */
export function ensureNextBusinessDay(baseDate: Date | string): string {
  const date = parseDateSafe(baseDate);
  if (!date) return '';
  const current = new Date(date.getTime());
  while (!isBusinessDay(current)) {
    current.setDate(current.getDate() + 1);
  }
  return formatToISODate(current);
}

export interface CancellationDeadlineResult {
  deadlineDate: string;
  installmentNumber: number;
  dueDateIso: string;
}

/**
 * Calcula a data limite de tolerância para cancelamento por inadimplência:
 * - Parcela 1: 2 dias úteis após o vencimento (via addBusinessDays).
 * - Parcelas > 1: 30 dias corridos após o vencimento, prorrogados para o próximo dia útil
 *   se o 30º dia recair em sábado, domingo ou feriado nacional.
 */
export function calculateCancellationDeadline(
  dueDate: Date | string,
  installmentNumber: number = 1
): CancellationDeadlineResult {
  const parsedDue = parseDateSafe(dueDate) || parseDateSafe(getTodayISODate())!;
  const dueDateIso = formatToISODate(parsedDue);

  if (installmentNumber <= 1) {
    // Parcela 1: 2 dias úteis
    const deadlineDate = addBusinessDays(parsedDue, 2);
    return {
      deadlineDate,
      installmentNumber: 1,
      dueDateIso,
    };
  }

  // Parcelas > 1: 30 dias corridos com prorrogação do termo final
  const rawTarget = new Date(parsedDue.getTime());
  rawTarget.setDate(rawTarget.getDate() + 30);

  const deadlineDate = ensureNextBusinessDay(rawTarget);
  return {
    deadlineDate,
    installmentNumber,
    dueDateIso,
  };
}

/** Modelo de cobrança cujo saldo usa a tolerância contratual de 20 dias úteis. */
const ENTRY_BALANCE_V2_MODEL = 'boleto_entry_balance_v2';
/** Tolerância contratual das parcelas do saldo no modelo entrada + saldo (definida pelo responsável). */
export const ENTRY_BALANCE_V2_TOLERANCE_BUSINESS_DAYS = 20;

/**
 * Prazo limite de cancelamento considerando o modelo de cobrança PERSISTIDO na ordem:
 * - Entrada / parcela 1 (qualquer modelo): 2 dias úteis.
 * - Saldo do modelo entrada + saldo (v2): 20 dias úteis após o vencimento — mesmo prazo do
 *   cancelamento automático do registro bancário configurado no Asaas.
 * - Demais parcelas de contratos legados: regra original (30 dias corridos, prorrogados para o
 *   próximo dia útil) — contratos antigos mantêm os prazos com que foram contratados.
 */
export function calculateCancellationDeadlineForModel(
  dueDate: Date | string,
  installmentNumber: number = 1,
  billingModel?: string | null
): CancellationDeadlineResult {
  if (installmentNumber > 1 && billingModel === ENTRY_BALANCE_V2_MODEL) {
    const parsedDue = parseDateSafe(dueDate) || parseDateSafe(getTodayISODate())!;
    return {
      deadlineDate: addBusinessDays(parsedDue, ENTRY_BALANCE_V2_TOLERANCE_BUSINESS_DAYS),
      installmentNumber,
      dueDateIso: formatToISODate(parsedDue),
    };
  }
  return calculateCancellationDeadline(dueDate, installmentNumber);
}

/**
 * Verifica se uma parcela já ultrapassou o prazo limite de cancelamento.
 * Retorna true apenas se a data de verificação (currentDate) for ESTRITAMENTE POSTERIOR
 * à deadlineDate (ou seja, se deadlineDate for hoje, o segurado ainda tem até o fim do dia para pagar).
 */
export function isInstallmentPastCancellationDeadline(
  dueDate: Date | string,
  installmentNumber: number,
  currentDate?: Date | string,
  billingModel?: string | null
): boolean {
  const { deadlineDate } = calculateCancellationDeadlineForModel(dueDate, installmentNumber, billingModel);
  const nowSafe = currentDate ? parseDateSafe(currentDate) : parseDateSafe(getTodayISODate());
  if (!nowSafe) return false;
  const nowStr = formatToISODate(nowSafe);
  return compareDatesOnly(nowStr, deadlineDate) > 0;
}

