import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

type Call = { q: string; values: unknown[] };

const state = vi.hoisted(() => ({
  calls: [] as { q: string; values: unknown[] }[],
  client: null as null | Record<string, unknown>,
  activeSale: false,
  otherQuote: false,
  storedQuote: null as null | Record<string, unknown>,
  insertError: null as null | Record<string, unknown>,
}));

vi.mock('@/lib/pg', () => {
  const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const q = strings.join('?');
    state.calls.push({ q, values });
    if (q.includes('INSERT INTO cotacoes')) {
      if (state.insertError) throw Object.assign(new Error('pg'), state.insertError);
      const row = {
        id: 'q1',
        status: 'rascunho',
        created_at: new Date('2026-12-18T10:00:00Z'),
        premio_calculado: 1200,
        client_data: { valorParcela: 1200, parcela: 1 },
        cadastral_conflict: null,
        renewed_from_cotacao_id: null,
      };
      state.storedQuote = row;
      return [row];
    }
    if (q.includes('FROM partners WHERE id')) return [{ id: 'partner1', corretora_id: 'corr1' }];
    if (q.includes('external_ref')) return state.storedQuote ? [state.storedQuote] : [];
    if (q.includes('INSERT INTO insurance_clients')) {
      return [{ id: 'cli-new', full_name: values[2], email: values[3], phone: values[4] }];
    }
    if (q.includes('FROM insurance_clients')) return state.client ? [state.client] : [];
    if (q.includes('FROM sales')) return state.activeSale ? [{ id: 's1' }] : [];
    if (q.includes('IS DISTINCT FROM')) return state.otherQuote ? [{ id: 'c9' }] : [];
    return [];
  });
  return { sql };
});
vi.mock('@/lib/schema', () => ({
  ensureSchema: vi.fn(async () => undefined),
  seedInitialData: vi.fn(async () => undefined),
}));
vi.mock('@/lib/rc-partners', () => ({
  findNet4LifePartnerByCode: vi.fn(async (code: string) => (code === 'henry' ? { id: 'partner-henry' } : null)),
}));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock('@/lib/pricing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/pricing')>()),
  calcularPrecoServidor: vi.fn(async () => ({
    valorTotal: 1200,
    valorParcela: 1200,
    qtdParcelas: 1,
    descontoPercentual: 0,
  })),
}));

import { POST } from '../../app/api/internal/rc/quotes/route';
import { handleClientRegistrationIntegrity } from '@/lib/insurance-ops';

const CPF = '12345678901';
const EMAIL_OLD = 'maria.souza@example.com';

function req(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/internal/rc/quotes', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer tok-test' },
    body: JSON.stringify(body),
  });
}

const base = {
  clientName: 'Maria Souza Oliveira',
  clientCpfCnpj: CPF,
  clientEmail: 'maria.nova@example.com',
  clientPhone: '(48) 99999-0000',
  tipoDePlano: '100k',
};
const wa = { ...base, source: 'whatsapp', whatsappPhone: '+55 48 99999-0000', idempotencyKey: 'lead1:v1', leadId: 'lead1' };

const writesToClients = () =>
  state.calls.filter((c) => /INSERT INTO insurance_clients|UPDATE insurance_clients/.test(c.q));

beforeEach(() => {
  process.env.WORKSYSTEM_API_TOKEN = 'tok-test';
  process.env.WORKSYSTEM_PARTNER_ID = 'partner1';
  process.env.WORKSYSTEM_CORRETORA_ID = 'corr1';
  state.calls = [];
  state.client = null;
  state.activeSale = false;
  state.otherQuote = false;
  state.storedQuote = null;
  state.insertError = null;
});

