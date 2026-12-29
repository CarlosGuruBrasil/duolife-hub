import { sql } from '@/lib/pg';
import { asaasRequest } from '@/lib/asaas-client';
import { getAsaasConfig } from '@/lib/system-settings';
import { logger } from '@/lib/logger';
import { setSplitWalletsEnvironmentIfEmpty } from '@/lib/split/config';

export type WalletStatus = 'formato_ok' | 'subconta_verificada' | 'confirmada';
export interface WalletOwner {
  kind: 'split_wallet' | 'corretora' | 'partner';
  id: string | null;
}
export interface SplitWalletRow {
  id: string;
  label: string;
  wallet_id: string;
  status: WalletStatus;
  active: boolean;
  created_by: string | null;
  created_at: string;
}
type Result = { ok: true } | { ok: false; error: string };

const WALLET_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OWNER_LABEL: Record<WalletOwner['kind'], string> = {
  split_wallet: 'carteira cadastrada',
  corretora: 'corretora',
  partner: 'parceiro',
};

/** Formato UUID e não usada por outro dono (carteiras, corretoras, parceiros). */
export async function validateWalletId(walletId: string, owner: WalletOwner): Promise<Result> {
  const id = String(walletId ?? '').trim();
  if (!WALLET_UUID.test(id)) {
    return { ok: false, error: 'walletId inválido: use o identificador da carteira do Asaas (formato 8-4-4-4-12).' };
  }
  const rows = await sql<{ kind: WalletOwner['kind']; id: string; label: string | null }[]>`
    SELECT 'split_wallet' AS kind, id, label FROM split_wallets WHERE wallet_id = ${id}
    UNION ALL
    SELECT 'corretora' AS kind, id, COALESCE(nome_fantasia, razao_social, id) AS label FROM corretoras WHERE asaas_wallet_id = ${id}
    UNION ALL
    SELECT 'partner' AS kind, id, COALESCE(nome_fantasia, razao_social, id) AS label FROM partners WHERE asaas_wallet_id = ${id}
  `;
  // A mesma conta pode ser, ao mesmo tempo, uma corretora e um destino da lista de carteiras (ex.: Net4Life é
  // corretora e também recebe a ADM). Entre corretoras, parceiros e carteiras do mesmo tipo a carteira segue exclusiva.
  const mesmaContaCorretora = (a: WalletOwner['kind'], b: WalletOwner['kind']) =>
    (a === 'corretora' && b === 'split_wallet') || (a === 'split_wallet' && b === 'corretora');
  const other = rows.find(
    (r) =>
      !(r.kind === owner.kind && owner.id !== null && r.id === owner.id) &&
      !mesmaContaCorretora(owner.kind, r.kind)
  );
  if (other) {
    return { ok: false, error: `Esta carteira já é usada por ${OWNER_LABEL[other.kind]}: ${other.label ?? other.id}.` };
  }
  return { ok: true };
}

/**
 * Consulta as subcontas da conta autenticada filtrando pelo walletId (permissão SUB_ACCOUNT:READ).
 * Só enxerga subcontas da Duolife; carteira de conta externa volta como found:false (não invalida).
 */
