import { getPartnerAccessContext, verifyPartnerAuth, unauthorized } from '@/lib/auth';
import { logger } from '@/lib/logger';
import { sql } from '@/lib/pg';
import { ensureSchema } from '@/lib/schema';
import { canViewCommission } from '@/lib/commission-visibility';

export async function GET() {
  const user = await verifyPartnerAuth();
  if (!user) return unauthorized();
  const access = await getPartnerAccessContext(user);
  if (!access) return unauthorized();
  if (!canViewCommission(access)) return Response.json({ error: 'Acesso negado' }, { status: 403 });

  try {
    await ensureSchema();

    const comissoes = access.isCorretoraUser
      ? await sql`
          SELECT
            cm.id,
            cm.amount,
            cm.rate,
            cm.status,
            cm.reference_month,
            cm.payment_date,
            cm.notes,
            cm.created_at,
            s.policy_number,
            p.name AS product_name,
            c.client_name
          FROM commissions cm
          JOIN sales s ON s.id = cm.sale_id
          JOIN products p ON p.id = s.product_id
          JOIN cotacoes c ON c.id = s.cotacao_id
          WHERE (cm.corretora_id = ${access.corretoraId} OR cm.partner_id IN (SELECT id FROM partners WHERE corretora_id = ${access.corretoraId}))
          ORDER BY cm.created_at DESC
          LIMIT 100
        `
      : access.visibleUserIds === null
        ? await sql`
            SELECT
              cm.id,
              cm.amount,
              cm.rate,
              cm.status,
              cm.reference_month,
              cm.payment_date,
              cm.notes,
              cm.created_at,
              s.policy_number,
              p.name AS product_name,
              c.client_name
            FROM commissions cm
            JOIN sales s ON s.id = cm.sale_id
            JOIN products p ON p.id = s.product_id
            JOIN cotacoes c ON c.id = s.cotacao_id
            WHERE cm.partner_id = ${access.partnerId}
            ORDER BY cm.created_at DESC
            LIMIT 100
          `
    : access.visibleUserIds.length === 0
      ? []
      : await sql`
          SELECT
            cm.id,
            cm.amount,
            cm.rate,
            cm.status,
            cm.reference_month,
            cm.payment_date,
            cm.notes,
            cm.created_at,
            s.policy_number,
            p.name AS product_name,
            c.client_name
          FROM commissions cm
          JOIN sales s ON s.id = cm.sale_id
          JOIN products p ON p.id = s.product_id
          JOIN cotacoes c ON c.id = s.cotacao_id
          WHERE cm.partner_id = ${access.partnerId}
            AND c.partner_user_id IN ${sql(access.visibleUserIds)}
          ORDER BY cm.created_at DESC
          LIMIT 100
        `;

    return Response.json({ comissoes });
  } catch (err) {
    logger.error({ err, partnerId: user.partnerId }, 'commissions.list.failed');
    return Response.json({ error: 'Erro interno' }, { status: 500 });
  }
}
