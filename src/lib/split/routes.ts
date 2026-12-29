import { sql } from '@/lib/pg';
import type { DestinationKind } from '@/lib/split/calc';

export interface PartyRoute {
  partyCode: string;
  kind: DestinationKind;
  splitWalletId: string | null;
}
type Ok = { ok: true } | { ok: false; error: string };
type TableStatus = 'draft' | 'published' | 'archived';

interface TableRow { id: string; product_id: string; version: number; status: TableStatus }
interface PartyRow { party_code: string; label: string; method: string }
interface Ctx {
  table: TableRow | null;
  parties: PartyRow[];
  routes: PartyRoute[];
  wallets: { id: string; active: boolean }[];
  enabled: boolean;
}

const KINDS: DestinationKind[] = ['issuer', 'wallet', 'sale_corretora', 'sale_partner'];

async function loadContext(priceTableId: string): Promise<Ctx> {
  const tables = await sql<TableRow[]>`SELECT id, product_id, version, status FROM price_tables WHERE id = ${priceTableId}`;
  const parties = await sql<PartyRow[]>`
    SELECT party_code, label, method FROM price_parties WHERE price_table_id = ${priceTableId} ORDER BY party_code
  `;
  const cfg = await sql<{ enabled: boolean }[]>`SELECT enabled FROM split_table_config WHERE price_table_id = ${priceTableId}`;
  const rows = await sql<{ party_code: string; destination_kind: DestinationKind; split_wallet_id: string | null }[]>`
    SELECT party_code, destination_kind, split_wallet_id FROM split_party_routes WHERE price_table_id = ${priceTableId}
  `;
  const wallets = await sql<{ id: string; active: boolean }[]>`SELECT id, active FROM split_wallets`;
  return {
    table: tables[0] ?? null,
    parties,
    routes: rows.map((r) => ({ partyCode: r.party_code, kind: r.destination_kind, splitWalletId: r.split_wallet_id })),
    wallets,
    enabled: cfg[0]?.enabled === true,
  };
}

function computeIssues(table: TableRow | null, parties: PartyRow[], routes: PartyRoute[], wallets: Ctx['wallets']): string[] {
  if (!table) return ['Tabela de preços não encontrada.'];
  const issues: string[] = [];
  if (table.status === 'archived' && routes.length === 0) issues.push('Tabela arquivada sem configuração de destinos.');
  for (const p of parties) {
    const route = routes.find((r) => r.partyCode === p.party_code);
    if (!route) {
      issues.push(`Beneficiário "${p.label}" sem destino configurado.`);
      continue;
    }
    if (route.kind === 'wallet') {
      const w = wallets.find((x) => x.id === route.splitWalletId);
      if (!w || !w.active) issues.push(`A carteira do beneficiário "${p.label}" está inativa ou não existe.`);
    }
  }
  return issues;
}

function validateRouteShape(routes: PartyRoute[], parties: PartyRow[], wallets: Ctx['wallets']): string | null {
  const seen = new Set<string>();
  for (const r of routes) {
    if (!KINDS.includes(r.kind)) return `Tipo de destino inválido para "${r.partyCode}".`;
    if (seen.has(r.partyCode)) return `Beneficiário "${r.partyCode}" repetido.`;
    seen.add(r.partyCode);
    if (!parties.some((p) => p.party_code === r.partyCode)) return `"${r.partyCode}" não é beneficiário desta tabela de preços.`;
    if (r.kind === 'wallet') {
      if (!r.splitWalletId) return `Escolha a carteira do beneficiário "${r.partyCode}".`;
      const w = wallets.find((x) => x.id === r.splitWalletId);
      if (!w || !w.active) return `A carteira escolhida para "${r.partyCode}" está inativa ou não existe.`;
    } else if (r.splitWalletId) {
      return `O destino de "${r.partyCode}" não usa carteira cadastrada.`;
    }
  }
  return null;
}

export async function getTableSplitConfig(priceTableId: string): Promise<{ enabled: boolean; routes: PartyRoute[] }> {
  const ctx = await loadContext(priceTableId);
  return { enabled: ctx.enabled, routes: ctx.routes };
}

export async function checkSplitReadiness(
  priceTableId: string
): Promise<{ ready: boolean; issues: string[]; parties: { code: string; label: string; method: string }[] }> {
  const ctx = await loadContext(priceTableId);
  const issues = computeIssues(ctx.table, ctx.parties, ctx.routes, ctx.wallets);
  return {
    ready: issues.length === 0,
    issues,
    parties: ctx.parties.map((p) => ({ code: p.party_code, label: p.label, method: p.method })),
  };
}

