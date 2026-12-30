import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Chamada = { texto: string; valores: unknown[] };
const chamadas: Chamada[] = [];
let linhaCotacao: Record<string, unknown>[] = [];
let falharInsert = false;
let linhasReivindicadas: Record<string, unknown>[] = [];
let linhaVenda: Record<string, unknown>[] = [];
let linhaCliente: Record<string, unknown>[] = [];

const sqlMock = vi.fn((strings: TemplateStringsArray, ...valores: unknown[]) => {
  const texto = strings.join('?');
  chamadas.push({ texto, valores });
  if (/SELECT \* FROM cotacoes/.test(texto)) return Promise.resolve(linhaCotacao);
  if (/FROM insurance_clients/.test(texto)) return Promise.resolve(linhaCliente);
  if (/FROM sales/.test(texto)) return Promise.resolve(linhaVenda);
  if (/INSERT INTO worksystem_events/.test(texto)) {
    return falharInsert ? Promise.reject(new Error('tabela inexistente')) : Promise.resolve([{ id: 'ev-1' }]);
  }
  if (/FOR UPDATE SKIP LOCKED/.test(texto)) return Promise.resolve(linhasReivindicadas);
  return Promise.resolve([]);
});
vi.mock('@/lib/pg', () => ({ sql: (...args: unknown[]) => (sqlMock as any)(...args) }));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import {
  drainWorkSystemEvents,
  envioDefinitivamenteRejeitado,
  notifyWorkSystemEvent,
  proximoAtrasoMs,
} from '@/lib/worksystem-sync';

const fetchMock = vi.fn();
const row = {
  id: 'cot-1',
  partner_id: 'parceiro-fora-da-lista',
  corretora_id: 'corretora_net4life_001',
  client_name: 'Cliente Teste',
  client_cpf_cnpj: '000.000.000-00',
  client_data: JSON.stringify({ cidade: 'Curitiba' }),
  premio_calculado: 100,
  status: 'enviada',
};

// Linha parcial, como os webhooks ZapSign e Asaas entregam.
const partial = { id: 'cot-1', partner_id: 'parceiro-fora-da-lista', status: 'assinado' };

const atualizacoes = () => chamadas.filter((c) => /UPDATE worksystem_events/.test(c.texto) && !/SKIP LOCKED/.test(c.texto));

describe('política de tentativas', () => {
  it('espera 1 min, 5 min, 15 min, 1 h, 3 h, 12 h e 24 h, e desiste na 8ª falha', () => {
    const min = 60_000;
    expect([1, 2, 3, 4, 5, 6, 7].map(proximoAtrasoMs)).toEqual([
      1 * min,
      5 * min,
      15 * min,
      60 * min,
      180 * min,
      720 * min,
      1440 * min,
    ]);
    expect(proximoAtrasoMs(8)).toBeNull();
  });

  it('rejeição definitiva só para erro do nosso payload; falha de rede, 401 e 5xx tentam de novo', () => {
    expect(envioDefinitivamenteRejeitado(400)).toBe(true);
    expect(envioDefinitivamenteRejeitado(422)).toBe(true);
    expect(envioDefinitivamenteRejeitado(401)).toBe(false);
    expect(envioDefinitivamenteRejeitado(403)).toBe(false);
    expect(envioDefinitivamenteRejeitado(429)).toBe(false);
    expect(envioDefinitivamenteRejeitado(500)).toBe(false);
    expect(envioDefinitivamenteRejeitado(null)).toBe(false);
  });
});

