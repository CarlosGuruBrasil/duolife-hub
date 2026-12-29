import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { createScratchDb, TEST_DB_URL } from './_db';

const h = vi.hoisted(() => ({ sql: null as any, mail: vi.fn(async (_evento: string, _ctx: unknown) => ({})) }));
vi.mock('@/lib/pg', () => ({ sql: (...a: any[]) => h.sql(...a) }));
vi.mock('@/lib/triggers/dispatcher', () => ({ dispatchDomainEvent: h.mail }));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { drainWhatsappEvents, notifyWhatsappEvent } from '@/lib/whatsapp-events';

const d = TEST_DB_URL ? describe : describe.skip;

d('eventos para o WhatsApp: registro, reenvio e alerta', () => {
  let db: Awaited<ReturnType<typeof createScratchDb>>;
  const fetchMock = vi.fn();
  const cotacao = { id: 'c1', status: 'aprovada', external_ref: 'whatsapp:t1:l1', client_data: { linkBoleto: 'https://boleto.test/1' } };
  const linhas = () => db.sql`SELECT event, status, attempts, last_status FROM whatsapp_events`;
  const vencer = () => db.sql`UPDATE whatsapp_events SET next_attempt_at = NOW() - interval '1 minute'`;

  beforeAll(async () => {
    db = await createScratchDb(['048-whatsapp-events.sql']);
    await db.sql`CREATE TABLE cotacoes (id TEXT PRIMARY KEY, status TEXT, external_ref TEXT, client_data JSONB)`;
    await db.sql`INSERT INTO cotacoes VALUES ('c1', 'aprovada', 'whatsapp:t1:l1', '{"linkBoleto":"https://boleto.test/1"}'::jsonb)`;
    h.sql = db.sql;
  });
  afterAll(async () => db?.drop());
  beforeEach(async () => {
    process.env.WHATSAPP_EVENTS_URL = 'https://wa.test/events';
    process.env.WHATSAPP_EVENTS_TOKEN = 'tok';
    await db.sql`DELETE FROM whatsapp_events`;
    h.mail.mockClear();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('envio com sucesso fica marcado como enviado', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    await notifyWhatsappEvent({ event: 'payment_generated', cotacao });
    expect(await linhas()).toMatchObject([{ status: 'enviado', attempts: 1 }]);
  });

  it('boleto que falha fica pendente e sai no reenvio', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 }).mockResolvedValue({ ok: true, status: 200 });
    await notifyWhatsappEvent({ event: 'payment_generated', cotacao });
    expect(await linhas()).toMatchObject([{ status: 'pendente', attempts: 1, last_status: 500 }]);
    await vencer();
    expect(await drainWhatsappEvents()).toMatchObject({ enviados: 1 });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({ linkBoleto: 'https://boleto.test/1', ticketId: 't1:l1' });
    expect(h.mail).not.toHaveBeenCalled();
  });

  it('esgotadas as tentativas, avisa a equipe uma vez', async () => {
    fetchMock.mockRejectedValue(new Error('fora do ar'));
    await notifyWhatsappEvent({ event: 'payment_generated', cotacao });
    for (let i = 0; i < 10; i += 1) {
      await vencer();
      await drainWhatsappEvents();
    }
    expect(await linhas()).toMatchObject([{ status: 'esgotado', attempts: 8 }]);
    expect(h.mail).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.mail.mock.calls[0])).not.toContain('boleto.test');
  });

  it('recusa definitiva avisa na hora', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404 });
    await notifyWhatsappEvent({ event: 'payment_generated', cotacao });
    expect(await linhas()).toMatchObject([{ status: 'esgotado', attempts: 1 }]);
    expect(h.mail).toHaveBeenCalledTimes(1);
  });
});
