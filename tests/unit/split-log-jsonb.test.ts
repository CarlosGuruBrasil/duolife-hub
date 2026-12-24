import { describe, it, expect, vi } from 'vitest';

const calls = vi.hoisted(() => [] as { q: string; v: any[] }[]);
const { mockSql } = vi.hoisted(() => {
  const fn: any = vi.fn(async (strings: TemplateStringsArray, ...v: any[]) => {
    calls.push({ q: strings.join('?').replace(/\s+/g, ' ').trim(), v });
    return [{ n: 0 }];
  });
  fn.json = (x: unknown) => ({ __json: x });
  return { mockSql: fn };
});
vi.mock('@/lib/pg', () => ({ sql: mockSql }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

import { recordSplitLog } from '@/lib/split/log';
import { countOpenChargesWithWallet } from '@/lib/split/guards';

const SPLIT = [{ walletId: 'w-1', fixedValue: 10 }];

describe('split: jsonb gravado como lista, não como texto', () => {
  it('recordSplitLog grava o split via sql.json (não JSON.stringify)', async () => {
    calls.length = 0;
    await recordSplitLog({ cotacaoId: 'c1', billingRole: 'single', status: 'aplicado', split: SPLIT as any });
    const vals = calls[0].v;
    expect(vals.some((x) => typeof x === 'string' && x.startsWith('['))).toBe(false);
    expect(vals).toContainEqual({ __json: SPLIT });
  });

  it('countOpenChargesWithWallet compara com sql.json (não texto)', async () => {
    calls.length = 0;
    await countOpenChargesWithWallet('w-1');
    const vals = calls[0].v;
    expect(vals.some((x) => typeof x === 'string' && x.startsWith('['))).toBe(false);
    expect(vals).toContainEqual({ __json: [{ walletId: 'w-1' }] });
  });
});
