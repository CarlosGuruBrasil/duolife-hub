import { getAsaasConfig } from './system-settings';
import { logger } from './logger';

/**
 * Consulta de cobranças direto na API do Asaas.
 *
 * Os links de boleto gravados no banco (importados do Wix/CSV ou de webhooks
 * antigos) apontam para PDFs assinados que expiram — abrir depois disso dá
 * página de erro. Aqui buscamos a cobrança em tempo real, o que devolve
 * `invoiceUrl`/`bankSlipUrl` válidos no momento do clique.
 */

export interface AsaasCharge {
  id: string;
  customer: string;
  installment: string | null;
  installmentNumber: number | null;
  description: string | null;
  billingType: string;
  status: string;
  value: number;
  netValue: number | null;
  dateCreated: string | null;
  dueDate: string | null;
  originalDueDate: string | null;
  paymentDate: string | null;
  invoiceUrl: string | null;
  bankSlipUrl: string | null;
  transactionReceiptUrl: string | null;
  invoiceNumber: string | null;
  externalReference: string | null;
  deleted: boolean;
}

export interface AsaasChargesLookup {
  ok: boolean;
  error?: string;
  /** IDs de cliente no Asaas efetivamente consultados. */
  customerIds: string[];
  charges: AsaasCharge[];
  /** true quando a API cortou a listagem no teto de páginas. */
  truncated: boolean;
}

const MAX_PAGES = 10;
const PAGE_SIZE = 100;

function toNumber(value: unknown): number {
  const n = typeof value === 'number' ? value : parseFloat(String(value ?? ''));
  return isNaN(n) ? 0 : n;
}

function toStringOrNull(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number') return String(value);
  return null;
}

function normalizeCharge(raw: Record<string, unknown>): AsaasCharge {
  return {
    id: String(raw.id ?? ''),
    customer: String(raw.customer ?? ''),
    installment: toStringOrNull(raw.installment),
    installmentNumber:
      typeof raw.installmentNumber === 'number' ? raw.installmentNumber : null,
    description: toStringOrNull(raw.description),
    billingType: String(raw.billingType ?? 'UNDEFINED'),
    status: String(raw.status ?? 'UNKNOWN'),
    value: toNumber(raw.value),
    netValue: raw.netValue == null ? null : toNumber(raw.netValue),
    dateCreated: toStringOrNull(raw.dateCreated),
    dueDate: toStringOrNull(raw.dueDate),
    originalDueDate: toStringOrNull(raw.originalDueDate),
    paymentDate: toStringOrNull(raw.paymentDate) ?? toStringOrNull(raw.clientPaymentDate),
    invoiceUrl: toStringOrNull(raw.invoiceUrl),
    bankSlipUrl: toStringOrNull(raw.bankSlipUrl),
    transactionReceiptUrl: toStringOrNull(raw.transactionReceiptUrl) ?? toStringOrNull(raw.receiptUrl),
    invoiceNumber: toStringOrNull(raw.invoiceNumber),
    externalReference: toStringOrNull(raw.externalReference),
    deleted: raw.deleted === true,
  };
}

/**
 * Erro lançado quando o Asaas não respondeu de forma confiável (429, 5xx, 401/403, falha de rede)
 * mesmo após as tentativas. Quem sincroniza deve ABORTAR a cotação ao receber este erro, nunca
 * interpretar a falha como "cobrança inexistente" (isso causava expurgo indevido de parcelas).
 */
export class AsaasUnavailableError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'AsaasUnavailableError';
    this.status = status;
  }
}

const ASAAS_GET_MAX_ATTEMPTS = 4;

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function retryDelayMs(attempt: number, retryAfterHeader: string | null): number {
  const retryAfter = retryAfterHeader ? Number(retryAfterHeader) : NaN;
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(retryAfter * 1000, 30_000);
  return Math.min(1000 * 2 ** (attempt - 1), 8000);
}

