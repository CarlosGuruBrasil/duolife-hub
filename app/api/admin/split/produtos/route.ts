import { NextRequest } from 'next/server';
import { ensureSchema } from '@/lib/schema';
import { listProductsWithTables } from '@/lib/split/routes';
import { requireAdmin, serverError } from '@/lib/split/admin-http';

export async function GET(_req: NextRequest) {
  const a = await requireAdmin();
  if ('response' in a) return a.response;
  try {
    await ensureSchema();
    return Response.json({ products: await listProductsWithTables() });
  } catch (err) {
    return serverError(err, 'produtos.get');
  }
}
