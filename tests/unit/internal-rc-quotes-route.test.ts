import { beforeEach, describe, expect, it, vi } from 'vitest';

type Chamada = { texto: string; valores: unknown[] };
const chamadas: Chamada[] = [];
const banco = {
  parceiro: { id: 'partner_net4life_master', corretora_id: 'corretora_net4life_001' } as Record<string, unknown> | undefined,
  usuario: undefined as Record<string, unknown> | undefined,
  cotacaoAnterior: undefined as Record<string, unknown> | undefined,
  cotacaoExplicita: undefined as Record<string, unknown> | undefined,
  // Respostas sucessivas da busca por chave de idempotência (a última se repete).
  porChave: [] as Array<Record<string, unknown> | undefined>,
  insertSemLinha: false,
};

const sqlMock = vi.fn((strings: TemplateStringsArray, ...valores: unknown[]) => {
  const texto = strings.join('?');
  chamadas.push({ texto, valores });
  if (/FROM partners/.test(texto) && /corretora_id/.test(texto) && !/ORDER BY/.test(texto)) {
    return Promise.resolve(banco.parceiro ? [banco.parceiro] : []);
  }
  if (/FROM partner_users/.test(texto)) return Promise.resolve(banco.usuario ? [banco.usuario] : []);
  if (/FROM cotacoes/.test(texto) && /WHERE id =/.test(texto)) {
    return Promise.resolve(banco.cotacaoExplicita ? [banco.cotacaoExplicita] : []);
  }
  if (/FROM cotacoes/.test(texto) && /ORDER BY created_at DESC/.test(texto)) {
    return Promise.resolve(banco.cotacaoAnterior ? [banco.cotacaoAnterior] : []);
  }
  if (/WHERE idempotency_key =/.test(texto)) {
    const r = banco.porChave.length > 1 ? banco.porChave.shift() : banco.porChave[0];
    return Promise.resolve(r ? [r] : []);
  }
  if (/INSERT INTO cotacoes/.test(texto)) {
    if (banco.insertSemLinha) return Promise.resolve([]);
    return Promise.resolve([{ id: 'cot-9', status: 'rascunho', created_at: new Date('2026-12-28') }]);
  }
  return Promise.resolve([]);
});

vi.mock('@/lib/pg', () => ({ sql: (...args: unknown[]) => (sqlMock as any)(...args) }));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/internal-auth', () => ({ isInternalAuthorized: () => true }));
vi.mock('@/lib/insurance-ops', () => ({ upsertInsuranceClient: async () => ({ id: 'cli-1' }) }));
vi.mock('@/lib/schema', () => ({ ensureSchema: async () => {}, seedInitialData: async () => {} }));
vi.mock('@/lib/rc-service', () => ({ listRcQuotes: async () => [] }));
vi.mock('@/lib/pricing', () => ({
  calcularPrecoServidor: async () => ({ valorTotal: 516.67, valorParcela: 516.67, qtdParcelas: 1, descontoPercentual: 0 }),
  precoErrorResponse: () => null,
  snapshotFields: () => ({ priceTableId: 'tabela-1' }),
  stripSnapshotKeys: (x: unknown) => x,
}));

import { POST } from '../../app/api/internal/rc/quotes/route';

const corpoBase = {
  clientName: 'Fulano de Tal',
  clientCpfCnpj: '11144477735',
  clientEmail: 'fulano@example.com',
  tipoDePlano: '100k',
  parcela: 1,
};

const chamar = (extra: Record<string, unknown> = {}) =>
  POST(
    new Request('http://localhost/api/internal/rc/quotes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...corpoBase, ...extra }),
    }) as any,
  );

const insert = () => chamadas.find((c) => /INSERT INTO cotacoes/.test(c.texto));

