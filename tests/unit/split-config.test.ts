import { describe, it, expect, beforeEach, vi } from 'vitest';

const settings: Record<string, string | Error> = {};
const updateSystemSettings = vi.fn(async (s: Record<string, string>) => {
  for (const [k, v] of Object.entries(s)) settings[k] = v;
});
vi.mock('@/lib/system-settings', () => ({
  getSystemSetting: vi.fn(async (key: string, fallback?: string) => {
    const v = settings[key];
    if (v instanceof Error) throw v;
    return v ?? fallback ?? '';
  }),
  updateSystemSettings: (...a: any[]) => (updateSystemSettings as any)(...a),
}));

import {
  isSplitEnabled,
  isSplitMandatory,
  getSplitWalletsEnvironment,
  setSplitWalletsEnvironmentIfEmpty,
  getSplitFeeConfig,
  estimateAsaasFee,
} from '@/lib/split/config';

beforeEach(() => {
  for (const k of Object.keys(settings)) delete settings[k];
  updateSystemSettings.mockClear();
});

describe('split config', () => {
  it('isSplitEnabled é false sem chave e true para " true "', async () => {
    expect(await isSplitEnabled()).toBe(false);
    settings.split_enabled = ' true ';
    expect(await isSplitEnabled()).toBe(true);
  });

  it('isSplitEnabled é false quando a leitura falha', async () => {
    settings.split_enabled = new Error('db fora');
    expect(await isSplitEnabled()).toBe(false);
  });

  it('isSplitMandatory é false sem chave e true para "TRUE"', async () => {
    expect(await isSplitMandatory()).toBe(false);
    settings.split_obrigatorio = 'TRUE';
    expect(await isSplitMandatory()).toBe(true);
  });

  it('getSplitWalletsEnvironment devolve null sem chave e o valor gravado', async () => {
    expect(await getSplitWalletsEnvironment()).toBeNull();
    settings.split_wallets_environment = 'sandbox';
    expect(await getSplitWalletsEnvironment()).toBe('sandbox');
    settings.split_wallets_environment = 'qualquer';
    expect(await getSplitWalletsEnvironment()).toBeNull();
  });

  it('setSplitWalletsEnvironmentIfEmpty grava só na primeira vez', async () => {
    await setSplitWalletsEnvironmentIfEmpty('sandbox');
    expect(settings.split_wallets_environment).toBe('sandbox');
    await setSplitWalletsEnvironmentIfEmpty('production');
    expect(settings.split_wallets_environment).toBe('sandbox');
    expect(updateSystemSettings).toHaveBeenCalledTimes(1);
  });

  it('getSplitFeeConfig devolve o default com JSON inválido ou ausente', async () => {
    const def = await getSplitFeeConfig();
    expect(def.BOLETO).toEqual({ fixed: 3, pct: 0 });
    expect(def.PIX).toEqual({ fixed: 2, pct: 0 });
    expect(def.UNDEFINED).toEqual(def.BOLETO);
    settings.split_fee_config = '{nao e json';
    expect((await getSplitFeeConfig()).BOLETO).toEqual({ fixed: 3, pct: 0 });
  });

  it('getSplitFeeConfig usa o JSON válido, completando tipos ausentes com o default', async () => {
    settings.split_fee_config = JSON.stringify({ BOLETO: { fixed: 1.99, pct: 0 } });
    const cfg = await getSplitFeeConfig();
    expect(cfg.BOLETO).toEqual({ fixed: 1.99, pct: 0 });
    expect(cfg.PIX).toEqual({ fixed: 2, pct: 0 });
  });

  it('estimateAsaasFee soma fixo e percentual com 2 casas', async () => {
    const cfg = await getSplitFeeConfig();
    expect(estimateAsaasFee(cfg, 'CREDIT_CARD', 100)).toBe(5.48);
    expect(estimateAsaasFee(cfg, 'BOLETO', 1200)).toBe(3);
    expect(estimateAsaasFee(cfg, 'TIPO_DESCONHECIDO', 50)).toBe(3);
  });
});
