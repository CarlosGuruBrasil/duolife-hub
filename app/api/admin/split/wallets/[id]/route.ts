import { NextRequest } from 'next/server';
import { ensureSchema } from '@/lib/schema';
import { updateSplitWallet } from '@/lib/split/wallets';
import { badRequest, readJson, requirePlatformAdmin, serverError } from '@/lib/split/admin-http';

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const a = await requirePlatformAdmin();
  if ('response' in a) return a.response;
  try {
    await ensureSchema();
    const { id } = await params;
    const body = await readJson(req);
    const patch: { label?: string; active?: boolean } = {};
    if (body.label !== undefined) patch.label = String(body.label);
    if (body.active !== undefined) patch.active = Boolean(body.active);
    const r = await updateSplitWallet(id, patch);
    if (!r.ok) return badRequest(r.error);
    return Response.json({ ok: true });
  } catch (err) {
    return serverError(err, 'wallets.patch');
  }
}
