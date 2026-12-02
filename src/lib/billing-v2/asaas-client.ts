import { getAsaasConfig } from '../system-settings';
import { logger } from '../logger';

/**
 * Criação de cobranças no Asaas com classificação explícita do resultado.
 *
 * POST /v3/payments NÃO é idempotente. Por isso o resultado é classificado em:
 *  - 'created'  : Asaas confirmou a criação (2xx com id)
 *  - 'rejected' : Asaas recusou explicitamente (4xx de validação) — nada foi criado
 *  - 'unknown'  : timeout, falha de rede ou 5xx — a cobrança PODE ter sido criada; quem chamou
 *                 deve conciliar (consultar por externalReference) antes de qualquer nova tentativa.
 */
export type AsaasCreateResult =
  | { kind: 'created'; status: number; body: Record<string, any> }
  | { kind: 'rejected'; status: number; body: Record<string, any>; error: string }
  | { kind: 'unknown'; status: number; error: string };

const CREATE_TIMEOUT_MS = 25_000;

function extractError(body: Record<string, any>, status: number): string {
  if (Array.isArray(body?.errors) && body.errors.length > 0) {
    return String(body.errors[0]?.description || body.errors[0]?.code || `HTTP ${status}`);
  }
  return String(body?.message || `HTTP ${status}`);
}

export async function createAsaasPayment(
  payload: Record<string, unknown>,
  deps: { fetchImpl?: typeof fetch } = {}
): Promise<AsaasCreateResult> {
  const { apiKey, baseUrl } = await getAsaasConfig();
  if (!apiKey) return { kind: 'rejected', status: 0, body: {}, error: 'Chave da API do Asaas não configurada' };

  const fetchImpl = deps.fetchImpl || fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CREATE_TIMEOUT_MS);

  try {
    const res = await fetchImpl(`${baseUrl}/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', access_token: apiKey },
      body: JSON.stringify(payload),
      signal: controller.signal,
      cache: 'no-store',
    });
    const text = await res.text();
    let body: Record<string, any> = {};
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = { raw: text };
    }

    if (res.ok && body?.id) return { kind: 'created', status: res.status, body };
    if (res.status >= 500 || res.status === 408 || res.status === 429 || (res.ok && !body?.id)) {
      return { kind: 'unknown', status: res.status, error: extractError(body, res.status) };
    }
    return { kind: 'rejected', status: res.status, body, error: extractError(body, res.status) };
  } catch (err) {
    logger.warn({ err }, 'billing_v2.asaas.create_unknown_outcome');
    return { kind: 'unknown', status: 0, error: err instanceof Error ? err.message : 'Falha de comunicação com o Asaas' };
  } finally {
    clearTimeout(timer);
  }
}
