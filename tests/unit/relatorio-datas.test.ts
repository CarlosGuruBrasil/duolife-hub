import { describe, expect, it } from 'vitest';
import { gerarVendasCSV } from '../../src/lib/vendas-csv';

describe('relatório de vendas com datas filtradas', () => {
  it('acrescenta uma coluna nomeada para cada data filtrada', () => {
    const venda = { id: '1', client_name: 'Cliente', client_data: {}, data_pagamento: '2026-03-10' } as never;
    const [cabecalho, linha] = gerarVendasCSV([venda], {}, [{ titulo: 'Pagamento', chave: 'data_pagamento' }]).split('\r\n');
    expect(cabecalho.endsWith(';Renovação;Pagamento')).toBe(true);
    expect(linha.endsWith(';"10/03/2026"')).toBe(true);
  });
});
