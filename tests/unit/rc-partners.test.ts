import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }));
vi.mock('@/lib/pg', () => ({ sql: vi.fn(async () => state.rows) }));
vi.mock('@/lib/schema', () => ({ ensureSchema: vi.fn(async () => undefined) }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

import { findNet4LifePartnerByCode, listNet4LifeRcPartners } from '@/lib/rc-partners';
import { GET } from '../../app/api/internal/rc/partners/route';

const net = 'corretora_net4life_001';
const row = (id: string, nome: string, over: Record<string, unknown> = {}) =>
  ({ id, razao_social: nome, nome_fantasia: null, corretora_id: net, metadata: {}, ...over });

beforeEach(() => {
  process.env.WORKSYSTEM_API_TOKEN = 'tok';
  delete process.env.WORKSYSTEM_CORRETORA_ID;
  state.rows = [
    row('p1', 'Laiane Tavares'),
    row('p2', 'Rayane Suellen Rios', { metadata: { whiteLabel: { wixCode: 'drarayane' } } }),
    row('p3', 'Outra Corretora Ltda', { corretora_id: 'outra' }),
  ];
});

describe('parceiros RC da Net4Life', () => {
  it('lista só os da Net4Life, com código do cadastro ou derivado do nome', async () => {
    expect(await listNet4LifeRcPartners()).toEqual([
      { id: 'p1', nome: 'Laiane Tavares', codigo: 'laianetavares' },
      { id: 'p2', nome: 'Rayane Suellen Rios', codigo: 'drarayane' },
    ]);
  });

  it('acha pelo código sem diferenciar maiúsculas; desconhecido ou vazio não acha', async () => {
    expect((await findNet4LifePartnerByCode('LaianeTavares'))?.id).toBe('p1');
    expect((await findNet4LifePartnerByCode('drarayane'))?.id).toBe('p2');
    expect(await findNet4LifePartnerByCode('ninguem')).toBeNull();
    expect(await findNet4LifePartnerByCode('  ')).toBeNull();
  });

  it('a rota exige o token', async () => {
    const call = (auth?: string) => GET(new NextRequest('http://x/api/internal/rc/partners', { headers: auth ? { authorization: auth } : {} }));
    expect((await call()).status).toBe(401);
    const ok = await call('Bearer tok');
    expect(ok.status).toBe(200);
    expect((await ok.json()).parceiros).toHaveLength(2);
  });
});