async function persistRoutes(priceTableId: string, routes: PartyRoute[], enabled: boolean, updatedBy: string) {
  await sql.begin(async (tx: any) => {
    await tx`DELETE FROM split_party_routes WHERE price_table_id = ${priceTableId}`;
    for (const r of routes) {
      await tx`
        INSERT INTO split_party_routes (price_table_id, party_code, destination_kind, split_wallet_id)
        VALUES (${priceTableId}, ${r.partyCode}, ${r.kind}, ${r.splitWalletId})
      `;
    }
    await tx`
      INSERT INTO split_table_config (price_table_id, enabled, updated_by)
      VALUES (${priceTableId}, ${enabled}, ${updatedBy})
      ON CONFLICT (price_table_id) DO UPDATE
      SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = NOW()
    `;
  });
}

async function saveWithContext(ctx: Ctx, priceTableId: string, routes: PartyRoute[], updatedBy: string): Promise<Ok> {
  if (!ctx.table) return { ok: false, error: 'Tabela de preços não encontrada.' };
  if (ctx.table.status === 'archived') {
    return { ok: false, error: 'Tabela arquivada: não é possível editar a configuração de destinos.' };
  }
  const shapeError = validateRouteShape(routes, ctx.parties, ctx.wallets);
  if (shapeError) return { ok: false, error: shapeError };
  if (ctx.enabled) {
    const issues = computeIssues(ctx.table, ctx.parties, routes, ctx.wallets);
    if (issues.length > 0) {
      return { ok: false, error: `Esta tabela está ligada e ficaria incompleta: ${issues.join(' ')} Desligue o split antes de editar.` };
    }
  }
  await persistRoutes(priceTableId, routes, ctx.enabled, updatedBy);
  return { ok: true };
}

export async function saveTableSplitRoutes(priceTableId: string, routes: PartyRoute[], updatedBy: string): Promise<Ok> {
  return saveWithContext(await loadContext(priceTableId), priceTableId, routes, updatedBy);
}

export async function setTableSplitEnabled(priceTableId: string, enabled: boolean, updatedBy: string): Promise<Ok> {
  const ctx = await loadContext(priceTableId);
  if (!ctx.table) return { ok: false, error: 'Tabela de preços não encontrada.' };
  if (enabled) {
    const issues = computeIssues(ctx.table, ctx.parties, ctx.routes, ctx.wallets);
    if (issues.length > 0) return { ok: false, error: `Não é possível ligar: ${issues.join(' ')}` };
  }
  await sql`
    INSERT INTO split_table_config (price_table_id, enabled, updated_by)
    VALUES (${priceTableId}, ${enabled}, ${updatedBy})
    ON CONFLICT (price_table_id) DO UPDATE
    SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = NOW()
  `;
  return { ok: true };
}

/** Copia só as rotas (nunca o "ligado") para outra versão do MESMO produto. */
export async function copySplitConfig(
  fromTableId: string,
  toTableId: string,
  updatedBy: string
): Promise<{ ok: true; copied: number } | { ok: false; error: string }> {
  const from = await loadContext(fromTableId);
  const to = await loadContext(toTableId);
  if (!from.table || !to.table) return { ok: false, error: 'Tabela de preços não encontrada.' };
  if (from.table.product_id !== to.table.product_id) {
    return { ok: false, error: 'Só é possível copiar entre versões do mesmo produto.' };
  }
  const routes = from.routes.filter((r) => to.parties.some((p) => p.party_code === r.partyCode));
  const saved = await saveWithContext(to, toTableId, routes, updatedBy);
  if (!saved.ok) return saved;
  return { ok: true, copied: routes.length };
}

export async function listProductsWithTables(): Promise<
  {
    productId: string;
    productName: string;
    tables: {
      priceTableId: string;
      version: number;
      status: TableStatus;
      enabled: boolean;
      ready: boolean;
      plans: { planCode: string; displayName: string }[];
    }[];
  }[]
> {
  const rows = await sql<
    { product_id: string; product_name: string; price_table_id: string; version: number; status: TableStatus; enabled: boolean }[]
  >`
    SELECT p.id AS product_id, p.name AS product_name, t.id AS price_table_id, t.version, t.status,
           COALESCE(c.enabled, false) AS enabled
    FROM price_tables t
    JOIN products p ON p.id = t.product_id
    LEFT JOIN split_table_config c ON c.price_table_id = t.id
    ORDER BY p.name, t.version DESC
  `;
  const out = new Map<string, { productId: string; productName: string; tables: any[] }>();
  for (const r of rows) {
    const readiness = await checkSplitReadiness(r.price_table_id);
    const plans = await sql<{ plan_code: string; display_name: string }[]>`
      SELECT plan_code, display_name FROM price_plans
      WHERE price_table_id = ${r.price_table_id} ORDER BY sort_order, plan_code`;
    let entry = out.get(r.product_id);
    if (!entry) {
      entry = { productId: r.product_id, productName: r.product_name, tables: [] };
      out.set(r.product_id, entry);
    }
    entry.tables.push({
      priceTableId: r.price_table_id,
      version: r.version,
      status: r.status,
      enabled: r.enabled === true,
      ready: readiness.ready,
      plans: plans.map((p) => ({ planCode: p.plan_code, displayName: p.display_name })),
    });
  }
  return [...out.values()];
}
