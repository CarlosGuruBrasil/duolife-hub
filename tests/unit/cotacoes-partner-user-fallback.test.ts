import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

// Regressão: admin/corretora criando cotação para um parceiro SEM usuários em partner_users.
// O fallback antigo gravava o id do próprio admin/corretora (admin_users / corretora_users) em
// cotacoes.partner_user_id, violando a FK cotacoes_partner_user_id_fkey -> partner_users(id).

const { mockSql, captured } = vi.hoisted(() => {
  const captured: { insertValues: unknown[] | null } = { insertValues: null };
  const fn: any = vi.fn();
  fn.unsafe = vi.fn().mockResolvedValue([]);
  fn.begin = vi.fn(async (cb: (tx: any) => Promise<any>) => cb(fn));
  return { mockSql: fn, captured };
});

vi.mock('@/lib/pg', () => ({ sql: mockSql }));

vi.mock('@/lib/schema', () => ({
  ensureSchema: vi.fn().mockResolvedValue(undefined),
  seedInitialData: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>();
  return {
    ...actual,
    verifyAuth: vi.fn(),
    unauthorized: vi.fn(() => new Response(JSON.stringify({ error: 'Não autorizado' }), { status: 401 })),
  };
});

vi.mock('@/lib/pricing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/pricing')>()),
  calcularPrecoServidor: vi.fn(),
}));

vi.mock('@/lib/insurance-ops', () => ({
  handleClientRegistrationIntegrity: vi.fn().mockResolvedValue({
    client: { id: 'client-1' },
    isNew: true,
    hasDuplicateConflict: false,
  }),
}));

import { verifyAuth } from '@/lib/auth';
import { calcularPrecoServidor } from '@/lib/pricing';
import { POST } from '../../app/api/cotacoes/route';

const INSERT_COLUMNS = [
  'client_id',
  'partner_id',
  'corretora_id',
  'partner_user_id',
];

/** Roteia as queries pelo texto: o parceiro alvo existe, mas não tem nenhum partner_user. */
function routeQueries(partnerId: string) {
  mockSql.mockImplementation((strings: unknown, ...values: unknown[]) => {
    if (!Array.isArray(strings)) return []; // sql(array) / fragmentos auxiliares
    const q = (strings as string[]).join('?');
    if (q.includes('INSERT INTO cotacoes')) {
      captured.insertValues = values;
      return Promise.resolve([{ id: 'quote-1', status: 'rascunho', created_at: new Date().toISOString() }]);
    }
    if (q.includes('FROM products')) {
      return Promise.resolve([
        {
          id: 'prod-rc-001',
          flow_key: 'rc_advogados_v1',
          code: 'RC-001',
          category: 'responsabilidade_civil',
          pricing_strategy: 'tabela_fixa',
        },
      ]);
    }
    if (q.includes('FROM partner_users')) return Promise.resolve([]); // parceiro sem usuários
    if (q.includes('SELECT corretora_id FROM partners')) return Promise.resolve([{ corretora_id: 'corr-01' }]);
    if (q.includes('FROM partners')) return Promise.resolve([{ id: partnerId }]);
    return Promise.resolve([]);
  });
}

function buildRequest(extra: Record<string, unknown> = {}) {
  return new NextRequest('http://localhost:3000/api/cotacoes', {
    method: 'POST',
    body: JSON.stringify({
      productId: 'prod-rc-001',
      clientName: 'Dr. Teste',
      clientCpfCnpj: '12345678901',
      clientData: { tipoDePlano: 'advogado-anual', parcela: 1 },
      ...extra,
    }),
  });
}

function insertedPartnerUserId() {
  expect(captured.insertValues).not.toBeNull();
  return captured.insertValues![INSERT_COLUMNS.indexOf('partner_user_id')];
}

describe('POST /api/cotacoes — partner_user_id quando o parceiro não tem usuários', () => {
  beforeEach(() => {
    mockSql.mockReset();
    vi.clearAllMocks();
    captured.insertValues = null;
    vi.mocked(calcularPrecoServidor).mockResolvedValue({
      valorTotal: 1000,
      qtdParcelas: 1,
      valorParcela: 1000,
      descontoPercentual: 0,
      descontoValor: 0,
    } as any);
  });

  it('admin interno: grava partner_user_id NULL em vez do id do admin', async () => {
    vi.mocked(verifyAuth).mockResolvedValue({
      userId: 'admin-user-01',
      role: 'duolife_admin',
      permissions: {},
    } as any);
    routeQueries('partner-sem-usuarios');

    const res = await POST(buildRequest({ adminSelectedPartnerId: 'partner-sem-usuarios' }));

    expect(res.status).toBe(201);
    expect(insertedPartnerUserId()).toBeNull();
  });

  it('corretora: grava partner_user_id NULL em vez do id do usuário da corretora', async () => {
    vi.mocked(verifyAuth).mockResolvedValue({
      userId: 'corretora-user-01',
      corretoraId: 'corr-01',
      role: 'corretora_admin',
      permissions: {},
    } as any);
    routeQueries('partner-corr-sem-usuarios');

    const res = await POST(buildRequest());

    expect(res.status).toBe(201);
    expect(insertedPartnerUserId()).toBeNull();
  });
});
