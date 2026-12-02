import { describe, it, expect } from 'vitest';
import { temPesquisaDeCliente } from '@/lib/clientes-pesquisa';

describe('temPesquisaDeCliente', () => {
  it('não libera a lista sem pesquisa', () => {
    expect(temPesquisaDeCliente({})).toBe(false);
    expect(temPesquisaDeCliente({ q: 'an', page: '2', sort: 'full_name', periodPreset: 'all', quotesFilter: 'all' })).toBe(false);
  });
  it('libera com texto de 3 caracteres ou filtro', () => {
    expect(temPesquisaDeCliente({ q: 'ana' })).toBe(true);
    expect(temPesquisaDeCliente({ paymentStatus: 'overdue' })).toBe(true);
  });
});
