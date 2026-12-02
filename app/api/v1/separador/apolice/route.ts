import { NextResponse } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import { sql } from '@/lib/pg';
import { rateLimit } from '@/lib/rate-limit';
import { logger } from '@/lib/logger';
import { validarCnpj, validarCpf } from '@/lib/documento';

export const dynamic = 'force-dynamic';

// Consulta usada pelo separador de apólices (app externo): dados da venda mais recente do
// cliente para montar a página de especificação. Somente leitura, autenticada por token próprio.

function tokenValido(req: Request): boolean {
  const esperado = process.env.SEPARADOR_LOOKUP_TOKEN?.trim();
  const recebido = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim() ?? '';
  if (!esperado || esperado.length < 32 || !recebido) return false;
  const a = Buffer.from(recebido);
  const b = Buffer.from(esperado);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(req: Request) {
  if (!process.env.SEPARADOR_LOOKUP_TOKEN) {
    return NextResponse.json({ error: 'Consulta não configurada.' }, { status: 503 });
  }
  if (!tokenValido(req)) {
    return NextResponse.json({ error: 'Não autorizado.' }, { status: 401 });
  }
  const limite = rateLimit('separador-lookup', 600, 60_000);
  if (!limite.ok) {
    return NextResponse.json({ error: 'Muitas consultas.' }, { status: 429, headers: { 'Retry-After': String(limite.retryAfter) } });
  }

  const body = (await req.json().catch(() => null)) as { cpfCnpj?: unknown } | null;
  const doc = typeof body?.cpfCnpj === 'string' ? body.cpfCnpj.replace(/\D/g, '') : '';
  if (!(validarCpf(doc) || validarCnpj(doc))) {
    return NextResponse.json({ error: 'CPF/CNPJ inválido.' }, { status: 400 });
  }

  try {
    // Venda ativa mais recente do cliente (desempate quando há mais de uma). client_data vem
    // como texto JSON duplo ou array em registros antigos: normaliza antes de ler.
    const rows = await sql`
      with alvo as (
        select ic.full_name, s.id as sale_id, s.cotacao_id, s.issue_date, s.importancia_segurada, s.premio_total,
               c.is_renewal, c.created_at as proposta,
               case jsonb_typeof(c.client_data)
                 when 'string' then (c.client_data #>> '{}')::jsonb
                 when 'array' then c.client_data->0
                 else c.client_data end as d
        from insurance_clients ic
        join sales s on s.client_id = ic.id and s.status = 'ativa'
        join cotacoes c on c.id = s.cotacao_id
        where regexp_replace(ic.document_number, '\D', '', 'g') = ${doc}
        order by s.issue_date desc nulls last, s.created_at desc
        limit 1
      )
      select a.*,
             po.amount_total, po.billing_type, po.installment_count,
             (select pi.due_date from payment_installments pi where pi.payment_order_id = po.id order by pi.installment_number limit 1) as first_due,
             (select pi.amount from payment_installments pi where pi.payment_order_id = po.id order by pi.installment_number limit 1) as first_amount
      from alvo a
      left join lateral (
        select * from payment_orders p where p.cotacao_id = a.cotacao_id order by p.created_at desc limit 1
      ) po on true
    `;
    const r = rows[0];
    if (!r) return NextResponse.json({ policy: null }, { status: 404 });

    const d = (r.d ?? {}) as Record<string, unknown>;
    const txt = (k: string) => (typeof d[k] === 'string' && (d[k] as string).trim() && (d[k] as string) !== 'null' ? (d[k] as string).trim() : null);
    const dia = (v: unknown) => (v ? new Date(v as string).toISOString().slice(0, 10) : null);
    const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

    return NextResponse.json({
      policy: {
        cpfCnpj: doc,
        nome: r.full_name,
        renovacao: Boolean(r.is_renewal),
        vigencia: txt('vigencia') ? txt('vigencia')!.slice(0, 10) : null,
        // dia da proposta no fuso de Brasília
        proposta: r.proposta ? new Date(new Date(r.proposta).getTime() - 3 * 3600_000).toISOString().slice(0, 10) : dia(r.issue_date),
        total: num(r.amount_total) ?? num(r.premio_total),
        premio: num(r.premio_total),
        parcelas: r.installment_count ? Number(r.installment_count) : null,
        primeiraParcela: num(r.first_amount),
        vencimento: dia(r.first_due),
        formaPagamento: r.billing_type ?? null,
        cobertura: num(r.importancia_segurada),
        franquia: txt('planoFranquia') ?? txt('franquia'),
        logradouro: txt('logradouro'),
        numero: txt('numero'),
        complemento: txt('complemento'),
        bairro: txt('bairro'),
        cidade: txt('cidade'),
        uf: txt('uf'),
        cep: txt('cep'),
      },
    });
  } catch (err) {
    logger.error({ err }, 'separador-lookup falhou');
    return NextResponse.json({ error: 'Erro ao consultar.' }, { status: 500 });
  }
}
