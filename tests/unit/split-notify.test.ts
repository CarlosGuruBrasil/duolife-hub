import { describe, it, expect, vi, beforeEach } from 'vitest';

const dispatch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/triggers/dispatcher', () => ({ dispatchDomainEvent: (...a: any[]) => dispatch(...a) }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

import { notifySplitReview } from '@/lib/split/notify';
import { DEFAULT_TEMPLATES } from '@/lib/email-service';

const CASE = { cotacaoId: 'cot-1', asaasPaymentId: 'pay_1', reason: 'split_recusado', error: 'Wallet [x] inexistente.' };

beforeEach(() => {
  dispatch.mockReset();
  dispatch.mockResolvedValue({ emailsSent: 2, errors: [] });
});

describe('notifySplitReview (via Gatilhos & Fluxos)', () => {
  it('dispara o evento SPLIT_EM_REVISAO com cotação e dados do caso', async () => {
    await notifySplitReview(CASE);
    expect(dispatch).toHaveBeenCalledTimes(1);
    const [evt, ctx] = dispatch.mock.calls[0];
    expect(evt).toBe('SPLIT_EM_REVISAO');
    expect(ctx.cotacao.id).toBe('cot-1');
    expect(ctx.dados).toMatchObject({ split_cobranca_id: 'pay_1', split_motivo: 'split_recusado', split_detalhe: 'Wallet [x] inexistente.' });
    expect(String(ctx.dados.split_link)).toContain('/admin/split');
  });

  it('campos ausentes viram traço, nunca undefined', async () => {
    await notifySplitReview({ cotacaoId: 'c2' });
    const ctx = dispatch.mock.calls[0][1];
    expect(ctx.dados.split_cobranca_id).toBe('—');
    expect(ctx.dados.split_motivo).toBe('—');
    expect(ctx.dados.split_detalhe).toBe('—');
  });

  it('sem cotação, a referência do assunto é a cobrança', async () => {
    await notifySplitReview({ cotacaoId: null, asaasPaymentId: 'pay_9', reason: 'x' });
    const ctx = dispatch.mock.calls[0][1];
    expect(ctx.dados.split_referencia).toBe('cobrança pay_9');
    await notifySplitReview(CASE);
    expect(dispatch.mock.calls[1][1].dados.split_referencia).toBe('cotação cot-1');
  });

  it('falha do dispatcher nunca lança', async () => {
    dispatch.mockRejectedValue(new Error('smtp fora'));
    await expect(notifySplitReview(CASE)).resolves.toBeUndefined();
  });

  it('existe o template padrão split_em_revisao com as variáveis usadas', () => {
    const t = DEFAULT_TEMPLATES.find((x) => x.code === 'split_em_revisao');
    expect(t).toBeTruthy();
    for (const v of ['split_referencia', 'split_cobranca_id', 'split_motivo', 'split_detalhe', 'split_link']) {
      expect(t!.body_html).toContain(`{{${v}`);
    }
  });
});