async function asaasGet(
  baseUrl: string,
  apiKey: string,
  path: string
): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  let lastStatus = 0;
  let lastError = '';

  for (let attempt = 1; attempt <= ASAAS_GET_MAX_ATTEMPTS; attempt++) {
    let retryAfter: string | null = null;
    try {
      const res = await fetch(`${baseUrl}${path}`, {
        method: 'GET',
        headers: { access_token: apiKey, 'Content-Type': 'application/json' },
        cache: 'no-store',
      });
      lastStatus = res.status;

      if (res.status === 401 || res.status === 403) {
        throw new AsaasUnavailableError(`Asaas recusou a autenticação (HTTP ${res.status})`, res.status);
      }

      if (!isRetryableStatus(res.status)) {
        const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        return { ok: res.ok, status: res.status, body };
      }

      retryAfter = res.headers.get('retry-after');
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      if (err instanceof AsaasUnavailableError) throw err;
      lastStatus = 0;
      lastError = err instanceof Error ? err.message : 'falha de rede';
    }

    if (attempt < ASAAS_GET_MAX_ATTEMPTS) {
      const delay = retryDelayMs(attempt, retryAfter);
      logger.warn({ path, attempt, status: lastStatus, delay }, 'asaas.get.retrying');
      await new Promise((r) => setTimeout(r, delay));
    }
  }

  throw new AsaasUnavailableError(
    `Asaas indisponível após ${ASAAS_GET_MAX_ATTEMPTS} tentativas (${lastError || 'sem resposta'})`,
    lastStatus
  );
}

/**
 * Consulta uma cobrança individual diretamente na API do Asaas por ID (/payments/{id}).
 */
export async function getAsaasPayment(
  paymentId: string
): Promise<{ ok: boolean; charge?: AsaasCharge; error?: string }> {
  if (!paymentId || !paymentId.trim()) {
    return { ok: false, error: 'ID da cobrança Asaas inválido' };
  }

  const { apiKey, baseUrl } = await getAsaasConfig();
  if (!apiKey) {
    return { ok: false, error: 'Chave de API do Asaas não configurada' };
  }

  const cleanId = paymentId.trim();

  try {
    const { ok, status, body } = await asaasGet(
      baseUrl,
      apiKey,
      `/payments/${encodeURIComponent(cleanId)}`
    );

    if (!ok || !body || !body.id) {
      const firstError = Array.isArray(body?.errors) && body.errors.length > 0
        ? (body.errors[0] as Record<string, unknown>).description
        : body?.message;
      return {
        ok: false,
        error: String(firstError || `Cobrança ${cleanId} não encontrada no Asaas (HTTP ${status})`),
      };
    }

    return { ok: true, charge: normalizeCharge(body) };
  } catch (err) {
    if (err instanceof AsaasUnavailableError) throw err;
    logger.error({ err, paymentId: cleanId }, 'asaas.payment.get_failed');
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Falha ao consultar cobrança no Asaas',
    };
  }
}

/**
 * Consulta todas as cobranças filhas de um carnê parcelado (/payments?installment={id}&limit=100).
 */
export async function listAsaasInstallmentPayments(
  installmentId: string
): Promise<{ ok: boolean; charges: AsaasCharge[]; error?: string }> {
  if (!installmentId || !installmentId.trim()) {
    return { ok: false, charges: [], error: 'ID do parcelamento Asaas inválido' };
  }

  const { apiKey, baseUrl } = await getAsaasConfig();
  if (!apiKey) {
    return { ok: false, charges: [], error: 'Chave de API do Asaas não configurada' };
  }

  const cleanId = installmentId.trim();

  try {
    const { ok, status, body } = await asaasGet(
      baseUrl,
      apiKey,
      `/payments?installment=${encodeURIComponent(cleanId)}&limit=100`
    );

    if (!ok || !Array.isArray(body?.data)) {
      const firstError = Array.isArray(body?.errors) && body.errors.length > 0
        ? (body.errors[0] as Record<string, unknown>).description
        : body?.message;
      return {
        ok: false,
        charges: [],
        error: String(firstError || `Erro ao listar parcelas do carnê ${cleanId} (HTTP ${status})`),
      };
    }

    const charges = (body.data as Array<Record<string, unknown>>).map(normalizeCharge);
    charges.sort((a, b) => (a.installmentNumber ?? 0) - (b.installmentNumber ?? 0));

    return { ok: true, charges };
  } catch (err) {
    if (err instanceof AsaasUnavailableError) throw err;
    logger.error({ err, installmentId: cleanId }, 'asaas.installment.list_failed');
    return {
      ok: false,
      charges: [],
      error: err instanceof Error ? err.message : 'Falha ao listar parcelas do carnê no Asaas',
    };
  }
}

