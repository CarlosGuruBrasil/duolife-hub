import { describe, it, expect } from 'vitest';
import { addDaysIso, resolveDataInicioVigencia } from '@/lib/format';

describe('addDaysIso', () => {
  it('soma 1 dia simples', () => expect(addDaysIso('2027-11-30', 1)).toBe('2027-12-01'));
  it('vira o ano', () => expect(addDaysIso('2026-12-31', 1)).toBe('2027-01-01'));
  it('bissexto', () => expect(addDaysIso('2028-02-28', 1)).toBe('2028-02-29'));
  it('não bissexto', () => expect(addDaysIso('2027-02-28', 1)).toBe('2027-03-01'));
  it('aceita timestamp ISO usando só a data', () => expect(addDaysIso('2027-11-30T03:00:00.000Z', 1)).toBe('2027-12-01'));
  it('inválido → null', () => {
    expect(addDaysIso('', 1)).toBeNull();
    expect(addDaysIso('30/11/2027', 1)).toBeNull();
    expect(addDaysIso(null, 1)).toBeNull();
  });
});

describe('resolveDataInicioVigencia', () => {
  const today = '2026-12-02';
  it('renovação usa vigência anterior + 1', () =>
    expect(resolveDataInicioVigencia({ isRenovacao: 'Sim', vigencia: '2027-11-30', dataInicioVigencia: '2026-12-02' }, today)).toBe('2027-12-01'));
  it('renovação sem vigência cai na data escolhida', () =>
    expect(resolveDataInicioVigencia({ isRenovacao: 'Sim', vigencia: '', dataInicioVigencia: '2026-12-10' }, today)).toBe('2026-12-10'));
  it('novo seguro usa a data escolhida', () =>
    expect(resolveDataInicioVigencia({ isRenovacao: 'Não', vigencia: '2027-11-30', dataInicioVigencia: '2026-12-10' }, today)).toBe('2026-12-10'));
  it('novo seguro sem data usa hoje', () =>
    expect(resolveDataInicioVigencia({ isRenovacao: 'Não', dataInicioVigencia: '' }, today)).toBe(today));
});
