// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { generateDisplayCardSvg } from '@/lib/qr-code';

// O cartão é exibido com dangerouslySetInnerHTML: o que vale é o que o navegador monta a partir do texto.
describe('Cartão de divulgação no DOM', () => {
  const ataques = [
    '</text><img src=x onerror=alert(1)><text>',
    '<svg onload=alert(1)>',
    '"><script>alert(1)</script>',
    "'><iframe src=javascript:alert(1)>",
  ];

  it.each(ataques)('não cria elementos executáveis a partir de %s', async (ataque) => {
    const svg = await generateDisplayCardSvg({
      url: 'https://duolife.com.br/c/abc',
      companyName: ataque,
      companySlogan: ataque,
      companyPhone: ataque,
      companyEmail: ataque,
      label: ataque,
      sellerName: ataque,
    });
    const caixa = document.createElement('div');
    caixa.innerHTML = svg;
    expect(caixa.querySelectorAll('img, script, iframe, object, embed, foreignObject').length).toBe(0);
    const comHandler = [...caixa.querySelectorAll('*')].filter((el) => [...el.attributes].some((a) => /^on/i.test(a.name)));
    expect(comHandler.length).toBe(0);
    expect(caixa.textContent).toContain(ataque.slice(0, 8));
  });

  it('um texto comum continua aparecendo igual', async () => {
    const svg = await generateDisplayCardSvg({ url: 'https://duolife.com.br/c/abc', companyName: 'Silva & Souza Corretora', label: 'Plano "Ouro"' });
    const caixa = document.createElement('div');
    caixa.innerHTML = svg;
    expect(caixa.textContent).toContain('Silva & Souza Corretora');
    expect(caixa.textContent).toContain('Plano "Ouro"');
  });
});
