import { getSystemSetting, updateSystemSettings } from '@/lib/system-settings';

/** Chave geral do split (freio de emergência). Qualquer erro de leitura ⇒ desligado. */
export async function isSplitEnabled(): Promise<boolean> {
  return readFlag('split_enabled');
}

/** "Exigir carteira para vender". Qualquer erro de leitura ⇒ desligado. */
export async function isSplitMandatory(): Promise<boolean> {
  return readFlag('split_obrigatorio');
}

async function readFlag(key: string): Promise<boolean> {
  try {
    const value = await getSystemSetting(key, 'false');
    return String(value).trim().toLowerCase() === 'true';
  } catch {
    return false;
  }
}

export type SplitEnvironment = 'production' | 'sandbox';

/** Ambiente das carteiras cadastradas (carteiras de sandbox e de produção são diferentes). */
export async function getSplitWalletsEnvironment(): Promise<SplitEnvironment | null> {
  try {
    const value = String(await getSystemSetting('split_wallets_environment', '')).trim();
    return value === 'production' || value === 'sandbox' ? value : null;
  } catch {
    return null;
  }
}

/** Grava o ambiente na primeira carteira cadastrada; depois nunca sobrescreve. */
export async function setSplitWalletsEnvironmentIfEmpty(env: SplitEnvironment): Promise<void> {
  if ((await getSplitWalletsEnvironment()) !== null) return;
  await updateSystemSettings({ split_wallets_environment: env }, 'split');
}

export type SplitFeeConfig = Record<'BOLETO' | 'PIX' | 'CREDIT_CARD' | 'UNDEFINED', { fixed: number; pct: number }>;

/** Taxas provisórias até o Carlos informar as do contrato. */
function defaultFeeConfig(): SplitFeeConfig {
  return {
    BOLETO: { fixed: 3, pct: 0 },
    PIX: { fixed: 2, pct: 0 },
    CREDIT_CARD: { fixed: 0.49, pct: 0.0499 },
    UNDEFINED: { fixed: 3, pct: 0 },
  };
}

export async function getSplitFeeConfig(): Promise<SplitFeeConfig> {
  const def = defaultFeeConfig();
  try {
    const raw = await getSystemSetting('split_fee_config', '');
    if (!raw) return def;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return def;
    for (const type of Object.keys(def) as (keyof SplitFeeConfig)[]) {
      const entry = parsed[type];
      if (entry && Number.isFinite(Number(entry.fixed)) && Number.isFinite(Number(entry.pct))) {
        def[type] = { fixed: Number(entry.fixed), pct: Number(entry.pct) };
      }
    }
    return def;
  } catch {
    return def;
  }
}

/** Taxa estimada do Asaas para a cobrança: fixo + valor × percentual, 2 casas. */
export function estimateAsaasFee(cfg: SplitFeeConfig, billingType: string, amount: number): number {
  const entry = (cfg as Record<string, { fixed: number; pct: number }>)[billingType] ?? cfg.UNDEFINED;
  return Math.round((entry.fixed + amount * entry.pct) * 100) / 100;
}
