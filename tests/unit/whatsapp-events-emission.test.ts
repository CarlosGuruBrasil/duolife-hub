import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const rows: { fresh: Record<string, any> | null } = { fresh: null };
vi.mock('@/lib/pg', () => ({
  sql: vi.fn(async (strings: TemplateStringsArray) =>
    strings.join('?').includes('SELECT * FROM cotacoes') ? (rows.fresh ? [rows.fresh] : []) : []
  ),
}));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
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
const workSystemSpy = vi.fn();
vi.mock('@/lib/worksystem-sync', () => ({
  NET4LIFE_CORRETORA_ID: 'corretora-fake',
  NET4LIFE_PARTNER_IDS: [],
  notifyWorkSystemEvent: (...a: unknown[]) => workSystemSpy(...a),
}));

import { generateRcContract } from '@/lib/rc-service';
import { emitWhatsappEventById } from '@/lib/whatsapp-events';

const WA_URL = 'https://wa.test/events';
const fetchMock = vi.fn();
const waCalls = () => fetchMock.mock.calls.filter((c) => c[0] === WA_URL);

const quote = (external_ref: string | null) => ({
  id: 'cot-1',
  status: 'rascunho',
  external_ref,
  client_name: 'Cliente Teste',
  client_email: 'c@example.invalid',
  client_data: {},
  premio_calculado: 100,
  cadastral_conflict: null,
});

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('emissão de eventos WhatsApp nos pontos de geração', () => {
  beforeEach(() => {
    process.env.WHATSAPP_EVENTS_URL = WA_URL;
    process.env.WHATSAPP_EVENTS_TOKEN = 'tok';
    workSystemSpy.mockReset();
    fetchMock.mockReset().mockImplementation(async (url: string) =>
      url === WA_URL
        ? { ok: true }
        : { ok: true, text: async () => JSON.stringify({ token: 'dt-9', signers: [{ sign_url: 'https://sign/abc' }] }) }
    );
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('(a) gerar contrato de cotação whatsapp: dispara contract_generated com signUrl, sem acionar WorkSystem', async () => {
    rows.fresh = { ...quote('whatsapp:t1'), status: 'contrato_gerado', client_data: { signUrl: 'https://sign/abc', contratoToken: 'dt-9' } };
    await generateRcContract(quote('whatsapp:t1'));
    await flush();
    expect(waCalls()).toHaveLength(1);
    expect(JSON.parse(waCalls()[0][1].body)).toMatchObject({
      event: 'contract_generated',
      ticketId: 't1',
      signUrl: 'https://sign/abc',
      docToken: 'dt-9',
    });
    expect(workSystemSpy).not.toHaveBeenCalled();
  });

  it('(c) cotação sem whatsapp: não dispara nada', async () => {
    rows.fresh = { ...quote('wix:9'), client_data: { signUrl: 'https://sign/abc' } };
    await generateRcContract(quote('wix:9'));
    await flush();
    expect(waCalls()).toHaveLength(0);
  });

  it('(b) boleto gerado: payment_generated com linkBoleto, uma única vez, sem WorkSystem', async () => {
    rows.fresh = { ...quote('whatsapp:t2'), status: 'pagamento_gerado', client_data: { linkBoleto: 'https://bol/1' } };
    await emitWhatsappEventById('payment_generated', 'cot-1');
    expect(waCalls()).toHaveLength(1);
    expect(JSON.parse(waCalls()[0][1].body)).toMatchObject({ event: 'payment_generated', ticketId: 't2', linkBoleto: 'https://bol/1' });
    expect(workSystemSpy).not.toHaveBeenCalled();
  });

  it('(b) ligação: asaas-service emite payment_generated em um único ponto (dispatchFaturaGerada)', () => {
    const src = readFileSync('src/lib/asaas-service.ts', 'utf8');
    expect(src.match(/emitWhatsappEventById\('payment_generated'/g)).toHaveLength(1);
    const fnStart = src.indexOf('const dispatchFaturaGerada');
    expect(src.indexOf("emitWhatsappEventById('payment_generated'")).toBeGreaterThan(fnStart);
    expect(src).not.toMatch(/notifyWorkSystemEvent/);
  });

  it('docToken cai para tokenZapsign e fetch usa redirect: error', async () => {
    rows.fresh = { ...quote('whatsapp:t3'), client_data: { tokenZapsign: 'tz-1' } };
    await emitWhatsappEventById('contract_generated', 'cot-1');
    expect(JSON.parse(waCalls()[0][1].body).docToken).toBe('tz-1');
    expect(waCalls()[0][1].redirect).toBe('error');
  });
});