describe('POST /api/internal/rc/quotes com source whatsapp', () => {
  it('400 sem idempotencyKey', async () => {
    const { idempotencyKey: _k, ...semChave } = wa;
    const res = await POST(req(semChave));
    expect(res.status).toBe(400);
  });

  it('400 sem whatsappPhone', async () => {
    const { whatsappPhone: _p, ...semFone } = wa;
    const res = await POST(req(semFone));
    expect(res.status).toBe(400);
  });

  it('mesma chave devolve a mesma cotação, a segunda com 200', async () => {
    const first = await POST(req(wa));
    expect(first.status).toBe(201);
    const j1 = await first.json();
    expect(j1.cotacao.dataVersion).toBe(0);
    expect(j1.conflict).toBeNull();

    const second = await POST(req(wa));
    expect(second.status).toBe(200);
    const j2 = await second.json();
    expect(j2.cotacao.id).toBe(j1.cotacao.id);
    expect(state.calls.filter((c) => c.q.includes('INSERT INTO cotacoes'))).toHaveLength(1);
  });

  it('a busca de idempotência é limitada à corretora e ao produto RC', async () => {
    await POST(req(wa));
    const lookup = state.calls.find((c) => c.q.includes('external_ref') && !c.q.includes('INSERT'));
    expect(lookup?.q).toContain('corretora_id');
    expect(lookup?.q).toContain('product_id');
    expect(lookup?.values).toContain('whatsapp:lead1:v1');
    expect(lookup?.values).toContain('corr1');
  });

  it('CPF existente com telefone diferente cria a cotação em conflito e não grava no cadastro', async () => {
    state.client = {
      id: 'cli1',
      full_name: 'Maria Souza Oliveira',
      email: EMAIL_OLD,
      phone: '(11) 98888-7777',
      birth_date: '1990-05-17',
    };
    const res = await POST(req(wa));
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.conflict.reason).toBe('PHONE_MISMATCH');
    expect(json.conflict.fields).toEqual(expect.arrayContaining(['email', 'celular']));
    expect(writesToClients()).toHaveLength(0);

    const insert = state.calls.find((c) => c.q.includes('INSERT INTO cotacoes'))!;
    expect(insert.values).toContain('cli1');
    expect(insert.values).toContain(EMAIL_OLD);
    expect(insert.values).toContain('(11) 98888-7777');
    expect(insert.values).not.toContain('maria.nova@example.com');
    expect(insert.values).toContain('whatsapp:lead1:v1');
    expect(insert.values).toContain('lead1');
    // resposta sem dados completos do cadastro
    const text = JSON.stringify(json);
    expect(text).not.toContain(EMAIL_OLD);
    expect(text).not.toContain(CPF);
  });

  it('apólice ativa gera conflito mesmo com telefone igual', async () => {
    state.client = { id: 'cli1', full_name: 'Maria', email: EMAIL_OLD, phone: '(48) 99999-0000', birth_date: null };
    state.activeSale = true;
    const json = await (await POST(req(wa))).json();
    expect(json.conflict.reason).toBe('ACTIVE_POLICY');
    expect(writesToClients()).toHaveLength(0);
  });

  it('CPF existente com telefone igual e e-mail novo atualiza o cadastro', async () => {
    state.client = {
      id: 'cli1',
      full_name: 'Maria Souza Oliveira',
      email: EMAIL_OLD,
      phone: '(48) 99999-0000',
      birth_date: '1990-05-17',
    };
    const res = await POST(req(wa));
    expect(res.status).toBe(201);
    expect((await res.json()).conflict).toBeNull();
    expect(writesToClients()).toHaveLength(1);
    expect(writesToClients()[0].values).toContain('maria.nova@example.com');
  });

  it('cliente novo é inserido e não há conflito', async () => {
    const json = await (await POST(req(wa))).json();
    expect(json.conflict).toBeNull();
    expect(writesToClients()).toHaveLength(1);
  });
});

