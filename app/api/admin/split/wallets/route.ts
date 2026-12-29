import { NextRequest } from 'next/server';
import { ensureSchema } from '@/lib/schema';
import { createSplitWallet, listSplitWallets } from '@/lib/split/wallets';
import { actorOf, badRequest, readJson, requireAdmin, requirePlatformAdmin, serverError } from '@/lib/split/admin-http';

export async function GET(_req: NextRequest) {
  const a = await requireAdmin();
  if ('response' in a) return a.response;
  try {
    await ensureSchema();
    return Response.json({ wallets: await listSplitWallets() });
  } catch (err) {
    return serverError(err, 'wallets.get');
  }
}

export async function POST(req: NextRequest) {
  const a = await requirePlatformAdmin();
  if ('response' in a) return a.response;
  try {
    await ensureSchema();
    const body = await readJson(req);
    const r = await createSplitWallet({
      label: String(body.label ?? ''),
      walletId: String(body.walletId ?? ''),
      createdBy: actorOf(a.admin),
    });
    if (!r.ok) return badRequest(r.error);
    return Response.json({ id: r.id, status: r.status, note: r.note ?? null }, { status: 201 });
  } catch (err) {
    return serverError(err, 'wallets.post');
  }
}
