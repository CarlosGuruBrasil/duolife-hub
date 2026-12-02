import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockSql, mockDispatch } = vi.hoisted(() => {
  const sqlFn: any = vi.fn().mockResolvedValue([]);
  sqlFn.json = (v: any) => v;
  return { mockSql: sqlFn, mockDispatch: vi.fn() };
});

vi.mock('@/lib/pg', () => ({ sql: mockSql }));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/triggers/dispatcher', () => ({ dispatchDomainEvent: mockDispatch }));
// Garante que não exista nenhum caminho de envio direto
vi.mock('@/lib/mailer', () => ({ sendMail: vi.fn(() => { throw new Error('envio direto proibido'); }) }));
vi.mock('@/lib/email-service', () => ({ sendTemplatedEmail: vi.fn(() => { throw new Error('envio direto proibido'); }) }));

import { issuePasswordResetEmail, PasswordEmailNotSentError } from '@/lib/password-reset';

const ok = { eventType: 'X', evaluatedTriggersCount: 1, actionsExecutedCount: 1, emailsSent: 1, emailLogIds: ['log-1'], errors: [] };
const none = { eventType: 'X', evaluatedTriggersCount: 0, actionsExecutedCount: 0, emailsSent: 0, emailLogIds: [], errors: [] };

describe('issuePasswordResetEmail — envio exclusivo por Gatilhos & Fluxos', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSql.mockResolvedValue([]);
  });

  it('recuperação dispara RECUPERAR_SENHA com link válido por 1 hora', async () => {
    mockDispatch.mockResolvedValueOnce(ok);

    const { resetUrl, expiresAt } = await issuePasswordResetEmail({
      userId: 'u1', userType: 'partner', email: 'a@b.com', userName: 'Ana',
    });

    expect(mockDispatch).toHaveBeenCalledWith('RECUPERAR_SENHA', expect.objectContaining({
      cliente: { nome: 'Ana', email: 'a@b.com' },
      dados: expect.objectContaining({ link_reset: resetUrl, tempo_expiracao: '1 hora', is_invite: false }),
    }));
    const hours = (expiresAt.getTime() - Date.now()) / 36e5;
    expect(hours).toBeGreaterThan(0.9);
    expect(hours).toBeLessThan(1.1);
  });

  it('convite dispara CONVITE_ACESSO, aplica parceiro para White-Label e vale 72 horas', async () => {
    mockDispatch.mockResolvedValueOnce(ok);

    const { expiresAt } = await issuePasswordResetEmail({
      userId: 'u2', userType: 'corretora', email: 'g@c.com', userName: 'Gestor', partnerId: 'p-9', purpose: 'invite',
    });

    expect(mockDispatch).toHaveBeenCalledWith('CONVITE_ACESSO', expect.objectContaining({
      eventType: 'CONVITE_ACESSO',
      parceiro: { id: 'p-9' },
      dados: expect.objectContaining({ tempo_expiracao: '72 horas', is_invite: true }),
    }));
    expect((expiresAt.getTime() - Date.now()) / 36e5).toBeGreaterThan(71);
  });

  it('lança PasswordEmailNotSentError quando nenhum gatilho envia e-mail (sem fallback direto)', async () => {
    mockDispatch.mockResolvedValueOnce(none);

    await expect(
      issuePasswordResetEmail({ userId: 'u3', userType: 'admin', email: 'x@y.com', userName: 'X' })
    ).rejects.toBeInstanceOf(PasswordEmailNotSentError);
  });

  it('inclui o erro do gatilho na mensagem quando o envio falha', async () => {
    mockDispatch.mockResolvedValueOnce({ ...none, evaluatedTriggersCount: 1, errors: ['SMTP fora do ar'] });

    await expect(
      issuePasswordResetEmail({ userId: 'u4', userType: 'partner', email: 'x@y.com', userName: 'X', purpose: 'invite' })
    ).rejects.toThrow(/CONVITE_ACESSO.*SMTP fora do ar/);
  });
});