/** Resolve os IDs de cliente no Asaas a partir do CPF/CNPJ. */
export async function findAsaasCustomerIdsByDocument(
  cpfCnpj: string
): Promise<string[]> {
  const doc = cpfCnpj.replace(/\D/g, '');
  if (!doc) return [];

  const { apiKey, baseUrl } = await getAsaasConfig();
  if (!apiKey) return [];

  const { ok, body } = await asaasGet(baseUrl, apiKey, `/customers?cpfCnpj=${doc}&limit=${PAGE_SIZE}`);
  if (!ok || !Array.isArray(body.data)) return [];

  return (body.data as Array<Record<string, unknown>>)
    .map((c) => toStringOrNull(c.id))
    .filter((id): id is string => !!id);
}

/** Lista todas as cobranças de um cliente do Asaas (paginado). */
async function listChargesForCustomer(
  baseUrl: string,
  apiKey: string,
  customerId: string
): Promise<{ charges: AsaasCharge[]; truncated: boolean }> {
  const charges: AsaasCharge[] = [];
  let offset = 0;

  for (let page = 0; page < MAX_PAGES; page++) {
    const { ok, body } = await asaasGet(
      baseUrl,
      apiKey,
      `/payments?customer=${encodeURIComponent(customerId)}&limit=${PAGE_SIZE}&offset=${offset}`
    );
    if (!ok || !Array.isArray(body.data)) break;

    for (const item of body.data as Array<Record<string, unknown>>) {
      charges.push(normalizeCharge(item));
    }

    if (body.hasMore !== true) return { charges, truncated: false };
    offset += PAGE_SIZE;
  }

  return { charges, truncated: true };
}

/**
 * Busca em tempo real todas as cobranças do cliente no Asaas, identificando-o
 * pelo `customerId` (cus_xxx) e/ou pelo CPF/CNPJ.
 */
export async function listAsaasChargesForClient(params: {
  customerIds?: Array<string | null | undefined>;
  cpfCnpj?: string | null;
}): Promise<AsaasChargesLookup> {
  const { apiKey, baseUrl } = await getAsaasConfig();

  if (!apiKey) {
    return {
      ok: false,
      error: 'Chave da API do Asaas não configurada no sistema.',
      customerIds: [],
      charges: [],
      truncated: false,
    };
  }

  const ids = new Set<string>();
  for (const id of params.customerIds ?? []) {
    if (typeof id === 'string' && id.trim()) ids.add(id.trim());
  }

  // Sem customerId conhecido (ou para pegar cadastros duplicados), resolve pelo documento.
  if (params.cpfCnpj) {
    try {
      for (const id of await findAsaasCustomerIdsByDocument(params.cpfCnpj)) {
        ids.add(id);
      }
    } catch (err) {
      if (err instanceof AsaasUnavailableError) throw err;
      logger.warn({ err }, 'asaas.charges.customer_lookup_failed');
    }
  }

  if (ids.size === 0) {
    return {
      ok: true,
      customerIds: [],
      charges: [],
      truncated: false,
      error: 'Cliente não localizado no Asaas pelo CPF/CNPJ nem pelo ID de cliente.',
    };
  }

  const byId = new Map<string, AsaasCharge>();
  let truncated = false;

  for (const customerId of ids) {
    try {
      const result = await listChargesForCustomer(baseUrl, apiKey, customerId);
      truncated = truncated || result.truncated;
      for (const charge of result.charges) {
        if (charge.id) byId.set(charge.id, charge);
      }
    } catch (err) {
      if (err instanceof AsaasUnavailableError) throw err;
      logger.error({ err, customerId }, 'asaas.charges.list_failed');
    }
  }

  const charges = [...byId.values()].sort((a, b) => {
    const da = a.dueDate ?? '';
    const db = b.dueDate ?? '';
    if (da !== db) return da < db ? -1 : 1;
    return (a.installmentNumber ?? 0) - (b.installmentNumber ?? 0);
  });

  return { ok: true, customerIds: [...ids], charges, truncated };
}

