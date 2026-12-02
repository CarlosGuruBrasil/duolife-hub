import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/pg', () => {
  const sqlMock: any = vi.fn();
  sqlMock.json = vi.fn((val) => val);
  return { sql: sqlMock };
});

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('@/lib/email-service', () => ({
  sendTemplatedEmail: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock('@/lib/email-whitelabel', () => ({
  resolveWhiteLabelForContext: vi.fn().mockResolvedValue({ whiteLabel: {} }),
  buildEmailWhiteLabelVariables: vi.fn().mockReturnValue({}),
}));

import { sql } from '@/lib/pg';
import { sendTemplatedEmail } from '@/lib/email-service';
import { dispatchDomainEvent } from '@/lib/triggers/dispatcher';
import type { TriggerEvaluationContext } from '@/lib/triggers/types';

const triggerFaturaAVencer = [
  {
    id: 'trig-fav',
    code: 'trigger_fatura_a_vencer',
    name: 'Fatura a vencer',
    description: null,
    event_type: 'FATURA_A_VENCER',
    is_active: true,
    tree_definition: {
      nos: [
        {
          id: 'root',
          tipo: 'GATILHO',
          titulo: 'Raiz',
          parentId: null,
          ativo: true,
          configuracao: { gatilho_codigo: 'FATURA_A_VENCER' },
        },
        {
          id: 'email',
          tipo: 'ACAO_EMAIL',
          titulo: 'Avisar',
          parentId: 'root',
          ativo: true,
          configuracao: {
            template_id: 'fatura_a_vencer',
            destinatarios: [
              { destinatario_tipo: 'CLIENTE' },
              { destinatario_tipo: 'VENDEDOR' },
              { destinatario_tipo: 'PARCEIRO' },
            ],
          },
        },
      ],
    },
  },
];

const baseContext: TriggerEvaluationContext = {
  eventType: 'FATURA_A_VENCER',
  contextId: 'cot-1',
  cliente: { nome: 'Cliente', email: 'cliente@example.com' },
  parceiro: { id: 'p-1', nome: 'Vendedor', email: 'vendedor@example.com' },
};

describe('dispatchDomainEvent — suprimirDestinatarios', () => {
  const mockSql = sql as any;
  const mockSend = sendTemplatedEmail as any;

  beforeEach(() => {
    vi.clearAllMocks();
    mockSql.mockResolvedValue([]);
    mockSql.mockResolvedValueOnce(triggerFaturaAVencer);
  });

  it('sem supressão envia para cliente e equipe', async () => {
    await dispatchDomainEvent('FATURA_A_VENCER', baseContext);
    const recipients = mockSend.mock.calls.map((c: any[]) => c[0].to);
    expect(recipients).toContain('cliente@example.com');
    expect(recipients).toContain('vendedor@example.com');
  });

  it('com VENDEDOR/PARCEIRO suprimidos envia apenas para o cliente', async () => {
    await dispatchDomainEvent('FATURA_A_VENCER', {
      ...baseContext,
      vendedor: { nome: 'Outro', email: 'outro-vendedor@example.com' },
      suprimirDestinatarios: ['VENDEDOR', 'PARCEIRO'],
    });
    const recipients = mockSend.mock.calls.map((c: any[]) => c[0].to);
    expect(recipients).toEqual(['cliente@example.com']);
  });
});