export async function verifySubaccountWallet(
  walletId: string
): Promise<{ found: true; name: string; status: string | null } | { found: false } | { error: string }> {
  try {
    const res = await asaasRequest<{ data?: Array<{ walletId?: string; name?: string; status?: string }> }>(
      `/accounts?walletId=${encodeURIComponent(walletId)}`
    );
    const match = (res?.data ?? []).find((a) => a.walletId === walletId);
    if (!match) return { found: false };
    return { found: true, name: match.name ?? 'subconta', status: match.status ?? null };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

const NOTE_EXTERNAL =
  'Não foi possível verificar junto ao Asaas (conta externa): será confirmada na primeira cobrança aceita.';

/** Validação completa ao cadastrar: formato/unicidade + verificação de subconta da Duolife. Nunca bloqueia por falha de rede. */
export async function validateAndMarkWallet(
  walletId: string,
  owner: WalletOwner
): Promise<{ ok: true; status: 'formato_ok' | 'subconta_verificada'; note?: string } | { ok: false; error: string }> {
  const base = await validateWalletId(walletId, owner);
  if (!base.ok) return base;
  const id = walletId.trim();
  const check = await verifySubaccountWallet(id);
  if ('found' in check && check.found) {
    return { ok: true, status: 'subconta_verificada', note: `Subconta da Duolife encontrada: ${check.name}.` };
  }
  if ('error' in check) logger.warn({ error: check.error }, 'split.wallets.verify_failed');
  return { ok: true, status: 'formato_ok', note: NOTE_EXTERNAL };
}

export async function createSplitWallet(i: {
  label: string;
  walletId: string;
  createdBy: string;
}): Promise<{ ok: true; id: string; status: 'formato_ok' | 'subconta_verificada'; note?: string } | { ok: false; error: string }> {
  const label = String(i.label ?? '').trim();
  if (!label) return { ok: false, error: 'Informe o nome da carteira.' };
  const walletId = String(i.walletId ?? '').trim();
  const v = await validateAndMarkWallet(walletId, { kind: 'split_wallet', id: null });
  if (!v.ok) return v;
  try {
    const rows = await sql<{ id: string }[]>`
      INSERT INTO split_wallets (label, wallet_id, status, created_by)
      VALUES (${label}, ${walletId}, ${v.status}, ${i.createdBy})
      RETURNING id
    `;
    const { isSandbox } = await getAsaasConfig();
    await setSplitWalletsEnvironmentIfEmpty(isSandbox ? 'sandbox' : 'production');
    return { ok: true, id: rows[0].id, status: v.status, note: v.note };
  } catch (err) {
    logger.error({ err }, 'split.wallets.create_failed');
    return { ok: false, error: 'Não foi possível salvar a carteira (já cadastrada?).' };
  }
}

export async function listSplitWallets(): Promise<SplitWalletRow[]> {
  return sql<SplitWalletRow[]>`
    SELECT id, label, wallet_id, status, active, created_by, created_at
    FROM split_wallets ORDER BY label
  `;
}

export async function deactivateSplitWallet(id: string): Promise<Result> {
  const used = await sql`SELECT 1 FROM split_party_routes WHERE split_wallet_id = ${id} LIMIT 1`;
  if (used.length > 0) {
    return { ok: false, error: 'Esta carteira ainda é usada por uma configuração de tabela de preços. Troque o destino antes de desativar.' };
  }
  await sql`UPDATE split_wallets SET active = ${false} WHERE id = ${id}`;
  return { ok: true };
}

/** O walletId não muda: para trocar, cadastre outra carteira. */
export async function updateSplitWallet(id: string, patch: { label?: string; active?: boolean }): Promise<Result> {
  if (patch.active === false) {
    const r = await deactivateSplitWallet(id);
    if (!r.ok) return r;
  } else if (patch.active === true) {
    await sql`UPDATE split_wallets SET active = ${true} WHERE id = ${id}`;
  }
  if (patch.label !== undefined) {
    const label = patch.label.trim();
    if (!label) return { ok: false, error: 'Informe o nome da carteira.' };
    await sql`UPDATE split_wallets SET label = ${label} WHERE id = ${id}`;
  }
  return { ok: true };
}

/** Primeira cobrança aceita com split: carteiras passam a "confirmada". Nunca rebaixa nem toca em confirmadas. */
export async function markWalletsConfirmed(walletIds: string[]): Promise<void> {
  for (const w of walletIds) {
    await sql`UPDATE split_wallets SET status = 'confirmada' WHERE wallet_id = ${w} AND status IN ('formato_ok', 'subconta_verificada')`;
    await sql`UPDATE corretoras SET asaas_wallet_status = 'confirmada' WHERE asaas_wallet_id = ${w} AND asaas_wallet_status IN ('formato_ok', 'subconta_verificada')`;
    await sql`UPDATE partners SET asaas_wallet_status = 'confirmada' WHERE asaas_wallet_id = ${w} AND asaas_wallet_status IN ('formato_ok', 'subconta_verificada')`;
  }
}
