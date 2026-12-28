import { sql } from '@/lib/pg';
import { logger } from '@/lib/logger';
import { getAsaasConfig } from '@/lib/system-settings';
import { loadPriceTableById, priceFromTable } from '@/lib/price-table-runtime';
import { semJurosDoSnapshot, snapshotFromClientData } from '@/lib/pricing';
import { fromCents, toCents } from '@/lib/billing-v2/schedule';
import { computeSplit, type ResolvedDestination, type SplitDecision, type SplitEntry } from '@/lib/split/calc';
import { estimateAsaasFee, getSplitFeeConfig, getSplitWalletsEnvironment, isSplitEnabled } from '@/lib/split/config';
import { getTableSplitConfig, type PartyRoute } from '@/lib/split/routes';

export interface BuildSplitInput {
  cotacao: { id: string; product_id: string; corretora_id?: string | null; partner_id?: string | null };
  clientData: Record<string, any>;
  planCode: string | null;
  installments: number;
  chargeAmount: number;
  billingType: string;
  manualValue?: boolean;
}
export type BuildSplitResult =
  | { apply: true; split: SplitEntry[]; remainder: number }
  | { apply: false; reason: string };

interface WalletRow { id: string; wallet_id: string; active: boolean; label: string }

/** Resolve o destino de cada beneficiário. Carteira ausente vira walletId:null (computeSplit recusa o split inteiro). */
async function resolveDestinations(
  routes: PartyRoute[],
  wallets: WalletRow[],
  sale: { corretoraId?: string | null; partnerId?: string | null } | 'preview'
): Promise<Record<string, ResolvedDestination>> {
  let partnerRow: Promise<{ corretora_id: string | null; asaas_wallet_id: string | null } | null> | null = null;
  const loadPartner = () => {
    if (sale === 'preview' || !sale.partnerId) return Promise.resolve(null);
    partnerRow ??= sql<{ corretora_id: string | null; asaas_wallet_id: string | null }[]>`
      SELECT corretora_id, asaas_wallet_id FROM partners WHERE id = ${sale.partnerId}
    `.then((rows) => rows[0] ?? null);
    return partnerRow;
  };

  const out: Record<string, ResolvedDestination> = {};
  for (const r of routes) {
    if (r.kind === 'issuer') {
      out[r.partyCode] = { kind: 'issuer', walletId: null };
    } else if (r.kind === 'wallet') {
      const w = wallets.find((x) => x.id === r.splitWalletId && x.active);
      out[r.partyCode] = { kind: 'wallet', walletId: w?.wallet_id ?? null };
    } else if (sale === 'preview') {
      out[r.partyCode] = { kind: r.kind, walletId: `venda:${r.kind}` };
    } else if (r.kind === 'sale_corretora') {
      const corretoraId = sale.corretoraId || (await loadPartner())?.corretora_id || null;
      let walletId: string | null = null;
      if (corretoraId) {
        const rows = await sql<{ asaas_wallet_id: string | null }[]>`SELECT asaas_wallet_id FROM corretoras WHERE id = ${corretoraId}`;
        walletId = rows[0]?.asaas_wallet_id ?? null;
      }
      out[r.partyCode] = { kind: 'sale_corretora', walletId };
    } else {
      out[r.partyCode] = { kind: 'sale_partner', walletId: (await loadPartner())?.asaas_wallet_id ?? null };
    }
  }
  return out;
}

async function loadWallets(): Promise<WalletRow[]> {
  return sql<WalletRow[]>`SELECT id, wallet_id, active, label FROM split_wallets`;
}

/**
 * Decide o split de UMA cobrança. Nunca lança: qualquer falha vira { apply:false } e a cobrança sai como hoje.
 * Desligado ⇒ nenhuma consulta ao banco.
 */