describe('notifyWorkSystemEvent', () => {
  beforeEach(() => {
    process.env.WORKSYSTEM_API_URL = 'https://worksystem.test';
    process.env.WORKSYSTEM_API_TOKEN = 'token-de-teste';
    chamadas.length = 0;
    sqlMock.mockClear();
    linhaCotacao = [row];
    falharInsert = false;
    linhasReivindicadas = [];
    fetchMock.mockReset().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('completa a cotação pelo id antes de decidir e enviar', async () => {
    await notifyWorkSystemEvent({ event: 'contract_signed', cotacao: partial });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      cotacaoId: 'cot-1',
      clientName: 'Cliente Teste',
      clientCpfCnpj: '000.000.000-00',
      clientAddress: { cidade: 'Curitiba' },
      status: 'assinado',
    });
  });

  it('não envia nem registra cotação de outra corretora', async () => {
    linhaCotacao = [{ ...row, corretora_id: 'outra' }];
    await notifyWorkSystemEvent({ event: 'contract_signed', cotacao: partial });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(chamadas.some((c) => /INSERT INTO worksystem_events/.test(c.texto))).toBe(false);
  });

  it('falha do banco ao ler a cotação não quebra o webhook', async () => {
    sqlMock.mockImplementationOnce(() => Promise.reject(new Error('db')) as any);
    await expect(notifyWorkSystemEvent({ event: 'payment_confirmed', cotacao: partial })).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('registra o evento antes de enviar e marca como enviado, sem guardar o payload', async () => {
    await notifyWorkSystemEvent({ event: 'payment_confirmed', cotacao: partial });

    const insert = chamadas.find((c) => /INSERT INTO worksystem_events/.test(c.texto))!;
    expect(insert.valores).toContain('cot-1');
    expect(insert.valores).toContain('payment_confirmed');

    const [upd] = atualizacoes();
    expect(upd.valores).toContain('enviado');
    expect(upd.valores).toContain('ev-1');
    expect(upd.texto).toMatch(/payload\s*=\s*CASE WHEN/);
  });

  it('falha de rede deixa o evento pendente com nova tentativa marcada', async () => {
    fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(notifyWorkSystemEvent({ event: 'payment_confirmed', cotacao: partial })).resolves.toBeUndefined();

    const [upd] = atualizacoes();
    expect(upd.valores).toContain('pendente');
    expect(upd.valores).toContain(1); // tentativas feitas
    expect(upd.valores.some((v) => typeof v === 'string' && v.includes('ECONNREFUSED'))).toBe(true);
    expect(upd.valores.some((v) => v instanceof Date)).toBe(true); // próxima tentativa
  });

  it('resposta 500 também fica pendente; 401 guarda o status recebido', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 401, text: async () => 'Acesso não autorizado.' });
    await notifyWorkSystemEvent({ event: 'quote_created', cotacao: partial });

    const [upd] = atualizacoes();
    expect(upd.valores).toContain('pendente');
    expect(upd.valores).toContain(401);
  });

  it('payload recusado com 400 vai direto para esgotado, sem nova tentativa', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 400, text: async () => 'Payload de evento inválido.' });
    await notifyWorkSystemEvent({ event: 'quote_created', cotacao: partial });

    const [upd] = atualizacoes();
    expect(upd.valores).toContain('esgotado');
    expect(upd.valores.some((v) => v instanceof Date)).toBe(false);
  });

  it('se o registro falhar (tabela ausente), ainda envia o evento como antes', async () => {
    falharInsert = true;
    await expect(notifyWorkSystemEvent({ event: 'contract_signed', cotacao: partial })).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(atualizacoes()).toHaveLength(0);
  });

  it('sem URL ou token configurados não faz nada', async () => {
    process.env.WORKSYSTEM_API_URL = '';
    await notifyWorkSystemEvent({ event: 'contract_signed', cotacao: partial });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(chamadas).toHaveLength(0);
  });
});

