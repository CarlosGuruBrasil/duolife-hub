import { sql } from '@/lib/pg';
import { logger } from '@/lib/logger';
import { getSystemSetting } from '@/lib/system-settings';
import { loadPublishedPriceTable } from '@/lib/price-table-runtime';

export const MSG_CORRETORA_SEM_CARTEIRA =
  'Esta corretora ainda não tem a carteira Asaas cadastrada e não pode comercializar. Cadastre o walletId no cadastro da corretora.';
export const MSG_PARCEIRO_SEM_CARTEIRA =
  'Este parceiro ainda não tem a carteira Asaas cadastrada e não pode comercializar. Cadastre o walletId no cadastro do parceiro.';

type Result = { ok: true } | { ok: false; error: string };

/**
 * Porta de venda: com "exigir carteira" ligado, corretora/parceiro sem walletId não vendem produtos
 * cuja tabela vigente tem split ligado com destino na corretora/parceiro da venda.
 * Desligado ⇒ não consulta o banco. Erro de consulta nunca derruba a venda (a trava só vale quando conseguimos verificar).
 */
export async function assertVendaApta(i: {
  productId: string;
  corretoraId: string | null;
  partnerId: string | null;
}): Promise<Result> {
  if (String(await getSystemSetting('split_obrigatorio', 'false')).trim().toLowerCase() !== 'true') return { ok: true };
  if (!i.corretoraId && !i.partnerId) return { ok: true };
  try {
    const table = await loadPublishedPriceTable(i.productId);
    if (!table) return { ok: true };
    const cfg = await sql<{ enabled: boolean }[]>`SELECT enabled FROM split_table_config WHERE price_table_id = ${table.id}`;
    if (cfg[0]?.enabled !== true) return { ok: true };
    const routes = await sql<{ destination_kind: string }[]>`
      SELECT destination_kind FROM split_party_routes WHERE price_table_id = ${table.id}
    `;
    const needsCorretora = routes.some((r) => r.destination_kind === 'sale_corretora');
    const needsPartner = routes.some((r) => r.destination_kind === 'sale_partner');

    let partner: { asaas_wallet_id: string | null; corretora_id: string | null } | null = null;
    if (i.partnerId && (needsPartner || (needsCorretora && !i.corretoraId))) {
      const p = await sql<{ asaas_wallet_id: string | null; corretora_id: string | null }[]>`
        SELECT asaas_wallet_id, corretora_id FROM partners WHERE id = ${i.partnerId}
      `;
      partner = p[0] ?? null;
    }

    if (needsCorretora) {
      const corretoraId = i.corretoraId || partner?.corretora_id || null;
      if (corretoraId) {
        const c = await sql<{ asaas_wallet_id: string | null }[]>`SELECT asaas_wallet_id FROM corretoras WHERE id = ${corretoraId}`;
        if (!c[0]?.asaas_wallet_id) return { ok: false, error: MSG_CORRETORA_SEM_CARTEIRA };
      }
    }
    if (needsPartner && i.partnerId && !partner?.asaas_wallet_id) {
      return { ok: false, error: MSG_PARCEIRO_SEM_CARTEIRA };
    }
    return { ok: true };
  } catch (err) {
    logger.warn({ err, productId: i.productId }, 'split.gate.consulta_falhou');
    return { ok: true };
  }
}
