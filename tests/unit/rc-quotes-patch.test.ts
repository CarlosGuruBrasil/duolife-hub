import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({
  calls: [] as { q: string; values: unknown[]; via: 'global' | 'tx' }[],
  updateThrows: false,
  begins: 0,
  committed: 0,
  rolledBack: 0,
  quote: null as null | Record<string, unknown>,
  client: null as null | Record<string, unknown>,
  activeSale: false,
  otherQuote: false,
  updateRows: 1,
}));

vi.mock('@/lib/pg', () => {
  const make = (via: 'global' | 'tx') =>
    vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = strings.join('?');
      state.calls.push({ q, values, via });
      if (q.includes('UPDATE cotacoes')) {
        if (state.updateThrows) throw new Error('falha no update');
        return state.updateRows ? [{ id: 'q1' }] : [];
      }
      if (q.includes('INSERT INTO insurance_clients')) {
        return [{ id: 'cli1', full_name: values[2], email: values[3], phone: values[4] }];
      }
      if (q.includes('FROM insurance_clients')) return state.client ? [state.client] : [];
      if (q.includes('FROM sales')) return state.activeSale ? [{ id: 's1' }] : [];
      if (q.includes('IS DISTINCT FROM')) return state.otherQuote ? [{ id: 'c9' }] : [];
      if (q.includes('FROM cotacoes')) return state.quote ? [state.quote] : [];
      return [];
    });
  const sql = Object.assign(make('global'), {
    begin: async (fn: (tx: unknown) => Promise<unknown>) => {
      state.begins += 1;
      try {
        const out = await fn(make('tx'));
        state.committed += 1;
        return out;
      } catch (e) {
        state.rolledBack += 1;
        throw e;
      }
    },
  });
  return { sql };
});
vi.mock('@/lib/schema', () => ({
  ensureSchema: vi.fn(async () => undefined),
  seedInitialData: vi.fn(async () => undefined),
}));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock('@/lib/pricing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/pricing')>()),
  calcularPrecoServidor: vi.fn(async ({ tipoDePlano }: { tipoDePlano: string }) => {
    const total = tipoDePlano === '1mi' ? 3000 : tipoDePlano === '500k' ? 2000 : 1200;
    return { valorTotal: total, valorParcela: total, qtdParcelas: 1, descontoPercentual: 0 };
  }),
}));

import { PATCH } from '../../app/api/internal/rc/quotes/[id]/route';
import { SERVER_CONTROLLED_CLIENT_DATA_KEYS } from '@/lib/rc-client-data';
import { calcularPrecoServidor } from '@/lib/pricing';

const EMAIL_OLD = 'maria.souza@example.com';
const EMAIL_NEW = 'maria.nova@example.com';

function req(body: unknown, auth = true) {
  return new NextRequest('http://localhost/api/internal/rc/quotes/q1', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', ...(auth ? { authorization: 'Bearer tok-test' } : {}) },
    body: JSON.stringify(body),
  });
}
const call = (body: unknown, auth = true) => PATCH(req(body, auth), { params: Promise.resolve({ id: 'q1' }) });

const body = { dataVersion: 1, whatsappPhone: '+55 48 99999-0000' };

const issued = () => state.calls.map((c) => c.q).join('\n');
const writesToClients = () =>
  state.calls.filter((c) => /INSERT INTO insurance_clients|UPDATE insurance_clients/.test(c.q));
const quoteUpdate = () => state.calls.find((c) => c.q.includes('UPDATE cotacoes'));

function makeQuote(over: Record<string, unknown> = {}) {
  return {
    id: 'q1',
    client_id: 'cli1',
    client_name: 'Maria Souza Oliveira',
    client_cpf_cnpj: '12345678901',
    client_email: EMAIL_OLD,
    client_phone: '(48) 99999-0000',
    status: 'rascunho',
    premio_calculado: 1200,
    client_data: { tipoDePlano: '100k', parcela: 1, valor: 1200, valorParcela: 1200, cidade: 'Floripa' },
    metadata: {},
    cadastral_conflict: null,
    ...over,
  };
}

beforeEach(() => {
  process.env.WORKSYSTEM_API_TOKEN = 'tok-test';
  process.env.WORKSYSTEM_PARTNER_ID = 'partner1';
  process.env.WORKSYSTEM_CORRETORA_ID = 'corr1';
  state.calls = [];
  state.quote = makeQuote();
  state.client = {
    id: 'cli1',
    full_name: 'Maria Souza Oliveira',
    email: EMAIL_OLD,
    phone: '(48) 99999-0000',
    birth_date: '1990-05-17',
  };
  state.activeSale = false;
  state.otherQuote = false;
  state.updateRows = 1;
  state.updateThrows = false;
  state.begins = 0;
  state.committed = 0;
  state.rolledBack = 0;
  vi.mocked(calcularPrecoServidor).mockClear();
});

