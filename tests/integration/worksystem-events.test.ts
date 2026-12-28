import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createScratchDb, TEST_DB_URL } from './_db';

// Migração 045 + reenvio ao WorkSystem contra Postgres de verdade. Roda só com TEST_DATABASE_URL.
const ref = vi.hoisted(() => ({ sql: null as any }));
vi.mock('@/lib/pg', () => ({
  sql: new Proxy(() => {}, {
    apply: (_t, _this, args) => ref.sql(...args),
    get: (_t, prop) => ref.sql[prop],
  }),
}));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { drainWorkSystemEvents, notifyWorkSystemEvent } from '@/lib/worksystem-sync';

const d = TEST_DB_URL ? describe : describe.skip;

d('worksystem_events (migração 045)', () => {
  let db: Awaited<ReturnType<typeof createScratchDb>>;
  const fetchMock = vi.fn();

  beforeAll(async () => {
    db = await createScratchDb(['045-worksystem-events.sql']);
    ref.sql = db.sql;
    await db.sql.unsafe(`CREATE TABLE cotacoes (
      id TEXT PRIMARY KEY, partner_id TEXT, corretora_id TEXT, client_name TEXT, client_cpf_cnpj TEXT,
      client_email TEXT, client_phone TEXT, client_data JSONB, premio_calculado NUMERIC, status TEXT)`);
    await db.sql`INSERT INTO cotacoes (id, partner_id, corretora_id, client_name, client_cpf_cnpj, client_data, premio_calculado, status)
                 VALUES ('cot-1', 'p', 'corretora_net4life_001', 'Fulano', '11144477735', '{"cidade":"Curitiba"}'::jsonb, 100, 'assinado')`;
  });
  afterAll(async () => { await db?.drop(); });
  beforeEach(async () => {
    process.env.WORKSYSTEM_API_URL = 'https://worksystem.test';
    process.env.WORKSYSTEM_API_TOKEN = 'token-de-teste';
    await db.sql`DELETE FROM worksystem_events`;
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const linhas = () => db.sql<any[]>`SELECT * FROM worksystem_events ORDER BY created_at`;
  const vencer = () => db.sql`UPDATE worksystem_events SET next_attempt_at = NOW() - interval '1 minute' WHERE status = 'pendente'`;

  it('falha grava pendente com o payload; reenvio bem-sucedido marca enviado e apaga os dados pessoais', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503, text: async () => 'fora do ar' });
    await notifyWorkSystemEvent({ event: 'payment_confirmed', cotacao: { id: 'cot-1', partner_id: 'p' } });

    let [ev] = await linhas();
    expect(ev).toMatchObject({ cotacao_id: 'cot-1', event: 'payment_confirmed', status: 'pendente', attempts: 1, last_status: 503 });
    expect(ev.payload.clientName).toBe('Fulano');
    expect(new Date(ev.next_attempt_at).getTime()).toBeGreaterThan(Date.now());

    // Ainda não venceu: nada é reenviado.
    expect((await drainWorkSystemEvents(10)).processados).toBe(0);

    await vencer();
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    expect(await drainWorkSystemEvents(10)).toEqual({ processados: 1, enviados: 1, pendentes: 0, esgotados: 0 });

    [ev] = await linhas();
    expect(ev).toMatchObject({ status: 'enviado', attempts: 2, payload: null });
    expect(ev.sent_at).not.toBeNull();
    expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body)).toMatchObject({ cotacaoId: 'cot-1', clientName: 'Fulano' });
  });

  it('o lote reivindicado fica reservado: um segundo reenvio logo em seguida não pega os mesmos eventos', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503, text: async () => 'x' });
    for (let i = 0; i < 3; i++) await notifyWorkSystemEvent({ event: 'contract_signed', cotacao: { id: 'cot-1', partner_id: 'p' } });
    await vencer();

    fetchMock.mockReset().mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 30));
      return { ok: true, status: 200 };
    });
    const [a, b] = await Promise.all([drainWorkSystemEvents(10), drainWorkSystemEvents(10)]);
    expect(a.processados + b.processados).toBe(3);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect((await linhas()).every((l) => l.status === 'enviado')).toBe(true);
  });

  it('esgota depois de 8 falhas e não tenta mais', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500, text: async () => 'erro' });
    await notifyWorkSystemEvent({ event: 'quote_approved', cotacao: { id: 'cot-1', partner_id: 'p' } });
    for (let i = 0; i < 7; i++) {
      await vencer();
      await drainWorkSystemEvents(10);
    }
    const [ev] = await linhas();
    expect(ev).toMatchObject({ status: 'esgotado', attempts: 8, last_status: 500 });
    expect(ev.payload).not.toBeNull(); // fica guardado para análise
    fetchMock.mockClear();
    await vencer();
    expect((await drainWorkSystemEvents(10)).processados).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a migração é idempotente', async () => {
    const texto = (await import('node:fs')).readFileSync('db/migrations/045-worksystem-events.sql', 'utf8');
    await expect(db.sql.unsafe(texto)).resolves.toBeDefined();
  });
});
