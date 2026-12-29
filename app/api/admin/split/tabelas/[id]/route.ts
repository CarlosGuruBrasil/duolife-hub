import { NextRequest } from 'next/server';
import { ensureSchema } from '@/lib/schema';
import {
  checkSplitReadiness,
  copySplitConfig,
  getTableSplitConfig,
  saveTableSplitRoutes,
  setTableSplitEnabled,
  type PartyRoute,
} from '@/lib/split/routes';
import { actorOf, badRequest, readJson, requireAdmin, requirePlatformAdmin, serverError } from '@/lib/split/admin-http';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const a = await requireAdmin();
  if ('response' in a) return a.response;
  try {
    await ensureSchema();
    const { id } = await params;
    const [config, readiness] = await Promise.all([getTableSplitConfig(id), checkSplitReadiness(id)]);
    return Response.json({ ...config, ...readiness });
  } catch (err) {
    return serverError(err, 'tabelas.get');
  }
}

/** Salva os destinos de cada beneficiário desta tabela de preços (não toca em nenhuma outra). */
export async function PUT(req: NextRequest, { params }: Ctx) {
  const a = await requirePlatformAdmin();
  if ('response' in a) return a.response;
  try {
    await ensureSchema();
    const { id } = await params;
    const body = await readJson(req);
    if (!Array.isArray(body.routes)) return badRequest('Informe a lista de destinos (routes).');
    const routes: PartyRoute[] = body.routes.map((r: any) => ({
      partyCode: String(r?.partyCode ?? ''),
      kind: r?.kind,
      splitWalletId: r?.splitWalletId ? String(r.splitWalletId) : null,
    }));
    const r = await saveTableSplitRoutes(id, routes, actorOf(a.admin));
    if (!r.ok) return badRequest(r.error);
    return Response.json({ ok: true });
  } catch (err) {
    return serverError(err, 'tabelas.put');
  }
}

/** { enabled } liga/desliga só esta tabela; { copyFrom } copia as rotas de outra versão do mesmo produto. */
export async function POST(req: NextRequest, { params }: Ctx) {
  const a = await requirePlatformAdmin();
  if ('response' in a) return a.response;
  try {
    await ensureSchema();
    const { id } = await params;
    const body = await readJson(req);
    const actor = actorOf(a.admin);

    if (typeof body.copyFrom === 'string' && body.copyFrom) {
      const r = await copySplitConfig(body.copyFrom, id, actor);
      if (!r.ok) return badRequest(r.error);
      return Response.json({ ok: true, copied: r.copied });
    }
    if (typeof body.enabled === 'boolean') {
      const r = await setTableSplitEnabled(id, body.enabled, actor);
      if (!r.ok) {
        const readiness = await checkSplitReadiness(id);
        return badRequest(r.error, { issues: readiness.issues });
      }
      return Response.json({ ok: true, enabled: body.enabled });
    }
    return badRequest('Informe enabled (true/false) ou copyFrom (id de outra versão).');
  } catch (err) {
    return serverError(err, 'tabelas.post');
  }
}