describe('POST /api/internal/rc/quotes whatsapp: corrida, lead e versão', () => {
  const stored = {
    id: 'q-existente',
    status: 'rascunho',
    created_at: new Date('2026-12-18T09:00:00Z'),
    premio_calculado: 900,
    client_data: { valorParcela: 900, parcela: 1 },
    metadata: { whatsappDataVersion: 3 },
    cadastral_conflict: null,
    renewed_from_cotacao_id: null,
  };

  it('violação de unicidade (23505) relê e devolve a cotação existente com 200', async () => {
    state.insertError = { code: '23505' };
    // a primeira leitura (antes do INSERT) não acha; a releitura após o erro acha
    let lookups = 0;
    const { sql } = await import('@/lib/pg');
    const impl = (sql as unknown as { getMockImplementation: () => (...a: unknown[]) => Promise<unknown> }).getMockImplementation();
    (sql as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (strings: TemplateStringsArray, ...v: unknown[]) => {
      const q = strings.join('?');
      if (q.includes('external_ref') && !q.includes('INSERT')) {
        lookups += 1;
        return lookups === 1 ? [] : [stored];
      }
      return impl(strings, ...v);
    });
    const res = await POST(req(wa));
    (sql as unknown as ReturnType<typeof vi.fn>).mockImplementation(impl);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.cotacao.id).toBe('q-existente');
    expect(lookups).toBe(2);
  });

  it('leadId inexistente (FK) responde 422', async () => {
    state.insertError = { code: '23503', constraint_name: 'cotacoes_lead_id_fkey' };
    const res = await POST(req(wa));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/leadId/);
  });

  it('outro erro de banco continua 500', async () => {
    state.insertError = { code: '23502' };
    const res = await POST(req(wa));
    expect(res.status).toBe(500);
  });

  it('replay devolve dataVersion de metadata.whatsappDataVersion', async () => {
    state.storedQuote = stored;
    const res = await POST(req(wa));
    expect(res.status).toBe(200);
    expect((await res.json()).cotacao.dataVersion).toBe(3);
  });

  it('replay sem metadata.whatsappDataVersion devolve 0', async () => {
    state.storedQuote = { ...stored, metadata: {} };
    const json = await (await POST(req(wa))).json();
    expect(json.cotacao.dataVersion).toBe(0);
  });
});

describe('POST /api/internal/rc/quotes caminho antigo (source ausente)', () => {
  it('continua chamando upsertInsuranceClient sem checar identidade', async () => {
    state.client = { id: 'cli1', full_name: 'X', email: EMAIL_OLD, phone: '(11) 98888-7777', birth_date: null };
    const res = await POST(req(base));
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.conflict).toBeUndefined();
    expect(state.calls.some((c) => c.q.includes('ON CONFLICT (document_number)'))).toBe(true);
    expect(state.calls.some((c) => c.q.includes('FROM sales'))).toBe(false);
    expect(state.calls.some((c) => c.q.includes('external_ref') && !c.q.includes('INSERT'))).toBe(false);
  });
});

describe('snapshot de conflito do cenário 4 (regressão)', () => {
  beforeEach(() => vi.useFakeTimers().setSystemTime(new Date('2026-12-18T12:00:00Z')));
  afterEach(() => vi.useRealTimers());

  it('mantém exatamente o formato do snapshot', async () => {
    state.client = {
      id: 'cli1',
      document_number: CPF,
      full_name: 'Maria Souza Oliveira',
      email: EMAIL_OLD,
      phone: '(48) 99999-0000',
      birth_date: '1990-05-17',
      metadata: { client_session_token: 'abc' },
    };
    const res = await handleClientRegistrationIntegrity({
      documentNumber: CPF,
      fullName: 'Maria S Oliveira',
      email: 'outra@example.com',
      phone: '(11) 91111-2222',
      birthDate: '1990-05-17',
      metadata: { origem: 'link' },
      isPublicRegistration: true,
    });
    expect(res.cadastralConflict).toEqual({
      hasConflict: true,
      resolved: false,
      resolvedAt: null,
      resolution: null,
      originalClientId: 'cli1',
      originalData: {
        fullName: 'Maria Souza Oliveira',
        email: 'm***@example.com',
        phone: '(48) *****-0000',
        birthDate: '1990-05-17',
        metadata: {},
      },
      submittedData: {
        fullName: 'Maria S Oliveira',
        email: 'outra@example.com',
        phone: '(11) 91111-2222',
        birthDate: '1990-05-17',
        metadata: { origem: 'link' },
      },
      divergentFields: ['nome', 'email', 'celular'],
      detectedAt: '2026-12-18T12:00:00.000Z',
    });
  });
});

describe('parceiro que indicou a venda (WhatsApp)', () => {
  const partnerOfInsert = () => state.calls.find((c) => c.q.includes('INSERT INTO cotacoes'))!.values;

  it('usa o parceiro do código enviado pelo robô', async () => {
    const res = await POST(req({ ...wa, clientData: { codigoParceiro: 'henry' } }));
    expect(res.status).toBe(201);
    expect(partnerOfInsert()).toContain('partner-henry');
  });

  it('sem código, ou com código desconhecido, fica no parceiro padrão', async () => {
    await POST(req({ ...wa, clientData: { codigoParceiro: 'ninguem' } }));
    expect(partnerOfInsert()).toContain('partner1');
  });
});
