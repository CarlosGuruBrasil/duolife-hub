import { isPlatformAdmin, unauthorized, verifyAdminAuth } from '@/lib/auth';
import { logger } from '@/lib/logger';

type Admin = NonNullable<Awaited<ReturnType<typeof verifyAdminAuth>>>;

export const badRequest = (error: string, extra: Record<string, unknown> = {}) =>
  Response.json({ error, ...extra }, { status: 400 });

/** Leitura: qualquer usuário interno. Devolve o admin ou a resposta 401 pronta. */
export async function requireAdmin(): Promise<{ admin: Admin } | { response: Response }> {
  const admin = await verifyAdminAuth();
  if (!admin) return { response: unauthorized() };
  return { admin };
}

/** Alteração: só administrador da plataforma (mesma regra do cadastro de corretoras). */
export async function requirePlatformAdmin(): Promise<{ admin: Admin } | { response: Response }> {
  const r = await requireAdmin();
  if ('response' in r) return r;
  if (!isPlatformAdmin(r.admin)) {
    return { response: Response.json({ error: 'Apenas administradores podem alterar o split' }, { status: 403 }) };
  }
  return r;
}

export const actorOf = (admin: Admin) => admin.email || admin.name || admin.userId;

export function serverError(err: unknown, where: string) {
  logger.error({ err }, `admin.split.${where}`);
  return Response.json({ error: 'Erro interno' }, { status: 500 });
}

export async function readJson(req: Request): Promise<Record<string, any>> {
  const body = await req.json().catch(() => ({}));
  return body && typeof body === 'object' ? (body as Record<string, any>) : {};
}
