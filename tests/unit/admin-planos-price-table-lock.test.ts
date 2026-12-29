import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

// Spec 6.7: com price_table_enabled ligada, valores de plano do RC Advogados só mudam em Tabela de preços.
const { mockSql, getSetting } = vi.hoisted(() => ({ mockSql: vi.fn(), getSetting: vi.fn() }));

vi.mock('@/lib/pg', () => ({ sql: mockSql }));
vi.mock('@/lib/system-settings', () => ({ getSystemSetting: getSetting }));
vi.mock('@/lib/auth', () => ({
  verifyAdminAuth: async () => ({ userId: 'admin-teste' }),
  isPlatformAdmin: () => true,
  unauthorized: () => Response.json({ error: 'unauthorized' }, { status: 401 }),
}));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { PUT, GET } from '../../app/api/admin/produtos/planos/route';

const put = (body: unknown) => new NextRequest('http://localhost/api/admin/produtos/planos', {
  method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
});
const valid = { id: 'item-1', nomeExibido: 'Plano', cobertura: 'R$ 50.000,00', franquia: 'R$ 3.000,00', parcela: 'R$ 100,00' };

describe('PUT /api/admin/produtos/planos com a tabela de preços', () => {
  beforeEach(() => {
    mockSql.mockReset();
    getSetting.mockReset();
    mockSql.mockResolvedValue([{ id: 'item-1', payload: { item: { data: {} } } }]);
  });

  it('chave ligada: 409 com a mensagem em português e nada é gravado', async () => {
    getSetting.mockResolvedValue('true');
    const res = await PUT(put(valid));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('Os valores do RC Advogados agora são alterados em Tabela de preços.');
    expect(getSetting).toHaveBeenCalledWith('price_table_enabled', 'false');
    expect(mockSql).not.toHaveBeenCalled();
  });

  it('chave ligada com espaço/maiúscula também bloqueia (mesma leitura de src/lib/pricing.ts)', async () => {
    getSetting.mockResolvedValue(' TRUE ');
    expect((await PUT(put(valid))).status).toBe(409);
  });

  it('chave desligada: comportamento atual (grava e responde success)', async () => {
    getSetting.mockResolvedValue('false');
    const res = await PUT(put(valid));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(mockSql).toHaveBeenCalledTimes(2); // SELECT + UPDATE
  });

  it('erro ao ler a chave conta como desligada (comportamento atual)', async () => {
    getSetting.mockRejectedValue(new Error('db fora'));
    expect((await PUT(put(valid))).status).toBe(200);
  });

  it('dado inválido continua 400 mesmo com a chave ligada', async () => {
    getSetting.mockResolvedValue('true');
    expect((await PUT(put({ id: 'x' }))).status).toBe(400);
  });

  it('planos declarativos de saúde (rc-med-) não são afetados pela chave', async () => {
    getSetting.mockResolvedValue('true');
    const res = await PUT(put({ ...valid, id: 'rc-med-G5-basico' }));
    expect(res.status).toBe(200);
  });

  it('leitura (GET) não consulta a chave', async () => {
    getSetting.mockResolvedValue('true');
    mockSql.mockResolvedValue([]);
    const res = await GET(new NextRequest('http://localhost/api/admin/produtos/planos'));
    expect(res.status).toBe(200);
    expect(getSetting).not.toHaveBeenCalled();
  });
});
