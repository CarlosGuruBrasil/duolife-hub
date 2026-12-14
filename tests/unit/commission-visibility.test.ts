import { describe, it, expect } from 'vitest';
import { canViewCommission } from '@/lib/commission-visibility';

describe('canViewCommission', () => {
  it('usuário da corretora vê', () =>
    expect(canViewCommission({ isCorretoraUser: true, corretoraId: 'c1' })).toBe(true));
  it('corretor autônomo (sem corretora) vê', () =>
    expect(canViewCommission({ isCorretoraUser: false, corretoraId: null })).toBe(true));
  it('corretor dentro de corretora não vê', () =>
    expect(canViewCommission({ isCorretoraUser: false, corretoraId: 'c1' })).toBe(false));
  it('interno vê', () =>
    expect(canViewCommission({ isCorretoraUser: false, isInternal: true, corretoraId: 'c1' })).toBe(true));
});