describe('drainWorkSystemEvents', () => {
  const payload = { event: 'payment_confirmed', cotacaoId: 'cot-1', partnerId: 'p' };

  beforeEach(() => {
    process.env.WORKSYSTEM_API_URL = 'https://worksystem.test';
    process.env.WORKSYSTEM_API_TOKEN = 'token-de-teste';
    chamadas.length = 0;
    sqlMock.mockClear();
    falharInsert = false;
    linhasReivindicadas = [];
    fetchMock.mockReset().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reenvia os pendentes vencidos e registra cada resultado', async () => {
    linhasReivindicadas = [
      { id: 'a', attempts: 1, payload: JSON.stringify(payload) },
      { id: 'b', attempts: 2, payload },
    ];
    fetchMock
      .mockResolvedValueOnce({ ok: true, status: 200 })
      .mockResolvedValueOnce({ ok: false, status: 503, text: async () => 'indisponível' });

    const resumo = await drainWorkSystemEvents(10);

    expect(resumo).toEqual({ processados: 2, enviados: 1, pendentes: 1, esgotados: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ cotacaoId: 'cot-1' });
    const [ua, ub] = atualizacoes();
    expect(ua.valores).toContain('enviado');
    expect(ub.valores).toContain('pendente');
    expect(ub.valores).toContain(3);
  });

  it('desiste na 8ª tentativa falha', async () => {
    linhasReivindicadas = [{ id: 'c', attempts: 7, payload }];
    fetchMock.mockResolvedValue({ ok: false, status: 502, text: async () => 'bad gateway' });

    const resumo = await drainWorkSystemEvents(10);

    expect(resumo.esgotados).toBe(1);
    const [upd] = atualizacoes();
    expect(upd.valores).toContain('esgotado');
    expect(upd.valores).toContain(8);
  });

  it('sem pendentes não chama a rede', async () => {
    const resumo = await drainWorkSystemEvents(10);
    expect(resumo).toEqual({ processados: 0, enviados: 0, pendentes: 0, esgotados: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sem configuração não reivindica nada', async () => {
    process.env.WORKSYSTEM_API_TOKEN = '';
    delete process.env.POLICY_LOOKUP_TOKEN;
    const resumo = await drainWorkSystemEvents(10);
    expect(resumo.processados).toBe(0);
    expect(chamadas).toHaveLength(0);
  });
});

describe('eventos com dados da venda', () => {
  const venda = {
    id: 'sale-1',
    policy_number: 'DL-RC-ABC12345',
    issue_date: '2026-12-28',
    expiry_date: '2027-12-27',
    premio_total: '516.67',
    commission_amount: '129.17',
    status: 'ativa',
  };

  beforeEach(() => {
    process.env.WORKSYSTEM_API_URL = 'https://worksystem.test';
    process.env.WORKSYSTEM_API_TOKEN = 'token-de-teste';
    delete process.env.WORKSYSTEM_EVENTS_EXTENDED;
    chamadas.length = 0;
    sqlMock.mockClear();
    linhaCotacao = [row];
    linhaVenda = [venda];
    falharInsert = false;
    linhasReivindicadas = [];
    fetchMock.mockReset().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const corpoEnviado = () => JSON.parse(fetchMock.mock.calls[0][1].body);

  it('pagamento confirmado leva a apólice interna, a vigência e a comissão da venda', async () => {
    await notifyWorkSystemEvent({ event: 'payment_confirmed', cotacao: partial });

    expect(corpoEnviado().sale).toEqual({
      saleId: 'sale-1',
      policyNumber: 'DL-RC-ABC12345',
      issueDate: '2026-12-28',
      expiryDate: '2027-12-27',
      premioTotal: 516.67,
      commissionAmount: 129.17,
      status: 'ativa',
    });
  });

  it('pagamento confirmado sem venda ainda criada segue sem o bloco sale', async () => {
    linhaVenda = [];
    await notifyWorkSystemEvent({ event: 'payment_confirmed', cotacao: partial });
    expect(corpoEnviado().sale).toBeNull();
  });

  it('eventos de assinatura não carregam dados de venda nem consultam a tabela de vendas', async () => {
    await notifyWorkSystemEvent({ event: 'contract_signed', cotacao: partial });
    expect(corpoEnviado().sale).toBeUndefined();
    expect(chamadas.some((c) => /FROM sales/.test(c.texto))).toBe(false);
  });

  it('cancelamento só é enviado com WORKSYSTEM_EVENTS_EXTENDED=true (o WebCorr ainda não o aceita)', async () => {
    await notifyWorkSystemEvent({ event: 'sale_cancelled', cotacao: partial, motivo: 'inadimplencia_br031' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(chamadas.some((c) => /INSERT INTO worksystem_events/.test(c.texto))).toBe(false);
  });

  it('com a chave ligada, cancelamento leva status, motivo e dados da venda', async () => {
    process.env.WORKSYSTEM_EVENTS_EXTENDED = 'true';
    linhaVenda = [{ ...venda, status: 'cancelada' }];
    await notifyWorkSystemEvent({
      event: 'sale_cancelled',
      cotacao: { ...partial, status: 'cancelada' },
      motivo: 'inadimplencia_br031',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(corpoEnviado()).toMatchObject({
      event: 'sale_cancelled',
      status: 'cancelada',
      cancelReason: 'inadimplencia_br031',
      sale: { policyNumber: 'DL-RC-ABC12345', status: 'cancelada' },
    });
  });
});

describe('dados completos do cliente no evento', () => {
  beforeEach(() => {
    process.env.WORKSYSTEM_API_URL = 'http://worksystem.test';
    process.env.WORKSYSTEM_API_TOKEN = 't';
    fetchMock.mockReset().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
    linhaCliente = [];
  });

  const enviado = () => JSON.parse(fetchMock.mock.calls[0][1].body);

  it('usa o cadastro do segurado quando a cotação não tem telefone, e-mail ou nascimento', async () => {
    linhaCotacao = [{ ...row, client_id: 'cli-1', client_phone: null, client_email: null }];
    linhaCliente = [{ phone: '41999990000', email: 'c@x.com', birth_date: new Date('1980-05-10T00:00:00Z') }];
    await notifyWorkSystemEvent({ event: 'contract_signed', cotacao: partial });
    expect(enviado()).toMatchObject({
      clientPhone: '41999990000', clientEmail: 'c@x.com', clientAddress: { dataNascimento: '1980-05-10' },
    });
  });

  it('leva o perfil profissional preenchido e deixa de fora questionário de risco, preço e tokens', async () => {
    linhaCotacao = [{ ...row, client_data: JSON.stringify({
      oab: '123', oabUf: 'PR', especialidades: ['Civil'], rqe: '', ppeCargoSelect: [],
      reclamacaoDetalhe: 'x', valor: 10, contratoToken: 'tok',
    }) }];
    await notifyWorkSystemEvent({ event: 'contract_signed', cotacao: partial });
    expect(enviado().clientProfile).toEqual({ oab: '123', oabUf: 'PR', especialidades: ['Civil'] });
  });
});