describe('POST /api/internal/rc/quotes — vendedor, isolamento e renovação', () => {
  beforeEach(() => {
    chamadas.length = 0;
    sqlMock.mockClear();
    process.env.WORKSYSTEM_PARTNER_ID = 'partner_net4life_master';
    delete process.env.WORKSYSTEM_CORRETORA_ID;
    banco.parceiro = { id: 'partner_net4life_master', corretora_id: 'corretora_net4life_001' };
    banco.usuario = undefined;
    banco.cotacaoAnterior = undefined;
    banco.cotacaoExplicita = undefined;
    banco.porChave = [];
    banco.insertSemLinha = false;
  });

  it('sem vendedor informado, continua gravando partner_user_id vazio (compatível)', async () => {
    const r = await chamar();
    expect(r.status).toBe(201);
    expect(insert()!.valores).not.toContain('user-1');
  });

  it('grava o vendedor achado pelo e-mail quando ele é da Net4Life', async () => {
    banco.usuario = { id: 'user-1', partner_id: 'partner_net4life_master', corretora_id: 'corretora_net4life_001' };
    const r = await chamar({ vendedorEmail: 'Vendedor@Net4Life.com.br' });

    expect(r.status).toBe(201);
    expect(insert()!.valores).toContain('user-1');
    const busca = chamadas.find((c) => /FROM partner_users/.test(c.texto))!;
    expect(busca.valores).toContain('vendedor@net4life.com.br');
  });

  it('recusa vendedor que não existe ou está inativo, sem criar a cotação', async () => {
    const r = await chamar({ vendedorEmail: 'ninguem@net4life.com.br' });
    expect(r.status).toBe(422);
    expect(insert()).toBeUndefined();
  });

  it('recusa vendedor de parceiro de outra corretora', async () => {
    // O parceiro do vendedor pertence a outra corretora.
    banco.usuario = { id: 'user-2', partner_id: 'partner-de-outra', corretora_id: 'corretora-x' };
    const r = await chamar({ partnerUserId: 'user-2' });
    expect(r.status).toBe(422);
    expect(insert()).toBeUndefined();
  });

  it('recusa partnerId de parceiro que não é da Net4Life (403)', async () => {
    banco.parceiro = { id: 'partner-outra', corretora_id: 'corretora-x' };
    const r = await chamar({ partnerId: 'partner-outra' });
    expect(r.status).toBe(403);
    expect(insert()).toBeUndefined();
  });

  it('recusa partnerId inexistente (403)', async () => {
    banco.parceiro = undefined;
    const r = await chamar({ partnerId: 'nao-existe' });
    expect(r.status).toBe(403);
    expect(insert()).toBeUndefined();
  });

  it('aceita partnerId explícito quando ele é da Net4Life', async () => {
    banco.parceiro = { id: 'partner_net4life_master', corretora_id: 'corretora_net4life_001' };
    const r = await chamar({ partnerId: 'partner_net4life_master' });
    expect(r.status).toBe(201);
  });

  it('renovação com renewedFromCotacaoId válido grava o vínculo informado', async () => {
    banco.cotacaoExplicita = { id: 'cot-antiga', client_id: 'cli-1', corretora_id: 'corretora_net4life_001', status: 'aprovada' };
    const r = await chamar({ isRenewal: true, renewedFromCotacaoId: 'cot-antiga' });
    const corpo = await r.json();

    expect(r.status).toBe(201);
    expect(corpo.cotacao.renewedFromCotacaoId).toBe('cot-antiga');
    expect(insert()!.valores).toContain('cot-antiga');
  });

  it('renewedFromCotacaoId de outra corretora, de outro cliente ou não aprovada é recusado', async () => {
    for (const ruim of [
      { id: 'c1', client_id: 'cli-1', corretora_id: 'corretora-x', status: 'aprovada' },
      { id: 'c2', client_id: 'outro-cliente', corretora_id: 'corretora_net4life_001', status: 'aprovada' },
      { id: 'c3', client_id: 'cli-1', corretora_id: 'corretora_net4life_001', status: 'rascunho' },
    ]) {
      chamadas.length = 0;
      banco.cotacaoExplicita = ruim;
      const r = await chamar({ isRenewal: true, renewedFromCotacaoId: ruim.id });
      expect(r.status).toBe(422);
      expect(insert()).toBeUndefined();
    }
    banco.cotacaoExplicita = undefined;
    const r = await chamar({ isRenewal: true, renewedFromCotacaoId: 'nao-existe' });
    expect(r.status).toBe(422);
  });

  it('renovação sem id explícito continua deduzindo a última cotação aprovada do cliente', async () => {
    banco.cotacaoAnterior = { id: 'cot-deduzida' };
    const r = await chamar({ isRenewal: true });
    expect((await r.json()).cotacao.renewedFromCotacaoId).toBe('cot-deduzida');
  });

  describe('chave de idempotência', () => {
    const existente = {
      id: 'cot-existente',
      status: 'contrato_gerado',
      client_cpf_cnpj: '111.444.777-35',
      premio_calculado: '516.67',
      client_data: JSON.stringify({ valorParcela: 516.67, parcela: 1 }),
      renewed_from_cotacao_id: null,
      created_at: new Date('2026-12-28T10:00:00Z'),
    };

    it('chave nova cria a cotação e grava a chave', async () => {
      const r = await chamar({ idempotencyKey: 'proposta-abc-123' });
      expect(r.status).toBe(201);
      expect(insert()!.valores).toContain('proposta-abc-123');
    });

    it('repetir a mesma chave devolve a cotação que já existe, sem criar outra', async () => {
      banco.porChave = [existente];
      const r = await chamar({ idempotencyKey: 'proposta-abc-123' });
      const corpo = await r.json();

      expect(r.status).toBe(200);
      expect(corpo).toMatchObject({
        ok: true,
        idempotente: true,
        cotacao: { id: 'cot-existente', status: 'contrato_gerado', valorTotal: 516.67, qtdParcelas: 1 },
      });
      expect(insert()).toBeUndefined();
    });

    it('a mesma chave com outro CPF é conflito (409), sem criar nada', async () => {
      banco.porChave = [{ ...existente, client_cpf_cnpj: '999.999.999-99' }];
      const r = await chamar({ idempotencyKey: 'proposta-abc-123' });
      expect(r.status).toBe(409);
      expect(insert()).toBeUndefined();
    });

    it('duas chamadas simultâneas: quem perde a corrida devolve a cotação de quem ganhou', async () => {
      banco.porChave = [undefined, existente]; // 1ª busca vazia; depois do conflito, a cotação aparece
      banco.insertSemLinha = true;
      const r = await chamar({ idempotencyKey: 'proposta-abc-123' });

      expect(r.status).toBe(200);
      expect((await r.json()).cotacao.id).toBe('cot-existente');
    });

    it('chave curta demais é recusada (400)', async () => {
      const r = await chamar({ idempotencyKey: 'x' });
      expect(r.status).toBe(400);
    });
  });
});
