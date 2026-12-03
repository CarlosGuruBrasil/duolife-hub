// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect } from 'vitest';
import { FechaMenusFora } from '@/components/common/FechaMenusFora';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('FechaMenusFora', () => {
  it('fecha ao clicar fora ou com Esc e mantém aberto no clique de dentro', () => {
    const host = document.createElement('div');
    document.body.innerHTML = '<details class="mais"><summary>m</summary><button id="dentro">a</button></details><p id="fora">x</p>';
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => root.render(<FechaMenusFora />));
    const menu = document.querySelector('details')!;
    const clicar = (id: string) => document.getElementById(id)!.dispatchEvent(new Event('pointerdown', { bubbles: true }));

    menu.open = true;
    clicar('dentro');
    expect(menu.open).toBe(true);
    clicar('fora');
    expect(menu.open).toBe(false);

    menu.open = true;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(menu.open).toBe(false);
    act(() => root.unmount());
  });
});
