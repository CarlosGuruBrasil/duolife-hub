import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({ ligada: true, grade: null as any, cupomDesconto: 5 }));

vi.mock('@/lib/pg', () => ({
  sql: vi.fn(async (strings: TemplateStringsArray) => {
    const q = strings.join('?');
    const item = (data: unknown) => ({ payload: { item: { data } } });
    if (q.includes("'Planos'")) {
      return [
        item({ tipoDePlano: '300k', nomeExibido: '300k', ordem: 2, parcela: 'R$ 1.200,00', parcela5X: 'R$ 240,00', parcela6X: 'R$ 200,00' }),
        item({ tipoDePlano: '200k', ordem: 3, parcela: 'R$ 900,00' }),
      ];
    }
    if (q.includes("'CUPOMPROMOCIONAL'")) return [item({ codigo: 'CUPOM', desconto: state.cupomDesconto })];
    return [];
  }),
}));
vi.mock('@/lib/pricing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/pricing')>()),
  tabelaPrecosLigada: vi.fn(async () => state.ligada),
}));
vi.mock('@/lib/price-sale-grid', () => ({
  loadSaleGrid: vi.fn(async () => state.grade),
}));

import { listRcPlansAndPpe, validateRcCoupon } from '@/lib/rc-service';

beforeEach(() => {
  state.ligada = true;
  state.cupomDesconto = 5;
  state.grade = {
    grade: { '300k': { '0': { '1': { parcela: 1200, total: 1200 }, '6': { parcela: 214.23, total: 1285.38 } } } },
  };
});

describe('planos de RC para integrações', () => {
  it('com a tabela ligada devolve os valores publicados e só os planos vendáveis', async () => {
    const { planos } = await listRcPlansAndPpe();
    expect(planos).toEqual([
      { tipoDePlano: '300k', nomeExibido: '300k', ordem: 2, parcela: 'R$ 1.200,00', parcela6X: 'R$ 214,23' },
    ]);
  });

  it('com a tabela desligada devolve os itens como estão', async () => {
    state.ligada = false;
    const { planos } = await listRcPlansAndPpe();
    expect(planos.map((p: any) => p.parcela6X)).toEqual(['R$ 200,00', undefined]);
  });

  it('tabela indisponível cai nos itens atuais', async () => {
    state.grade = null;
    expect((await listRcPlansAndPpe()).planos).toHaveLength(2);
  });
});

describe('cupom para integrações', () => {
  it('com a tabela ligada recusa desconto fora das faixas', async () => {
    expect(await validateRcCoupon('cupom')).toMatchObject({ ok: false, status: 400 });
  });

  it('aceita 10% com a tabela ligada e 5% com ela desligada', async () => {
    state.cupomDesconto = 10;
    expect(await validateRcCoupon('cupom')).toMatchObject({ ok: true, desconto: 10 });
    state.ligada = false;
    state.cupomDesconto = 5;
    expect(await validateRcCoupon('cupom')).toMatchObject({ ok: true, desconto: 5 });
  });
});