/**
 * Cancela e exclui uma cobrança no Asaas (apenas cobranças não pagas).
 * Retorna ok: true se excluída com sucesso ou se já não existia (404).
 */
export async function deleteAsaasPayment(
  paymentId: string
): Promise<{ ok: boolean; deleted: boolean; error?: string }> {
  if (!paymentId || !paymentId.trim()) {
    return { ok: false, deleted: false, error: 'ID da cobrança Asaas inválido' };
  }

  const { apiKey, baseUrl } = await getAsaasConfig();
  if (!apiKey) {
    return { ok: false, deleted: false, error: 'Chave de API do Asaas não configurada' };
  }

  const cleanId = paymentId.trim();

  try {
    const res = await fetch(`${baseUrl}/payments/${encodeURIComponent(cleanId)}`, {
      method: 'DELETE',
      headers: {
        access_token: apiKey,
        'Content-Type': 'application/json',
      },
      cache: 'no-store',
    });

    if (res.status === 404) {
      // Já não existe ou já foi excluída
      return { ok: true, deleted: true };
    }

    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;

    if (res.ok && (body.deleted === true || body.id)) {
      logger.info({ paymentId: cleanId }, 'asaas.payment.deleted_remotely');
      return { ok: true, deleted: true };
    }

    const firstError = Array.isArray(body.errors) && body.errors.length > 0
      ? (body.errors[0] as Record<string, unknown>).description
      : body.message;

    const errorMsg = String(firstError || `Erro ${res.status} ao remover cobrança no Asaas`);
    logger.warn({ paymentId: cleanId, status: res.status, errorMsg }, 'asaas.payment.delete_refused');
    return { ok: false, deleted: false, error: errorMsg };
  } catch (err) {
    logger.error({ err, paymentId: cleanId }, 'asaas.payment.delete_network_failed');
    return {
      ok: false,
      deleted: false,
      error: err instanceof Error ? err.message : 'Falha de comunicação com o Asaas',
    };
  }
}

/**
 * Cancela e exclui um parcelamento completo (carnê) no Asaas.
 * Remove todas as parcelas pendentes vinculadas.
 */
export async function deleteAsaasInstallment(
  installmentId: string
): Promise<{ ok: boolean; deleted: boolean; error?: string }> {
  if (!installmentId || !installmentId.trim()) {
    return { ok: false, deleted: false, error: 'ID do parcelamento Asaas inválido' };
  }

  const { apiKey, baseUrl } = await getAsaasConfig();
  if (!apiKey) {
    return { ok: false, deleted: false, error: 'Chave de API do Asaas não configurada' };
  }

  const cleanId = installmentId.trim();

  try {
    const res = await fetch(`${baseUrl}/installments/${encodeURIComponent(cleanId)}`, {
      method: 'DELETE',
      headers: {
        access_token: apiKey,
        'Content-Type': 'application/json',
      },
      cache: 'no-store',
    });

    if (res.status === 404) {
      return { ok: true, deleted: true };
    }

    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;

    if (res.ok && (body.deleted === true || body.id)) {
      logger.info({ installmentId: cleanId }, 'asaas.installment.deleted_remotely');
      return { ok: true, deleted: true };
    }

    const firstError = Array.isArray(body.errors) && body.errors.length > 0
      ? (body.errors[0] as Record<string, unknown>).description
      : body.message;

    const errorMsg = String(firstError || `Erro ${res.status} ao remover parcelamento no Asaas`);
    logger.warn({ installmentId: cleanId, status: res.status, errorMsg }, 'asaas.installment.delete_refused');
    return { ok: false, deleted: false, error: errorMsg };
  } catch (err) {
    logger.error({ err, installmentId: cleanId }, 'asaas.installment.delete_network_failed');
    return {
      ok: false,
      deleted: false,
      error: err instanceof Error ? err.message : 'Falha de comunicação com o Asaas',
    };
  }
}