describe('PATCH /api/internal/rc/quotes/{id}', () => {
  it('401 sem Bearer', async () => {
    expect((await call(body, false)).status).toBe(401);
  });

  it('400 com dataVersion inválido ou sem whatsappPhone', async () => {
    expect((await call({ ...body, dataVersion: 0 })).status).toBe(400);
    expect((await call({ dataVersion: 1 })).status).toBe(400);
  });

  it('404 quando a cotação não existe', async () => {
    state.quote = null;
    expect((await call(body)).status).toBe(404);
  });

  it('409 quando o status não é rascunho', async () => {
    state.quote = makeQuote({ status: 'contrato_gerado' });
    const res = await call({ ...body, clientData: { cidade: 'X' } });
    expect(res.status).toBe(409);
    expect(quoteUpdate()).toBeUndefined();
  });

  it('primeira versão (sem whatsappDataVersion) é aceita e clientData faz merge raso sem consultar identidade', async () => {
    const res = await call({ ...body, clientData: { oab: '12345/SC', cidade: 'Joinville' } });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ ok: true, applied: true, stale: false, conflict: null });
    expect(json.cotacao.dataVersion).toBe(1);
    expect(issued()).not.toMatch(/insurance_clients/);
    const up = quoteUpdate()!;
    expect(up.q).toMatch(/coalesce\(\(metadata->>'whatsappDataVersion'\)::int, 0\) </);
    const written = JSON.parse(up.values.find((v) => typeof v === 'string' && v.includes('oab')) as string);
    expect(written).toMatchObject({ oab: '12345/SC', cidade: 'Joinville', tipoDePlano: '100k' });
  });

  it('versão 2 é aplicada depois da 1', async () => {
    state.quote = makeQuote({ metadata: { whatsappDataVersion: 1 } });
    const json = await (await call({ ...body, dataVersion: 2, clientData: { cidade: 'Lages' } })).json();
    expect(json.applied).toBe(true);
    expect(json.cotacao.dataVersion).toBe(2);
  });

  it('versão antiga reenviada é stale e não altera nada, nem o cadastro mestre', async () => {
    state.quote = makeQuote({ metadata: { whatsappDataVersion: 2 } });
    const res = await call({ ...body, dataVersion: 1, fields: { clientEmail: EMAIL_NEW }, clientData: { cidade: 'Velha' } });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ ok: true, applied: false, stale: true });
    expect(json.cotacao.dataVersion).toBe(2);
    expect(quoteUpdate()).toBeUndefined();
    expect(writesToClients()).toHaveLength(0);
  });

  it('UPDATE com zero linhas (corrida) responde stale com o estado atual', async () => {
    state.updateRows = 0;
    const json = await (await call({ ...body, clientData: { cidade: 'X' } })).json();
    expect(json).toMatchObject({ applied: false, stale: true });
  });

  it('telefone igual e e-mail novo atualizam o cadastro mestre e as colunas da cotação', async () => {
    const json = await (await call({ ...body, fields: { clientEmail: EMAIL_NEW } })).json();
    expect(json.conflict).toBeNull();
    expect(writesToClients()).toHaveLength(1);
    expect(writesToClients()[0].values).toContain(EMAIL_NEW);
    expect(quoteUpdate()!.values).toContain(EMAIL_NEW);
  });

  it('whatsappPhone diferente do cadastro: conflito, mestre intacto, clientData aplicado', async () => {
    const json = await (
      await call({ ...body, whatsappPhone: '(11) 98888-7777', fields: { clientEmail: EMAIL_NEW }, clientData: { cidade: 'Outra' } })
    ).json();
    expect(json.applied).toBe(true);
    expect(json.conflict).toEqual({ fields: ['email'], reason: 'PHONE_MISMATCH' });
    expect(writesToClients()).toHaveLength(0);
    const up = quoteUpdate()!;
    expect(up.values).toContain(EMAIL_OLD);
    expect(up.values).not.toContain(EMAIL_NEW);
    expect(up.values.some((v) => typeof v === 'string' && v.includes('Outra'))).toBe(true);
    const text = JSON.stringify(json);
    expect(text).not.toContain(EMAIL_OLD);
    expect(text).not.toContain('12345678901');
  });

  it('apólice ativa gera conflito mesmo com telefone igual', async () => {
    state.activeSale = true;
    const json = await (await call({ ...body, fields: { clientEmail: EMAIL_NEW } })).json();
    expect(json.conflict.reason).toBe('ACTIVE_POLICY');
    expect(writesToClients()).toHaveLength(0);
  });

  it('clientPhone novo vira conflito celular PHONE_MISMATCH, mantém o telefone do mestre e aplica o restante', async () => {
    const json = await (
      await call({ ...body, fields: { clientPhone: '(11) 91111-2222', clientEmail: EMAIL_NEW } })
    ).json();
    expect(json.conflict).toEqual({ fields: ['celular'], reason: 'PHONE_MISMATCH' });
    expect(writesToClients()).toHaveLength(1);
    expect(writesToClients()[0].values).toContain(EMAIL_NEW);
    expect(writesToClients()[0].values).not.toContain('(11) 91111-2222');
    expect(quoteUpdate()!.values).not.toContain('(11) 91111-2222');
  });

  it('clientPhone só em formato diferente (mesmo número) não é conflito', async () => {
    const json = await (await call({ ...body, fields: { clientPhone: '+55 48 99999-0000' } })).json();
    expect(json.conflict).toBeNull();
  });

  it('nunca limpa conflito aberto quando o PATCH não gera conflito', async () => {
    state.quote = makeQuote({
      cadastral_conflict: { hasConflict: true, resolved: false, divergentFields: ['email'], reason: 'PHONE_MISMATCH' },
    });
    const json = await (await call({ ...body, clientData: { cidade: 'Y' } })).json();
    expect(json.conflict).toEqual({ fields: ['email'], reason: 'PHONE_MISMATCH' });
    const up = quoteUpdate()!;
    expect(up.q).toMatch(/cadastral_conflict = CASE/);
    expect(up.values).toContain(null);
  });

  it('troca de plano 500k para 1mi recalcula o valor', async () => {
    state.quote = makeQuote({
      premio_calculado: 2000,
      client_data: { tipoDePlano: '500k', parcela: 1, valor: 2000, valorParcela: 2000 },
    });
    const json = await (await call({ ...body, tipoDePlano: '1mi' })).json();
    expect(calcularPrecoServidor).toHaveBeenCalledWith(expect.objectContaining({ tipoDePlano: '1mi', qtdParcelasSolicitada: 1 }));
    expect(json.cotacao.valorTotal).toBe(3000);
    expect(quoteUpdate()!.values).toContain(3000);
  });

  it('sem mudança de plano, parcela ou cupom não recalcula o preço', async () => {
    await call({ ...body, clientData: { cidade: 'Z' } });
    expect(calcularPrecoServidor).not.toHaveBeenCalled();
  });

  it('FOR UPDATE da cotação é emitido antes de qualquer escrita no cadastro mestre', async () => {
    await call({ ...body, fields: { clientEmail: EMAIL_NEW } });
    const lockIdx = state.calls.findIndex((c) => /FROM cotacoes[\s\S]*FOR UPDATE/.test(c.q));
    const writeIdx = state.calls.findIndex((c) => /INSERT INTO insurance_clients|UPDATE insurance_clients/.test(c.q));
    expect(lockIdx).toBeGreaterThanOrEqual(0);
    expect(writeIdx).toBeGreaterThan(lockIdx);
  });

  it('pedido stale sob a trava não emite nenhuma escrita', async () => {
    state.quote = makeQuote({ metadata: { whatsappDataVersion: 3 } });
    await call({ ...body, dataVersion: 2, fields: { clientEmail: EMAIL_NEW } });
    expect(issued()).toMatch(/FOR UPDATE/);
    expect(issued()).not.toMatch(/UPDATE cotacoes|INSERT INTO insurance_clients|UPDATE insurance_clients/);
  });

  it('cadastro mestre e cotação gravam pelo mesmo executor da transação; falha no UPDATE da cotação dá 500', async () => {
    state.updateThrows = true;
    const res = await call({ ...body, fields: { clientEmail: EMAIL_NEW } });
    expect(res.status).toBe(500);
    const writes = state.calls.filter((c) =>
      /INSERT INTO insurance_clients|UPDATE insurance_clients|UPDATE cotacoes|FOR UPDATE|FROM sales|FROM insurance_clients/.test(c.q),
    );
    expect(writes.length).toBeGreaterThan(3);
    expect(writes.every((c) => c.via === 'tx')).toBe(true);
  });

  it('plano indisponível: 422 sem nenhuma escrita no cadastro mestre nem na cotação', async () => {
    vi.mocked(calcularPrecoServidor).mockResolvedValueOnce(null as never);
    const res = await call({ ...body, tipoDePlano: 'inexistente', fields: { clientEmail: EMAIL_NEW } });
    expect(res.status).toBe(422);
    expect(issued()).not.toMatch(/INSERT INTO insurance_clients|UPDATE insurance_clients|UPDATE cotacoes/);
  });

  it('zero linhas afetadas reverte a transação e responde stale', async () => {
    state.updateRows = 0;
    const res = await call({ ...body, fields: { clientEmail: EMAIL_NEW } });
    const json = await res.json();
    expect(json).toMatchObject({ applied: false, stale: true });
    expect(state.rolledBack).toBe(1);
    expect(state.committed).toBe(0);
  });

  it('clientData não altera chaves do servidor, mas mescla as permitidas', async () => {
    const forged: Record<string, unknown> = {};
    for (const k of SERVER_CONTROLLED_CLIENT_DATA_KEYS) forged[k] = 'forjado';
    state.quote = makeQuote({
      client_data: {
        tipoDePlano: '100k', tipo: '100k', parcela: 1, valor: 1200, valorParcela: 1200, renovacao: false,
        descontoManualPercent: 5, cidade: 'Floripa',
      },
    });
    await call({ ...body, clientData: { ...forged, oab: '12345/SC', cidade: 'Joinville' } });
    const up = quoteUpdate()!;
    const written = JSON.parse(up.values.find((v) => typeof v === 'string' && v.includes('oab')) as string);
    expect(written).toMatchObject({
      tipoDePlano: '100k', tipo: '100k', parcela: 1, valor: 1200, valorParcela: 1200, renovacao: false,
      descontoManualPercent: 5, oab: '12345/SC', cidade: 'Joinville',
    });
    for (const k of SERVER_CONTROLLED_CLIENT_DATA_KEYS) expect(written[k]).not.toBe('forjado');
  });
});

