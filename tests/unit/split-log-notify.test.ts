import { describe, it, expect, vi, beforeEach } from 'vitest';

const notify = vi.hoisted(() => vi.fn());
const { mockSql } = vi.hoisted(() => {
  const fn: any = vi.fn(async () => []);
  fn.json = (x: unknown) => x;
  return { mockSql: fn };
});
vi.mock('@/lib/pg', () => ({ sql: mockSql }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock('@/lib/split/notify', () => ({ notifySplitReview: (...a: any[]) => notify(...a) }));

import { recordSplitLog } from '@/lib/split/log';

beforeEach(() => { notify.mockReset(); notify.mockResolvedValue(undefined); mockSql.mockClear(); });

describe('recordSplitLog avisa a equipe só quando o caso vai para Revisão', () => {
  it('pendente_revisao dispara o aviso com cotação, cobrança, motivo e detalhe', async () => {
    await recordSplitLog({ cotacaoId: 'c1', asaasPaymentId: 'p1', billingRole: 'single', status: 'pendente_revisao', reason: 'split_recusado', error: 'x' });
    expect(notify).toHaveBeenCalledWith({ cotacaoId: 'c1', asaasPaymentId: 'p1', reason: 'split_recusado', error: 'x' });
  });
  it.each(['aplicado', 'sem_split'] as const)('%s não dispara', async (status) => {
    await recordSplitLog({ cotacaoId: 'c1', billingRole: 'single', status });
    expect(notify).not.toHaveBeenCalled();
  });
  it('se o aviso falhar, o log continua sem lançar', async () => {
    notify.mockRejectedValue(new Error('boom'));
    await expect(recordSplitLog({ cotacaoId: 'c1', billingRole: 'single', status: 'pendente_revisao' })).resolves.toBeUndefined();
  });
  it('se o banco falhar ao gravar, não avisa (nada ficou registrado em Revisão)', async () => {
    mockSql.mockRejectedValueOnce(new Error('db'));
    await recordSplitLog({ cotacaoId: 'c1', billingRole: 'single', status: 'pendente_revisao' });
    expect(notify).not.toHaveBeenCalled();
  });
});
