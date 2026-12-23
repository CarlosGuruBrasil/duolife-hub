import { NextRequest } from 'next/server';
import { sql } from '@/lib/pg';
import { ensureSchema } from '@/lib/schema';
import { requireAdmin, serverError } from '@/lib/split/admin-http';

/** Corretoras/parceiros ativos sem carteira que alguma tabela com split ligado já exige. */
export async function GET(_req: NextRequest) {
  const a = await requireAdmin();
  if ('response' in a) return a.response;
  try {
    await ensureSchema();
    const [needs] = await sql<{ corretora: boolean; partner: boolean }[]>`
      SELECT
        EXISTS (SELECT 1 FROM split_party_routes r JOIN split_table_config c ON c.price_table_id = r.price_table_id AND c.enabled
                WHERE r.destination_kind = 'sale_corretora') AS corretora,
        EXISTS (SELECT 1 FROM split_party_routes r JOIN split_table_config c ON c.price_table_id = r.price_table_id AND c.enabled
                WHERE r.destination_kind = 'sale_partner') AS partner
    `;
    const corretoras = needs?.corretora
      ? await sql`SELECT id, COALESCE(nome_fantasia, razao_social) AS nome FROM corretoras WHERE status = 'active' AND asaas_wallet_id IS NULL ORDER BY nome`
      : [];
    const parceiros = needs?.partner
      ? await sql`SELECT id, COALESCE(nome_fantasia, razao_social) AS nome FROM partners WHERE status = 'active' AND asaas_wallet_id IS NULL ORDER BY nome`
      : [];
    return Response.json({ corretoras, parceiros });
  } catch (err) {
    return serverError(err, 'sem-carteira.get');
  }
}
