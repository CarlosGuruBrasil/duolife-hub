import { NextRequest } from 'next/server';
import { ensureSchema } from '@/lib/schema';
import { previewSplit } from '@/lib/split/builder';
import { badRequest, readJson, requireAdmin, serverError } from '@/lib/split/admin-http';

export async function POST(req: NextRequest) {
  const a = await requireAdmin();
  if ('response' in a) return a.response;
  try {
    await ensureSchema();
    const b = await readJson(req);
    if (!b.priceTableId || !b.planCode) return badRequest('Informe a tabela de preços (priceTableId) e o plano (planCode).');
    try {
      const result = await previewSplit({
        priceTableId: String(b.priceTableId),
        planCode: String(b.planCode),
        discountPct: Number(b.discountPct) || 0,
        installments: Math.max(1, Math.floor(Number(b.installments) || 1)),
        semJuros: b.semJuros === true,
        billingType: String(b.billingType || 'BOLETO'),
        chargeAmount: b.chargeAmount !== undefined ? Number(b.chargeAmount) : undefined,
      });
      return Response.json(result);
    } catch (err) {
      return badRequest(err instanceof Error ? err.message : 'Não foi possível simular.');
    }
  } catch (err) {
    return serverError(err, 'simular.post');
  }
}
