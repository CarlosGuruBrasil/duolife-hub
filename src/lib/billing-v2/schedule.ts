/**
 * Cálculo puro (sem I/O) do cronograma contratual da arquitetura v2.
 *
 * Regras:
 *  - Boleto parcelado: a quantidade selecionada é o TOTAL de pagamentos, incluindo a entrada
 *    (4x = entrada + 3 parcelas do saldo).
 *  - Parcelas do saldo são mensais e tomam como base SEMPRE o vencimento da entrada
 *    (base + k meses), sem acumular deslocamentos. Meses sem o dia-base usam o último dia do mês.
 *  - Datas contratuais não são transferidas para dias úteis (podem cair em fim de semana/feriado).
 *  - Valores trabalham em centavos inteiros; o somatório do cronograma é exatamente o total do contrato.
 */

export type ScheduleRole = 'entry' | 'balance' | 'single';

export interface ScheduleItem {
  sequence: number;
  role: ScheduleRole;
  amount: number; // em reais, 2 casas
  dueDate: string; // YYYY-MM-DD
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function daysInMonth(year: number, month1to12: number): number {
  // Dia 0 do mês seguinte = último dia do mês desejado (UTC evita qualquer efeito de fuso)
  return new Date(Date.UTC(year, month1to12, 0)).getUTCDate();
}

/**
 * Soma `months` meses a uma data ISO (YYYY-MM-DD) preservando o dia-base; quando o mês de destino
 * não possui o dia, usa o último dia disponível. Implementação baseada em string (sem fuso horário).
 */
export function addMonthsClamped(isoDate: string, months: number): string {
  const m = ISO_DATE.exec(String(isoDate || '').trim().slice(0, 10));
  if (!m) throw new Error(`Data inválida para cálculo de vencimento: ${isoDate}`);
  if (!Number.isInteger(months)) throw new Error('Quantidade de meses deve ser inteira');

  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);

  const totalMonths = year * 12 + (month - 1) + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12) + 1;
  const targetDay = Math.min(day, daysInMonth(targetYear, targetMonth));

  return `${targetYear}-${pad(targetMonth)}-${pad(targetDay)}`;
}

export function toCents(value: number): number {
  if (!Number.isFinite(value)) throw new Error(`Valor monetário inválido: ${value}`);
  return Math.round(value * 100);
}

export function fromCents(cents: number): number {
  return Math.round(cents) / 100;
}

export interface BuildBoletoScheduleParams {
  /** Total contratual (já com encargos comerciais embutidos na tabela, quando houver). */
  contractTotal: number;
  /** Valor de cada parcela segundo a tabela comercial (opcional). */
  installmentValue?: number | null;
  /** Total de pagamentos incluindo a entrada (>= 2). */
  totalPayments: number;
  /** Vencimento da entrada (YYYY-MM-DD) — já calculado pela regra de dias úteis. */
  entryDueDate: string;
}

/**
 * Monta o cronograma "entrada + saldo" para boleto parcelado.
 *
 * As parcelas do saldo são todas iguais (requisito do parcelamento nativo do Asaas, que usa um
 * único `installmentValue`); eventual resíduo de centavos é absorvido pela ENTRADA, garantindo
 * somatório exato ao total do contrato.
 */
export function buildBoletoEntryBalanceSchedule(params: BuildBoletoScheduleParams): ScheduleItem[] {
  const n = Math.floor(Number(params.totalPayments));
  if (!Number.isFinite(n) || n < 2) {
    throw new Error('Boleto parcelado exige ao menos 2 pagamentos (entrada + 1 parcela).');
  }

  const totalCents = toCents(params.contractTotal);
  if (totalCents <= 0) throw new Error('Total do contrato deve ser positivo.');

  let parcelCents: number;
  if (params.installmentValue != null && Number(params.installmentValue) > 0) {
    parcelCents = toCents(Number(params.installmentValue));
  } else {
    parcelCents = Math.floor(totalCents / n);
  }

  const balanceCents = parcelCents * (n - 1);
  const entryCents = totalCents - balanceCents;

  if (entryCents <= 0 || parcelCents <= 0) {
    throw new Error('Valores de parcelamento inconsistentes com o total do contrato.');
  }

  const items: ScheduleItem[] = [
    { sequence: 1, role: 'entry', amount: fromCents(entryCents), dueDate: params.entryDueDate.slice(0, 10) },
  ];
  for (let k = 1; k < n; k++) {
    items.push({
      sequence: k + 1,
      role: 'balance',
      amount: fromCents(parcelCents),
      dueDate: addMonthsClamped(params.entryDueDate, k),
    });
  }
  return items;
}

export function buildSingleSchedule(total: number, dueDate: string): ScheduleItem[] {
  const cents = toCents(total);
  if (cents <= 0) throw new Error('Total do contrato deve ser positivo.');
  return [{ sequence: 1, role: 'single', amount: fromCents(cents), dueDate: dueDate.slice(0, 10) }];
}

export function sumScheduleCents(items: ScheduleItem[]): number {
  return items.reduce((acc, it) => acc + toCents(it.amount), 0);
}
