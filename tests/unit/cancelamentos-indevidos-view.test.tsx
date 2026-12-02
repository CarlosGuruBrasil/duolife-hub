// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi } from 'vitest';
import { CanceladosIndevidosView } from '../../app/admin/cancelamentos-indevidos/_client';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('next/link', () => ({ default: ({ children, href }: any) => <a href={href}>{children}</a> }));

const item = {
  cotacaoId: 'abcdef12-0000', clienteNome: 'Cliente Teste', clienteCpfCnpj: '52998224725', policyNumber: null,
  isDaListaOficial: false, valorTotalContratado: 1596, totalParcelasContratadas: 2, totalPago: 798,
  parcelasPagasCount: 1, saldoFaltante: 798, qtdParcelasRestantes: 1, statusReativacao: 'pendente',
  parcelasPagas: [], datasProjetadasRestantes: [],
};
const kpis = { totalContratos: 1, totalValorContratado: 1596, totalValorPago: 798, totalSaldoFaltante: 798, totalReativados: 0, totalPendentes: 1 };

describe('Cancelamentos indevidos: reativar', () => {
  it('só gera cobrança depois da confirmação', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ({ ok: true, json: async () => ({ ok: true, kpis, items: [item] }) }) as any);
    const confirmSpy = vi.fn(() => false);
    vi.stubGlobal('confirm', confirmSpy);
    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => { root.render(<CanceladosIndevidosView user={{} as any} />); });

    const botao = () => Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Reativar')!;
    const posts = () => fetchSpy.mock.calls.filter(([url]) => String(url).endsWith('/reativar'));

    await act(async () => { botao().click(); });
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining('Cliente Teste'));
    expect(posts()).toHaveLength(0);

    confirmSpy.mockReturnValue(true);
    await act(async () => { botao().click(); });
    expect(posts()).toHaveLength(1);

    act(() => root.unmount());
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
});
