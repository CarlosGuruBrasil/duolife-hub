import { z } from 'zod';

// Validação pura do corpo do PUT da tabela de preços (rascunho). Sem acesso a banco: a mesma regra serve à API e aos testes.
// Os valores chegam como o usuário digitou (D-B): nada é arredondado aqui.

const partyCode = z.string().trim().regex(/^[a-z0-9_]{2,30}$/);

export const priceTableInputSchema = z.object({
  tableId: z.string().min(1),
  name: z.string().trim().min(2).max(120),
  iofRate: z.number().min(0).max(1),
  interestMonth: z.number().min(0).max(0.2),
  interestFromInstallments: z.number().int().min(2).max(12).default(2),
  interestParty: z.string().nullable(),
  maxInstallments: z.number().int().min(1).max(12),
  allowedInstallments: z.array(z.number().int().min(1).max(12)).min(1).max(12),
  parties: z.array(z.object({
    code: partyCode,
    label: z.string().trim().min(2).max(60),
    method: z.enum(['pct_of_price', 'pct_of_net', 'residual']),
    payeeKind: z.enum(['insurer', 'sale_partner', 'sale_corretora', 'company', 'external']).default('external'),
  })).min(2).max(10),
  plans: z.array(z.object({
    code: z.string().trim().min(1).max(30),
    groupCode: z.string().trim().max(10).nullable(),
    name: z.string().trim().min(1).max(80),
    coverage: z.number().positive(),
    deductible: z.number().min(0).nullable(),
    listPrice: z.number().positive(),
    maxInstallments: z.number().int().min(1).max(12).nullable(),
  })).max(200),
  tiers: z.array(z.object({
    discountPct: z.number().min(0).max(40),
    rates: z.array(z.object({ party: z.string(), from: z.number().int().min(1).max(12), rate: z.number().min(0).max(1) })),
  })).min(1).max(12),
});

export type PriceTableInput = z.infer<typeof priceTableInputSchema>;
export type ParseResult = { ok: true; data: PriceTableInput } | { ok: false; error: string; details?: string[] };

const fail = (error: string): ParseResult => ({ ok: false, error });

export function parsePriceTableInput(body: unknown): ParseResult {
  const parsed = priceTableInputSchema.safeParse(body);
  if (!parsed.success) {
    return { ok: false, error: 'Dados inválidos', details: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`) };
  }
  const b = parsed.data;
  const codes = new Set(b.parties.map((p) => p.code));
  if (codes.size !== b.parties.length) return fail('Códigos de beneficiário repetidos');
  if (b.parties.filter((p) => p.method === 'residual').length !== 1) return fail('É obrigatório exatamente um beneficiário "resto" (ADM)');
  if (b.interestMonth > 0 && (!b.interestParty || !codes.has(b.interestParty))) return fail('Juros maior que zero exige escolher quem recebe o juros');
  if (new Set(b.tiers.map((t) => t.discountPct)).size !== b.tiers.length) return fail('Faixas de desconto repetidas');
  const planKeys = b.plans.map((p) => `${p.groupCode ?? ''}|${p.code}`);
  if (new Set(planKeys).size !== planKeys.length) return fail('Plano repetido no mesmo grupo');
  if (b.tiers.some((t) => t.rates.some((r) => !codes.has(r.party)))) return fail('Percentual para beneficiário inexistente');
  if (new Set(b.allowedInstallments).size !== b.allowedInstallments.length) return fail('Parcelamentos permitidos repetidos');
  if (b.allowedInstallments.some((n) => n > b.maxInstallments)) return fail('Há parcelamento permitido acima do máximo de parcelas da tabela');

  const pctParties = b.parties.filter((p) => p.method !== 'residual').map((p) => p.code);
  for (const t of b.tiers) {
    for (const n of b.allowedInstallments) {
      let total = 0;
      for (const code of pctParties) {
        const r = t.rates.filter((x) => x.party === code && x.from <= n).sort((a, c) => c.from - a.from)[0];
        if (!r) return fail(`Faixa de ${t.discountPct}%: falta o percentual de "${code}" em ${n}x`);
        // parcelamento com juros precisa usar o conjunto de percentuais das parcelas com juros, não o do à vista
        if (b.interestMonth > 0 && n >= b.interestFromInstallments && r.from < b.interestFromInstallments) {
          return fail(`Faixa de ${t.discountPct}%: "${code}" usa os percentuais do à vista em ${n}x, que tem juros. O conjunto das parcelas com juros precisa começar em ${b.interestFromInstallments}x`);
        }
        total += r.rate;
      }
      if (total > 1 + 1e-9) return fail(`Faixa de ${t.discountPct}%: a soma dos percentuais passa de 100% em ${n}x`);
    }
  }
  return { ok: true, data: b };
}
