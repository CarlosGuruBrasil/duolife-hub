import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/pg', () => ({ sql: vi.fn(async () => []) }));
vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@/lib/pricing', () => ({ calcularPrecoServidor: vi.fn(async () => null) }));
vi.mock('@/lib/system-settings', () => ({
  getZapSignConfig: vi.fn(async () => ({
    baseUrl: 'https://zapsign.invalid',
    apiToken: 'token-fake',
    isSandbox: true,
    templateOficial: 'tpl-oficial',
    template100k: 'tpl-100k',
    templateRenovacao: 'tpl-renovacao',
  })),
}));
vi.mock('@/lib/zapsign-client', () => ({
  detailDocument: vi.fn(),
  extractZapSignSignedFile: vi.fn(),
  normalizeZapSignStatus: vi.fn(),
  ZapSignApiError: class ZapSignApiError extends Error {},
}));
vi.mock('@/lib/asaas-client', () => ({
  AsaasApiError: class AsaasApiError extends Error {},
  createCustomer: vi.fn(),
  createPayment: vi.fn(),
  listInstallmentPayments: vi.fn(),
}));
vi.mock('@/lib/worksystem-sync', () => ({
  NET4LIFE_CORRETORA_ID: 'corretora-fake',
  NET4LIFE_PARTNER_IDS: [],
  notifyWorkSystemEvent: vi.fn(),
}));

import { generateRcContract } from '@/lib/rc-service';

const fetchMock = vi.fn();

function baseQuote(cadastral_conflict: unknown) {
  return {
    id: 'cot-fake-1',
    status: 'rascunho',
    client_name: 'Cliente Teste',
    client_email: 'cliente@example.invalid',
    client_data: {},
    premio_calculado: 100,
    cadastral_conflict,
  };
}

describe('generateRcContract bloqueado por conflito cadastral aberto', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    // Resposta de falha da ZapSign: basta saber que o fluxo normal chegou até ela.
    fetchMock.mockResolvedValue({ ok: false, text: async () => 'erro-teste' });
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('conflito aberto (objeto) devolve CONFLITO_CADASTRAL_ABERTO 409 sem chamar a ZapSign', async () => {
    const result = await generateRcContract(baseQuote({ hasConflict: true, resolved: false }));
    expect(result).toMatchObject({ ok: false, error: 'CONFLITO_CADASTRAL_ABERTO', status: 409 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('conflito aberto (string JSON) tambem bloqueia', async () => {
    const result = await generateRcContract(baseQuote(JSON.stringify({ hasConflict: true })));
    expect(result).toMatchObject({ ok: false, error: 'CONFLITO_CADASTRAL_ABERTO', status: 409 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('conflito resolvido segue o fluxo normal (ZapSign chamada)', async () => {
    const result = await generateRcContract(baseQuote({ hasConflict: true, resolved: true }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((result as any).error).not.toBe('CONFLITO_CADASTRAL_ABERTO');
  });

  it('sem conflito (null) segue o fluxo normal', async () => {
    const result = await generateRcContract(baseQuote(null));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((result as any).error).not.toBe('CONFLITO_CADASTRAL_ABERTO');
  });

  it('JSON malformado nao bloqueia', async () => {
    const result = await generateRcContract(baseQuote('{nao-e-json'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((result as any).error).not.toBe('CONFLITO_CADASTRAL_ABERTO');
  });
});