describe('PATCH: preço congelado da tabela', () => {
  const comTabela = {
    tipoDePlano: '100k', parcela: 1, valor: 1200, valorParcela: 1200,
    priceTableId: 'pt1', priceTableVersion: 1, precoDescontoPercentual: 10, descontoOrigem: 'cupom',
    cupomCodigo: 'DEZ', semJurosParcelas: [6], origemVenda: 'duolife',
  };
  const gravado = () =>
    JSON.parse(quoteUpdate()!.values.find((v) => typeof v === 'string' && v.includes('tipoDePlano')) as string);

  it('plano, parcela e cupom repetidos não recalculam o preço', async () => {
    state.quote = makeQuote({ client_data: comTabela });
    const res = await call({ ...body, tipoDePlano: '100k', parcela: 1, cupomCodigo: 'dez' });
    expect(res.status).toBe(200);
    expect(calcularPrecoServidor).not.toHaveBeenCalled();
  });

  it('troca de plano usa a versão e o desconto congelados', async () => {
    state.quote = makeQuote({ client_data: comTabela });
    await call({ ...body, tipoDePlano: '500k', parcela: 1 });
    expect(vi.mocked(calcularPrecoServidor).mock.calls[0][0]).toMatchObject({
      snapshot: { priceTableId: 'pt1', descontoPercentual: 10 },
    });
  });

  it('cupom novo calcula sem o snapshot antigo', async () => {
    state.quote = makeQuote({ client_data: comTabela });
    await call({ ...body, cupomCodigo: 'VINTE' });
    expect(vi.mocked(calcularPrecoServidor).mock.calls[0][0]).toMatchObject({ cupomCodigo: 'VINTE', snapshot: null });
  });

  it('clientData do chamador não forja o snapshot', async () => {
    state.quote = makeQuote({ client_data: comTabela });
    await call({ ...body, clientData: { priceTableId: 'falso', precoDescontoPercentual: 40 } });
    expect(gravado()).toMatchObject({ priceTableId: 'pt1', precoDescontoPercentual: 10 });
  });

  it('regra de preço recusada responde 422 sem gravar', async () => {
    const { PrecoRegraError } = await import('@/lib/price-discount-rules');
    vi.mocked(calcularPrecoServidor).mockRejectedValueOnce(new PrecoRegraError('desconto_fora_das_faixas', 'fora'));
    const res = await call({ ...body, cupomCodigo: 'CINCO' });
    expect(res.status).toBe(422);
    expect(quoteUpdate()).toBeUndefined();
  });
});
