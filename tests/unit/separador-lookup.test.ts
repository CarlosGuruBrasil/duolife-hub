import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockSql } = vi.hoisted(() => ({ mockSql: vi.fn() }));
vi.mock('@/lib/pg', () => ({ sql: mockSql }));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { POST } from '../../app/api/v1/separador/apolice/route';

const TOKEN = 't'.repeat(40);
const req = (body: unknown, token: string | null = TOKEN) =>
  new Request('http://x/api/v1/separador/apolice', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });

describe('POST /api/v1/separador/apolice', () => {
  beforeEach(() => { mockSql.mockReset(); process.env.SEPARADOR_LOOKUP_TOKEN = TOKEN; });

  it('503 sem token configurado', async () => {
    delete process.env.SEPARADOR_LOOKUP_TOKEN;
    expect((await POST(req({ cpfCnpj: '52998224725' }))).status).toBe(503);
  });
  it('401 sem token ou com token errado, sem tocar no banco', async () => {
    expect((await POST(req({ cpfCnpj: '52998224725' }, null))).status).toBe(401);
    expect((await POST(req({ cpfCnpj: '52998224725' }, 'x'.repeat(40)))).status).toBe(401);
    expect(mockSql).not.toHaveBeenCalled();
  });
  it('400 para CPF inválido', async () => {
    expect((await POST(req({ cpfCnpj: '11111111111' }))).status).toBe(400);
  });
  it('404 quando não há venda', async () => {
    mockSql.mockResolvedValue([]);
    expect((await POST(req({ cpfCnpj: '529.982.247-25' }))).status).toBe(404);
  });
  it('mapeia a venda e normaliza campos', async () => {
    mockSql.mockResolvedValue([{
      full_name: 'FULANO', is_renewal: true, proposta: '2026-10-23T12:00:00Z', issue_date: '2026-10-23',
      amount_total: '2602.00', premio_total: '2602.00', installment_count: 4, first_amount: '650.50', first_due: '2026-10-27',
      billing_type: 'PIX', importancia_segurada: '3000000.00',
      d: { vigencia: '2026-10-25T15:00:00.000Z', planoFranquia: 'R$ 3.000,00', complemento: 'null', cep: '70800-904' },
    }]);
    const res = await POST(req({ cpfCnpj: '52998224725' }));
    const { policy } = await res.json();
    expect(policy).toMatchObject({ renovacao: true, vigencia: '2026-10-25', proposta: '2026-10-23', total: 2602, parcelas: 4, cobertura: 3000000, franquia: 'R$ 3.000,00', complemento: null, cep: '70800-904' });
  });
});