export interface UpdateAsaasPaymentParams {
  dueDate?: string;
  value?: number;
  description?: string;
  /** Split recalculado junto com o novo valor (enviado no mesmo POST /payments/{id}). */
  split?: Array<{ walletId: string; fixedValue: number }>;
}

/**
 * Atualiza campos de uma cobrança existente diretamente na API do Asaas.
 * Suportado para cobranças em status PENDING ou OVERDUE.
 */
export async function updateAsaasPayment(
  paymentId: string,
  params: UpdateAsaasPaymentParams
): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }> {
  if (!paymentId || !paymentId.trim()) {
    return { ok: false, error: 'ID da cobrança Asaas inválido' };
  }

  const { apiKey, baseUrl } = await getAsaasConfig();
  if (!apiKey) {
    return { ok: false, error: 'Chave de API do Asaas não configurada' };
  }

  const cleanId = paymentId.trim();
  const payload: Record<string, unknown> = {};

  if (params.dueDate) payload.dueDate = params.dueDate;
  if (params.value !== undefined && params.value > 0) payload.value = params.value;
  if (params.description !== undefined) payload.description = params.description;
  if (params.split && params.split.length > 0) payload.split = params.split;

  if (Object.keys(payload).length === 0) {
    return { ok: false, error: 'Nenhum dado informado para atualização' };
  }

  try {
    const res = await fetch(`${baseUrl}/payments/${encodeURIComponent(cleanId)}`, {
      method: 'POST',
      headers: {
        access_token: apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      cache: 'no-store',
    });

    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;

    if (res.ok && body.id) {
      logger.info({ paymentId: cleanId, updates: payload }, 'asaas.payment.updated_remotely');
      return { ok: true, data: body };
    }

    const firstError = Array.isArray(body.errors) && body.errors.length > 0
      ? (body.errors[0] as Record<string, unknown>).description
      : body.message;

    const errorMsg = String(firstError || `Erro ${res.status} retornado pelo Asaas ao atualizar cobrança`);
    logger.warn({ paymentId: cleanId, status: res.status, errorMsg, payload }, 'asaas.payment.update_refused');
    return { ok: false, error: errorMsg };
  } catch (err) {
    logger.error({ err, paymentId: cleanId }, 'asaas.payment.update_network_failed');
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Falha de comunicação com o Asaas ao atualizar cobrança',
    };
  }
}

/**
 * Lista cobranças pelo campo `externalReference` (filtro documentado de GET /v3/payments).
 * Inclui cobranças removidas quando o Asaas as retornar (campo `deleted`), para que a conciliação
 * enxergue o histórico completo. Lança AsaasUnavailableError se o Asaas não responder de forma confiável.
 */
export async function listAsaasPaymentsByExternalReference(
  externalReference: string
): Promise<{ ok: boolean; charges: AsaasCharge[]; truncated: boolean; error?: string }> {
  if (!externalReference || !externalReference.trim()) {
    return { ok: false, charges: [], truncated: false, error: 'externalReference inválida' };
  }
  const { apiKey, baseUrl } = await getAsaasConfig();
  if (!apiKey) {
    return { ok: false, charges: [], truncated: false, error: 'Chave de API do Asaas não configurada' };
  }

  const charges: AsaasCharge[] = [];
  let offset = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const { ok, status, body } = await asaasGet(
      baseUrl,
      apiKey,
      `/payments?externalReference=${encodeURIComponent(externalReference.trim())}&limit=${PAGE_SIZE}&offset=${offset}`
    );
    if (!ok || !Array.isArray(body?.data)) {
      return { ok: false, charges, truncated: false, error: `Falha ao listar cobranças por referência (HTTP ${status})` };
    }
    for (const item of body.data as Array<Record<string, unknown>>) charges.push(normalizeCharge(item));
    if (body.hasMore !== true) return { ok: true, charges, truncated: false };
    offset += PAGE_SIZE;
  }
  return { ok: true, charges, truncated: true };
}
