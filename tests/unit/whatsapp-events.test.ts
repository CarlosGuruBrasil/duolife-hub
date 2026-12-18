import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sqlMock = vi.fn();
vi.mock('@/lib/pg', () => ({ sql: (...args: unknown[]) => sqlMock(...args) }));
const warn = vi.fn();
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: (...a: unknown[]) => warn(...a), error: vi.fn() } }));

import { notifyWhatsappEvent } from '@/lib/whatsapp-events';
import { notifyWorkSystemEvent } from '@/lib/worksystem-sync';

const fetchMock = vi.fn();
const URL_ = 'https://wa.test/events';
const TOKEN = 'tok-secreto';

const wa = (extra: Record<string, any> = {}) => ({
  id: 'cot-1',
  external_ref: 'whatsapp:t1',
  status: 'enviada',
  client_name: 'Fulano',
  client_cpf_cnpj: '111',
  client_email: 'a@b.c',
  client_phone: '999',
  client_data: { signUrl: 'https://sign/x', linkBoleto: 'https://bol/y', contratoToken: 'dt-1' },
  ...extra,
});

describe('notifyWhatsappEvent', () => {
  beforeEach(() => {
    process.env.WHATSAPP_EVENTS_URL = URL_;
    process.env.WHATSAPP_EVENTS_TOKEN = TOKEN;
    delete process.env.WORKSYSTEM_API_URL;
    sqlMock.mockReset();
    warn.mockReset();
    fetchMock.mockReset().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('não chama fetch para cotação que não é do WhatsApp', async () => {
    await notifyWhatsappEvent({ event: 'quote_created', cotacao: wa({ external_ref: 'wix:1' }) });
    await notifyWhatsappEvent({ event: 'quote_created', cotacao: wa({ external_ref: null }) });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('envia com Bearer e corpo exato', async () => {
    await notifyWhatsappEvent({ event: 'contract_generated', cotacao: wa() });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(URL_);
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(init.body)).toEqual({
      event: 'contract_generated',
      cotacaoId: 'cot-1',
      ticketId: 't1',
      status: 'enviada',
      signUrl: 'https://sign/x',
      linkBoleto: 'https://bol/y',
      docToken: 'dt-1',
    });
  });

  it('aceita client_data como string JSON e usa null quando ausente; sem PII no corpo', async () => {
    await notifyWhatsappEvent({ event: 'quote_created', cotacao: wa({ client_data: '{}' }) });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.signUrl).toBeNull();
    expect(body.linkBoleto).toBeNull();
    expect(body.docToken).toBeNull();
    expect(Object.keys(body).sort()).toEqual(
      ['cotacaoId', 'docToken', 'event', 'linkBoleto', 'signUrl', 'status', 'ticketId']
    );
  });

  it('completa linha parcial pelo id quando external_ref não veio', async () => {
    sqlMock.mockResolvedValue([wa()]);
    await notifyWhatsappEvent({ event: 'contract_signed', cotacao: { id: 'cot-1', status: 'assinado' } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ ticketId: 't1', status: 'assinado' });
  });

  it('fetch rejeitando não lança e não loga token/url', async () => {
    fetchMock.mockRejectedValue(new Error('boom'));
    await expect(notifyWhatsappEvent({ event: 'quote_created', cotacao: wa() })).resolves.toBeUndefined();
    expect(JSON.stringify(warn.mock.calls)).not.toContain(TOKEN);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(URL_);
  });

  it('timeout/abort resolve sem lançar', async () => {
    const err = Object.assign(new Error('aborted'), { name: 'TimeoutError' });
    fetchMock.mockRejectedValue(err);
    await expect(notifyWhatsappEvent({ event: 'quote_created', cotacao: wa() })).resolves.toBeUndefined();
    expect(fetchMock.mock.calls[0][1].signal).toBeDefined();
  });

  it('resposta não-ok não lança', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500 });
    await expect(notifyWhatsappEvent({ event: 'quote_created', cotacao: wa() })).resolves.toBeUndefined();
  });

  it.each(['WHATSAPP_EVENTS_URL', 'WHATSAPP_EVENTS_TOKEN'])('sem %s nada é chamado', async (name) => {
    delete process.env[name];
    await notifyWhatsappEvent({ event: 'quote_created', cotacao: wa() });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('URL que não é http(s) não envia', async () => {
    process.env.WHATSAPP_EVENTS_URL = 'ftp://x';
    await notifyWhatsappEvent({ event: 'quote_created', cotacao: wa() });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('notifyWorkSystemEvent dispara o evento WhatsApp mesmo sem WorkSystem configurado (Ruling 2)', async () => {
    await notifyWorkSystemEvent({ event: 'contract_signed', cotacao: wa() });
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(URL_);
  });
});
