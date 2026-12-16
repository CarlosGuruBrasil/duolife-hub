import { describe, expect, it } from 'vitest';
import { linksDaCotacao } from '@/lib/links-cotacao';

describe('linksDaCotacao', () => {
  it('devolve o contrato assinado e o boleto', () => {
    expect(linksDaCotacao({ contratoPdf: 'https://exemplo.test/c.pdf', linkBoleto: 'https://exemplo.test/b' }))
      .toEqual({ contrato: 'https://exemplo.test/c.pdf', boleto: 'https://exemplo.test/b' });
  });
  it('aceita client_data em texto e os outros nomes do contrato', () => {
    expect(linksDaCotacao(JSON.stringify({ signedFileUrl: 'https://exemplo.test/s.pdf' })).contrato).toBe('https://exemplo.test/s.pdf');
  });
  it('ignora página de verificação, endereço inseguro e dados vazios', () => {
    expect(linksDaCotacao({ linkContrato: 'https://exemplo.test/verificar/1', linkBoleto: 'javascript:alert(1)' })).toEqual({ contrato: '', boleto: '' });
    expect(linksDaCotacao(null)).toEqual({ contrato: '', boleto: '' });
    expect(linksDaCotacao('não é json')).toEqual({ contrato: '', boleto: '' });
  });
});
