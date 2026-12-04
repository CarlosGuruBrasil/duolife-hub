import { getAsaasConfig } from './system-settings';

export interface AsaasPayment {
  id: string;
  customer?: string;
  installment?: string | null;
  installmentNumber?: number | null;
  status?: string | null;
  billingType?: string | null;
  value?: number | string | null;
  netValue?: number | string | null;
  dueDate?: string | null;
  paymentDate?: string | null;
  clientPaymentDate?: string | null;
  confirmedDate?: string | null;
  invoiceUrl?: string | null;
  bankSlipUrl?: string | null;
  pixTransaction?: unknown;
  [key: string]: unknown;
}

export interface AsaasListResponse<T> {
  data?: T[];
  totalCount?: number;
  limit?: number;
  offset?: number;
  [key: string]: unknown;
}

export interface AsaasInstallmentsSummary {
  totalCount: number;
  paidCount: number;
  openCount: number;
  overdueCount: number;
  paidAmount: number;
  openAmount: number;
  nextDueDate: string | null;
}

export class AsaasApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public body: string
  ) {
    super(message);
    this.name = 'AsaasApiError';
  }
}

function normalizePath(path: string) {
  return path.startsWith('/') ? path : `/${path}`;
}

export async function asaasRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const config = await getAsaasConfig();
  if (!config.apiKey) {
    throw new AsaasApiError('Chave do Asaas não configurada', 0, '');
  }

  const res = await fetch(`${config.baseUrl}${normalizePath(path)}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      access_token: config.apiKey,
      ...(init.headers || {}),
    },
  });

  const body = await res.text();
  if (!res.ok) {
    throw new AsaasApiError(`Asaas request failed: ${res.status}`, res.status, body);
  }

  if (!body) return {} as T;
  return JSON.parse(body) as T;
}

export function normalizeAsaasStatus(value: string | null | undefined) {
  return String(value || '').toLowerCase();
}

export function getAsaasPaymentDate(payment: Pick<AsaasPayment, 'paymentDate' | 'clientPaymentDate' | 'confirmedDate'>) {
  return payment.paymentDate || payment.clientPaymentDate || payment.confirmedDate || null;
}

export async function getPayment(paymentId: string) {
  return asaasRequest<AsaasPayment>(`/payments/${encodeURIComponent(paymentId)}`);
}

export async function listInstallmentPayments(installmentId: string) {
  const result = await asaasRequest<AsaasListResponse<AsaasPayment>>(
    `/installments/${encodeURIComponent(installmentId)}/payments`
  );
  return result.data || [];
}

export function getInstallmentPaymentBookUrl(installmentId: string) {
  return `/installments/${encodeURIComponent(installmentId)}/paymentBook`;
}

export async function createCustomer(payload: Record<string, unknown>) {
  return asaasRequest<{ id?: string }>('/customers', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function createPayment(payload: Record<string, unknown>) {
  return asaasRequest<AsaasPayment>('/payments', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function summarizeInstallments(installments: AsaasPayment[]): AsaasInstallmentsSummary {
  return installments.reduce<AsaasInstallmentsSummary>(
    (summary, payment) => {
      const status = normalizeAsaasStatus(payment.status);
      const value = Number(payment.value) || 0;
      const isPaid = status === 'received' || status === 'confirmed';
      const isOverdue = status === 'overdue';

      summary.totalCount += 1;
      if (isPaid) {
        summary.paidCount += 1;
        summary.paidAmount += value;
      } else {
        summary.openCount += 1;
        summary.openAmount += value;
      }
      if (isOverdue) summary.overdueCount += 1;
      if (!isPaid && payment.dueDate && (!summary.nextDueDate || payment.dueDate < summary.nextDueDate)) {
        summary.nextDueDate = payment.dueDate;
      }
      return summary;
    },
    {
      totalCount: 0,
      paidCount: 0,
      openCount: 0,
      overdueCount: 0,
      paidAmount: 0,
      openAmount: 0,
      nextDueDate: null,
    }
  );
}
