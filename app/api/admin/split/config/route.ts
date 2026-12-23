import { NextRequest } from 'next/server';
import { ensureSchema } from '@/lib/schema';
import { getSystemSetting, updateSystemSettings } from '@/lib/system-settings';
import { getSplitFeeConfig, getSplitWalletsEnvironment } from '@/lib/split/config';
import { actorOf, badRequest, readJson, requireAdmin, requirePlatformAdmin, serverError } from '@/lib/split/admin-http';

const FLAGS = ['split_enabled', 'split_obrigatorio'] as const;

export async function GET(_req: NextRequest) {
  const a = await requireAdmin();
  if ('response' in a) return a.response;
  try {
    await ensureSchema();
    const flag = async (k: string) => (String(await getSystemSetting(k, 'false')).trim().toLowerCase() === 'true' ? 'true' : 'false');
    return Response.json({
      split_enabled: await flag('split_enabled'),
      split_obrigatorio: await flag('split_obrigatorio'),
      split_fee_config: await getSplitFeeConfig(),
      wallets_environment: await getSplitWalletsEnvironment(),
    });
  } catch (err) {
    return serverError(err, 'config.get');
  }
}

export async function PUT(req: NextRequest) {
  const a = await requirePlatformAdmin();
  if ('response' in a) return a.response;
  try {
    await ensureSchema();
    const body = await readJson(req);
    const updates: Record<string, string> = {};
    for (const key of FLAGS) {
      if (body[key] === undefined) continue;
      const v = String(body[key]).trim().toLowerCase();
      if (v !== 'true' && v !== 'false') return badRequest(`${key} só aceita "true" ou "false".`);
      updates[key] = v;
    }
    if (body.split_fee_config !== undefined) {
      const raw = typeof body.split_fee_config === 'string' ? body.split_fee_config : JSON.stringify(body.split_fee_config);
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') throw new Error('formato');
      } catch {
        return badRequest('A taxa estimada precisa ser um JSON válido (ex.: {"BOLETO":{"fixed":3,"pct":0}}).');
      }
      updates.split_fee_config = raw;
    }
    if (Object.keys(updates).length === 0) return badRequest('Nada para atualizar.');
    await updateSystemSettings(updates, actorOf(a.admin));
    return Response.json({ ok: true });
  } catch (err) {
    return serverError(err, 'config.put');
  }
}