export async function buildSplitForCharge(i: BuildSplitInput): Promise<BuildSplitResult> {
  try {
    if (!(await isSplitEnabled())) return { apply: false, reason: 'desligado' };

    const walletsEnv = await getSplitWalletsEnvironment();
    const current = (await getAsaasConfig()).isSandbox ? 'sandbox' : 'production';
    if (walletsEnv && walletsEnv !== current) return { apply: false, reason: 'ambiente_diferente' };

    if (i.manualValue) return { apply: false, reason: 'valor_manual' };
    const snapshot = snapshotFromClientData(i.clientData || {});
    if (!snapshot) return { apply: false, reason: 'sem_snapshot' };

    const cfg = await getTableSplitConfig(snapshot.priceTableId);
    if (!cfg.enabled) return { apply: false, reason: 'tabela_sem_split' };

    const table = await loadPriceTableById(snapshot.priceTableId);
    if (!table || !i.planCode) return { apply: false, reason: 'tabela_indisponivel' };
    let price: ReturnType<typeof priceFromTable>;
    try {
      const { semJuros } = semJurosDoSnapshot(snapshot, i.installments);
      price = priceFromTable(table, {
        planCode: i.planCode,
        installments: i.installments,
        discountPct: snapshot.descontoPercentual,
        semJuros,
      });
    } catch (err) {
      logger.warn({ err, cotacaoId: i.cotacao.id }, 'split.builder.preco_indisponivel');
      return { apply: false, reason: 'tabela_indisponivel' };
    }

    const destinations = await resolveDestinations(cfg.routes, await loadWallets(), {
      corretoraId: i.cotacao.corretora_id,
      partnerId: i.cotacao.partner_id,
    });
    const fee = estimateAsaasFee(await getSplitFeeConfig(), i.billingType, i.chargeAmount);
    const decision = computeSplit({
      distributionPerInstallment: price.distributionPerInstallment,
      installmentValue: price.installmentValue,
      chargeAmount: i.chargeAmount,
      destinations,
      estimatedFee: fee,
    });
    return decision;
  } catch (err) {
    logger.warn({ err, cotacaoId: i.cotacao?.id }, 'split.builder.erro_interno');
    return { apply: false, reason: 'erro_interno' };
  }
}

const PARTY_NAME: Record<string, string> = { kev: 'KEV', broker: 'Corretora', estipulante: 'Estipulante', adm: 'ADM' };

const DEST_LABEL: Record<string, string> = {
  issuer: 'Fica na conta da Duolife',
  sale_corretora: 'Corretora da venda',
  sale_partner: 'Parceiro da venda',
};

/** Simulador da tela: mostra o repasse de um plano/desconto/parcelas sem tocar em nenhuma cotação. */
export async function previewSplit(i: {
  priceTableId: string;
  planCode: string;
  discountPct: number;
  installments: number;
  semJuros: boolean;
  billingType: string;
  chargeAmount?: number;
}): Promise<{ decision: SplitDecision; lines: { partyCode: string; label: string; destination: string; amount: number }[] }> {
  const table = await loadPriceTableById(i.priceTableId);
  if (!table) throw new Error('Tabela de preços não encontrada.');
  const price = priceFromTable(table, {
    planCode: i.planCode,
    installments: i.installments,
    discountPct: i.discountPct,
    semJuros: i.semJuros,
  });
  const cfg = await getTableSplitConfig(i.priceTableId);
  const wallets = await loadWallets();
  const destinations = await resolveDestinations(cfg.routes, wallets, 'preview');
  const chargeAmount = i.chargeAmount ?? price.installmentValue;
  const decision = computeSplit({
    distributionPerInstallment: price.distributionPerInstallment,
    installmentValue: price.installmentValue,
    chargeAmount,
    destinations,
    estimatedFee: estimateAsaasFee(await getSplitFeeConfig(), i.billingType, chargeAmount),
  });

  const labels = new Map<string, string>((table.parties ?? []).map((p: any) => [p.party_code ?? p.partyCode, p.label]));
  const lines = Object.entries(price.distributionPerInstallment).map(([partyCode, dist]) => {
    const route = cfg.routes.find((r) => r.partyCode === partyCode);
    const wallet = route?.kind === 'wallet' ? wallets.find((w) => w.id === route.splitWalletId) : null;
    const destination = !route
      ? 'Sem destino configurado'
      : route.kind === 'wallet'
        ? (wallet?.label ?? 'Carteira não encontrada')
        : DEST_LABEL[route.kind];
    const cents = Math.round((toCents(dist) * toCents(chargeAmount)) / toCents(price.installmentValue));
    return { partyCode, label: labels.get(partyCode) || PARTY_NAME[partyCode] || partyCode, destination, amount: fromCents(cents) };
  });
  return { decision, lines };
}
