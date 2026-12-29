import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const queries = vi.hoisted(() => [] as { q: string; v: any[] }[]);
const rows = vi.hoisted(() => ({ fn: (_q: string, _v: any[]): any => [] as any }));
const { mockSql } = vi.hoisted(() => {
  const fn: any = vi.fn(async (strings: TemplateStringsArray, ...v: any[]) => {
    const q = strings.join('?').replace(/\s+/g, ' ').trim();
    queries.push({ q, v });
    return rows.fn(q, v);
  });
  fn.json = (x: unknown) => x;
  fn.begin = vi.fn(async (cb: any) => cb(fn));
  return { mockSql: fn };
});
const builder = vi.hoisted(() => ({ build: vi.fn() }));
const charges = vi.hoisted(() => ({ update: vi.fn() }));
const logFn = vi.hoisted(() => vi.fn());
const recreate = vi.hoisted(() => vi.fn());

vi.mock('@/lib/pg', () => ({ sql: mockSql }));
vi.mock('@/lib/schema', () => ({ ensureSchema: async () => {} }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock('@/lib/auth', () => ({
  verifyAuth: async () => ({ userId: 'u1', name: 'Admin', email: 'a@x', role: 'admin' }),
  verifyAdminAuth: async () => ({ userId: 'u1', name: 'Admin', email: 'a@x', role: 'admin' }),
  isInternalUser: () => true,
  isPlatformAdmin: () => true,
  unauthorized: () => Response.json({ error: 'Não autorizado' }, { status: 401 }),
}));
vi.mock('@/lib/asaas-charges', () => ({ updateAsaasPayment: (...a: any[]) => charges.update(...a) }));
vi.mock('@/lib/asaas-service', () => ({ generateAsaasPaymentForQuote: (...a: any[]) => recreate(...a) }));
vi.mock('@/lib/split/builder', () => ({ buildSplitForCharge: (...a: any[]) => builder.build(...a) }));
vi.mock('@/lib/split/log', () => ({ recordSplitLog: (...a: any[]) => logFn(...a) }));
vi.mock('@/lib/action-audit', () => ({ recordActionAudit: vi.fn(), calculateObjectDiff: () => ({}) }));
vi.mock('@/lib/split/wallets', () => ({ validateAndMarkWallet: vi.fn().mockResolvedValue({ ok: true, status: 'formato_ok' }) }));

import {
  hasOpenAppliedSplit,
  countOpenChargesWithWallet,
  getAppliedSplitForPayment,
  isCommissionViaSplit,
  MSG_TRANSFERENCIA_COM_SPLIT,
} from '@/lib/split/guards';
import { POST as transferirCotacao } from '../../app/api/admin/cotacoes/[id]/transferir-parceiro/route';
import { POST as transferirCliente } from '../../app/api/admin/clientes/[id]/transferir-parceiro/route';
import { PATCH as cobrancaPatch } from '../../app/api/admin/cotacoes/[id]/cobranca/route';
import { PATCH as patchCorretora } from '../../app/api/admin/corretoras/[id]/route';
import { PATCH as patchParceiro } from '../../app/api/admin/parceiros/[id]/route';

const req = (method: string, body: unknown) =>
  new NextRequest('http://localhost/x', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const SPLIT = [{ walletId: 'W-KEV', fixedValue: 50 }, { walletId: 'W-COR', fixedValue: 30 }];

beforeEach(() => {
  queries.length = 0;
  rows.fn = () => [];
  builder.build.mockReset();
  charges.update.mockReset();
  logFn.mockReset();
  recreate.mockReset();
});

describe('hasOpenAppliedSplit', () => {
  it('true: log aplicado e parcela aberta', async () => {
    rows.fn = () => [{ applied: true, open: true }];
    expect(await hasOpenAppliedSplit('q1')).toBe(true);
  });
  it('false: sem split aplicado', async () => {
    rows.fn = () => [{ applied: false, open: true }];
    expect(await hasOpenAppliedSplit('q1')).toBe(false);
  });
  it('false: todas as parcelas pagas', async () => {
    rows.fn = () => [{ applied: true, open: false }];
    expect(await hasOpenAppliedSplit('q1')).toBe(false);
  });
  it('a consulta olha só logs "aplicado" e ignora parcelas pagas/canceladas', async () => {
    rows.fn = () => [{ applied: false, open: false }];
    await hasOpenAppliedSplit('q1');
    expect(queries[0].q).toContain("status = 'aplicado'");
    expect(queries[0].q).toContain("'received_in_cash'");
    expect(queries[0].q).toContain("'cancelled'");
  });
});

describe('countOpenChargesWithWallet / getAppliedSplitForPayment / isCommissionViaSplit', () => {
  it('conta cotações abertas cujo split contém a carteira', async () => {
    rows.fn = () => [{ n: 3 }];
    expect(await countOpenChargesWithWallet('W-OLD')).toBe(3);
    expect(queries[0].v).toContainEqual([{ walletId: 'W-OLD' }]);
  });
  it('devolve o último split aplicado da cobrança, ou null', async () => {
    rows.fn = () => [{ split: SPLIT }];
    expect(await getAppliedSplitForPayment('pay_1')).toEqual(SPLIT);
    rows.fn = () => [];
    expect(await getAppliedSplitForPayment('pay_1')).toBeNull();
    expect(await getAppliedSplitForPayment('')).toBeNull();
  });
  it('ignora as linhas de webhook (sem split): só o último split realmente enviado conta', async () => {
    queries.length = 0;
    rows.fn = () => [];
    await getAppliedSplitForPayment('pay_1');
    expect(queries[0].q).toContain('split IS NOT NULL');
  });
  it('comissão via split: só quando o split aplicado inclui a carteira da corretora/parceiro da venda', async () => {
    rows.fn = () => [{ via: true }];
    expect(await isCommissionViaSplit({ cotacaoId: 'q1', corretoraId: 'c1', partnerId: 'pa1' })).toBe(true);
    rows.fn = () => [{ via: false }];
    expect(await isCommissionViaSplit({ cotacaoId: 'q1', corretoraId: 'c1', partnerId: null })).toBe(false);
    queries.length = 0;
    expect(await isCommissionViaSplit({ cotacaoId: 'q1', corretoraId: null, partnerId: null })).toBe(false);
    expect(queries).toHaveLength(0);
  });
});

describe('transferência de parceiro com split em aberto', () => {
  it('cotação: 409 com a mensagem e nada alterado', async () => {
    rows.fn = (q) => {
      if (q.includes('FROM cotacoes')) return [{ id: 'q1', partner_id: 'p-old', partner_user_id: null, corretora_id: 'c1', client_id: null, lead_id: null, client_data: {}, metadata: {} }];
      if (q.includes('FROM partners')) return [{ id: 'p-new', status: 'active', corretora_id: 'c2', nome_fantasia: 'N', razao_social: 'N' }];
      if (q.includes('asaas_split_log')) return [{ applied: true, open: true }];
      return [];
    };
    const res = await transferirCotacao(req('POST', { newPartnerId: 'p-new' }), ctx('q1'));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(MSG_TRANSFERENCIA_COM_SPLIT);
    expect(queries.some((x) => x.q.startsWith('UPDATE'))).toBe(false);
    expect(mockSql.begin).not.toHaveBeenCalled();
  });
  it('cotação sem split em aberto: segue como hoje (não é bloqueada)', async () => {
    rows.fn = (q) => {
      if (q.includes('FROM cotacoes')) return [{ id: 'q1', partner_id: 'p-old', partner_user_id: null, corretora_id: 'c1', client_id: null, lead_id: null, client_data: {}, metadata: {} }];
      if (q.includes('FROM partners')) return [{ id: 'p-new', status: 'active', corretora_id: 'c2', nome_fantasia: 'N', razao_social: 'N' }];
      if (q.includes('asaas_split_log')) return [{ applied: false, open: false }];
      return [];
    };
    const res = await transferirCotacao(req('POST', { newPartnerId: 'p-new' }), ctx('q1'));
    expect(res.status).not.toBe(409);
  });
  it('cliente (transferir tudo): 409 se qualquer cotação tem split em aberto', async () => {
    rows.fn = (q) => {
      if (q.includes('FROM insurance_clients')) return [{ id: 'cl1', metadata: {} }];
      if (q.includes('FROM partners')) return [{ id: 'p-new', status: 'active', corretora_id: 'c2', nome_fantasia: 'N', razao_social: 'N' }];
      if (q.includes('FROM cotacoes')) return [{ id: 'q1', partner_id: 'p-old', client_data: {}, metadata: {} }];
      if (q.includes('asaas_split_log')) return [{ applied: true, open: true }];
      return [];
    };
    const res = await transferirCliente(req('POST', { newPartnerId: 'p-new', transferAllQuotes: true }), ctx('cl1'));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(MSG_TRANSFERENCIA_COM_SPLIT);
    expect(mockSql.begin).not.toHaveBeenCalled();
  });
});

describe('edição de valor com split aplicado', () => {
  const order = { id: 'po1', cotacao_id: 'q1', external_payment_id: 'pay_1', external_installment_id: null, billing_type: 'BOLETO', status: 'pending', amount_total: '200.00', installment_count: 1, due_date: '2026-02-10', description: 'd' };
  const cot = { product_id: 'prod', corretora_id: 'c1', partner_id: 'pa1', client_data: { tipo: '300k' } };
  function world(applied: any) {
    rows.fn = (q) => {
      if (q.includes('FROM payment_orders')) return [order];
      if (q.includes('asaas_split_log')) return applied ? [{ split: applied }] : [];
      if (q.includes('FROM cotacoes')) return [cot];
      return [];
    };
  }
  it('recalcula o split com o novo valor e envia value + split', async () => {
    world(SPLIT);
    builder.build.mockResolvedValue({ apply: true, split: [{ walletId: 'W-KEV', fixedValue: 60 }], remainder: 5 });
    charges.update.mockResolvedValue({ ok: true });
    const res = await cobrancaPatch(req('PATCH', { valorTotal: 250 }), ctx('q1'));
    expect((await res.json()).ok).toBe(true);
    expect(builder.build).toHaveBeenCalledWith(expect.objectContaining({ chargeAmount: 250, installments: 1, planCode: '300k' }));
    expect(charges.update).toHaveBeenCalledWith('pay_1', { value: 250, split: [{ walletId: 'W-KEV', fixedValue: 60 }] });
    expect(logFn).toHaveBeenCalledWith(expect.objectContaining({ status: 'aplicado', asaasPaymentId: 'pay_1' }));
  });
  it('split não se aplica mais ⇒ requiresRecreate sem tocar no Asaas', async () => {
    world(SPLIT);
    builder.build.mockResolvedValue({ apply: false, reason: 'nao_cobre_taxa' });
    const res = await cobrancaPatch(req('PATCH', { valorTotal: 250 }), ctx('q1'));
    const body = await res.json();
    expect(body).toMatchObject({ ok: false, requiresRecreate: true });
    expect(charges.update).not.toHaveBeenCalled();
  });
  it('sem split aplicado na cobrança: comportamento de hoje (só value)', async () => {
    world(null);
    charges.update.mockResolvedValue({ ok: true });
    await cobrancaPatch(req('PATCH', { valorTotal: 250 }), ctx('q1'));
    expect(builder.build).not.toHaveBeenCalled();
    expect(charges.update).toHaveBeenCalledWith('pay_1', { value: 250 });
  });
  it('só mudou vencimento: o split não é recalculado nem enviado', async () => {
    world(SPLIT);
    charges.update.mockResolvedValue({ ok: true });
    await cobrancaPatch(req('PATCH', { dueDate: '2026-03-01' }), ctx('q1'));
    expect(builder.build).not.toHaveBeenCalled();
    expect(charges.update).toHaveBeenCalledWith('pay_1', { dueDate: '2026-03-01' });
  });
});

describe('troca de carteira avisa sobre cobranças em aberto', () => {
  it('corretora: warning quando a carteira anterior ainda recebe cobranças em aberto', async () => {
    const OLD = '11111111-aaaa-4bbb-8ccc-111111111111';
    const NEW = '22222222-aaaa-4bbb-8ccc-222222222222';
    rows.fn = (q) => {
      if (q.startsWith('SELECT id, metadata, address')) return [{ id: 'c1', metadata: {}, address: {}, socios_adicionais: [] }];
      if (q.includes('SELECT asaas_wallet_id FROM corretoras')) return [{ asaas_wallet_id: OLD }];
      if (q.includes('asaas_split_log')) return [{ n: 2 }];
      if (q.startsWith('UPDATE corretoras SET razao_social')) return [{ id: 'c1', razao_social: 'A', nome_fantasia: 'A', metadata: {} }];
      return [];
    };
    const res = await patchCorretora(req('PATCH', { asaas_wallet_id: NEW }), ctx('c1'));
    const body = await res.json();
    expect(body.warning).toBe('2 cobranças em aberto continuarão repassando para a carteira anterior.');
  });
  it('sem cobranças em aberto: sem warning', async () => {
    rows.fn = (q) => {
      if (q.startsWith('SELECT id, metadata, address')) return [{ id: 'c1', metadata: {}, address: {}, socios_adicionais: [] }];
      if (q.includes('SELECT asaas_wallet_id FROM corretoras')) return [{ asaas_wallet_id: '11111111-aaaa-4bbb-8ccc-111111111111' }];
      if (q.includes('asaas_split_log')) return [{ n: 0 }];
      if (q.startsWith('UPDATE corretoras SET razao_social')) return [{ id: 'c1', razao_social: 'A', nome_fantasia: 'A', metadata: {} }];
      return [];
    };
    const res = await patchCorretora(req('PATCH', { asaas_wallet_id: '22222222-aaaa-4bbb-8ccc-222222222222' }), ctx('c1'));
    expect((await res.json()).warning).toBeUndefined();
  });
  it('parceiro: o mesmo aviso', async () => {
    rows.fn = (q) => {
      if (q.startsWith('SELECT id, razao_social, nome_fantasia, person_type'))
        return [{ id: 'p1', razao_social: 'P', nome_fantasia: 'P', person_type: 'pj', cnpj: null, cpf: null, email: 'p@x.com', phone: null, status: 'active', corretora_id: 'c1', address: {} }];
      if (q.includes('SELECT asaas_wallet_id FROM partners')) return [{ asaas_wallet_id: '11111111-aaaa-4bbb-8ccc-111111111111' }];
      if (q.includes('asaas_split_log')) return [{ n: 1 }];
      if (q.startsWith('UPDATE partners SET razao_social')) return [{ id: 'p1' }];
      if (q.startsWith('SELECT id, password_hash')) return [{ id: 'pu1', role: 'broker', is_active: true }];
      if (q.startsWith('UPDATE partner_users')) return [{ id: 'pu1' }];
      return [];
    };
    const res = await patchParceiro(req('PATCH', { asaas_wallet_id: '22222222-aaaa-4bbb-8ccc-222222222222' }), ctx('p1'));
    expect((await res.json()).warning).toBe('1 cobrança em aberto continuará repassando para a carteira anterior.');
  });
});
