import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sqlMock = vi.fn();
vi.mock('@/lib/pg', () => ({ sql: (...args: unknown[]) => sqlMock(...args) }));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { notifyWorkSystemEvent } from '@/lib/worksystem-sync';

const fetchMock = vi.fn();
const row = {
  id: 'cot-1',
  partner_id: 'parceiro-fora-da-lista',
  corretora_id: 'corretora_net4life_001',
  client_name: 'Cliente Teste',
  client_cpf_cnpj: '000.000.000-00',
  client_data: JSON.stringify({ cidade: 'Curitiba' }),
  premio_calculado: 100,
  status: 'enviada',
};

// Linha parcial, como os webhooks ZapSign e Asaas entregam.
const partial = { id: 'cot-1', partner_id: 'parceiro-fora-da-lista', status: 'assinado' };

describe('notifyWorkSystemEvent', () => {
  beforeEach(() => {
    process.env.WORKSYSTEM_API_URL = 'https://worksystem.test';
    process.env.WORKSYSTEM_API_TOKEN = 'token-de-teste';
    sqlMock.mockReset();
    fetchMock.mockReset().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('completa a cotação pelo id antes de decidir e enviar', async () => {
    sqlMock.mockResolvedValue([row]);
    await notifyWorkSystemEvent({ event: 'contract_signed', cotacao: partial });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      cotacaoId: 'cot-1',
      clientName: 'Cliente Teste',
      clientCpfCnpj: '000.000.000-00',
      clientAddress: { cidade: 'Curitiba' },
      status: 'assinado',
    });
  });

  it('não envia cotação de outra corretora', async () => {
    sqlMock.mockResolvedValue([{ ...row, corretora_id: 'outra' }]);
    await notifyWorkSystemEvent({ event: 'contract_signed', cotacao: partial });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falha do banco não quebra o webhook', async () => {
    sqlMock.mockRejectedValue(new Error('db'));
    await expect(notifyWorkSystemEvent({ event: 'payment_confirmed', cotacao: partial })).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
