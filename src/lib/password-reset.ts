import crypto from 'crypto';
import { sql } from '@/lib/pg';
import { dispatchDomainEvent } from '@/lib/triggers/dispatcher';
import { logger } from '@/lib/logger';

type ResetUserType = 'partner' | 'admin' | 'corretora';
type ResetMailPurpose = 'reset' | 'invite';

interface IssueResetOptions {
  userId: string;
  userType: ResetUserType;
  email: string;
  userName: string;
  /** @deprecated não utilizado; a URL base vem de NEXT_PUBLIC_APP_URL */
  origin?: string | null;
  /** Parceiro ao qual o usuário pertence, para aplicar White-Label no e-mail */
  partnerId?: string | null;
  purpose?: ResetMailPurpose;
}

function buildResetUrl(rawToken: string) {
  const baseOrigin = (process.env.NEXT_PUBLIC_APP_URL || 'https://duolife.com.br').replace(/\/$/, '');
  return `${baseOrigin}/login/redefinir-senha?token=${rawToken}`;
}

/** Convites ficam válidos por mais tempo que a recuperação: o usuário pode não abrir o e-mail na hora. */
const RESET_TTL_HOURS = 1;
const INVITE_TTL_HOURS = 72;

export class PasswordEmailNotSentError extends Error {
  constructor(
    public readonly eventType: string,
    public readonly details: string[] = []
  ) {
    super(
      `Nenhum e-mail foi enviado para o evento ${eventType}. ` +
        'Verifique se existe um gatilho ativo com ação de e-mail em Gatilhos & Fluxos.' +
        (details.length > 0 ? ` Detalhes: ${details.join('; ')}` : '')
    );
    this.name = 'PasswordEmailNotSentError';
  }
}

/**
 * Gera um token de redefinição/criação de senha e dispara o e-mail pelo motor de Gatilhos & Fluxos.
 * - purpose 'reset'  → evento RECUPERAR_SENHA (template padrão recuperacao_senha)
 * - purpose 'invite' → evento CONVITE_ACESSO  (template padrão convite_acesso)
 * Não há envio direto: se nenhum gatilho enviar o e-mail, lança PasswordEmailNotSentError.
 */
export async function issuePasswordResetEmail({
  userId,
  userType,
  email,
  userName,
  partnerId,
  purpose = 'reset',
}: IssueResetOptions) {
  const isInvite = purpose === 'invite';
  const ttlHours = isInvite ? INVITE_TTL_HOURS : RESET_TTL_HOURS;
  const tempoExpiracao = ttlHours === 1 ? '1 hora' : `${ttlHours} horas`;
  const eventType = isInvite ? 'CONVITE_ACESSO' : 'RECUPERAR_SENHA';

  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

  const expiresAt = new Date();
  expiresAt.setHours(expiresAt.getHours() + ttlHours);

  await sql`
    INSERT INTO password_reset_tokens (user_id, user_type, token_hash, expires_at)
    VALUES (${userId}, ${userType}, ${tokenHash}, ${expiresAt.toISOString()})
  `;

  const resetUrl = buildResetUrl(rawToken);

  const triggerResult = await dispatchDomainEvent(eventType, {
    eventType,
    contextId: userId,
    usuario: {
      id: userId,
      nome: userName,
      email,
      tipo: userType,
    },
    cliente: {
      nome: userName,
      email,
    },
    // Permite ao dispatcher aplicar o White-Label do parceiro no convite
    parceiro: partnerId ? { id: partnerId } : undefined,
    dados: {
      link_reset: resetUrl,
      reset_url: resetUrl,
      tempo_expiracao: tempoExpiracao,
      proposito: purpose,
      is_invite: isInvite,
    },
  });

  if (triggerResult.emailsSent === 0) {
    logger.error({ userId, userType, eventType, errors: triggerResult.errors }, 'password_reset.email_not_sent');
    throw new PasswordEmailNotSentError(eventType, triggerResult.errors);
  }

  return { resetUrl, expiresAt };
}
