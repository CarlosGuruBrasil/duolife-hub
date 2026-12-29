import { NextRequest } from 'next/server';
import { z } from 'zod';
import { isInternalAuthorized } from '@/lib/internal-auth';
import { registerClientFromWhatsapp, upsertInsuranceClient } from '@/lib/insurance-ops';
import { logger } from '@/lib/logger';
import { sql } from '@/lib/pg';
import { calcularPrecoServidor, precoErrorResponse, snapshotFields, stripSnapshotKeys } from '@/lib/pricing';
import { findNet4LifePartnerByCode } from '@/lib/rc-partners';
import { listRcQuotes } from '@/lib/rc-service';
import { parseJsonbField } from '@/lib/json-safe';
import { ensureSchema, seedInitialData } from '@/lib/schema';
import { isNet4LifePartner } from '@/lib/worksystem-sync';

export async function GET(request: NextRequest) {
  if (!isInternalAuthorized(request)) {
    return Response.json({ error: 'Acesso não autorizado.' }, { status: 401 });
  }

  try {
    const sp = request.nextUrl.searchParams;
    const cotacoes = await listRcQuotes({
      cpfCnpj: sp.get('cpfCnpj') || undefined,
      policyId: sp.get('policyId') || undefined,
      dealId: sp.get('dealId') || undefined,
      limit: sp.get('limit') ? Number(sp.get('limit')) : undefined,
    });
    return Response.json({ ok: true, cotacoes });
  } catch (err) {
    logger.error({ err }, 'api.internal.rc.quotes.list_failed');
    return Response.json({ error: 'Erro interno ao listar cotações RC' }, { status: 500 });
  }
}

const requestSchema = z.object({
  clientName: z.string().trim().min(2),
  clientCpfCnpj: z.string().trim().min(11),
  clientEmail: z.string().trim().email().optional().or(z.literal('')),
  clientPhone: z.string().trim().optional(),
  tipoDePlano: z.string().trim().min(1),
  parcela: z.coerce.number().int().min(1).max(6).default(1),
  cupomCodigo: z.string().trim().optional(),
  descontoManualPercent: z.coerce.number().min(0).max(40).optional(),
  importanciaSegurada: z.coerce.number().positive().optional(),
  notes: z.string().trim().optional(),
  isRenewal: z.boolean().optional(),
  partnerId: z.string().trim().min(1).optional(),
  // Vendedor (usuário do parceiro Net4Life) que fechou a venda: por id ou por e-mail.
  // Identificador único da venda no WebCorr: repetir o pedido com a mesma chave não cria outra cotação.
  idempotencyKey: z.string().trim().min(8).max(100).optional(),
  partnerUserId: z.string().trim().min(1).optional(),
  vendedorEmail: z.string().trim().email().optional(),
  // Cotação aprovada anterior, quando o WebCorr sabe qual apólice está sendo renovada.
  renewedFromCotacaoId: z.string().trim().min(1).optional(),
  externalRef: z.object({
    policyId: z.string().trim().optional(),
    dealId: z.string().trim().optional(),
    customerId: z.string().trim().optional(),
  }).optional(),
  clientData: z.record(z.string(), z.unknown()).optional(),
  source: z.enum(['worksystem', 'whatsapp']).default('worksystem'),
  whatsappPhone: z.string().trim().optional(),
  leadId: z.string().trim().min(1).optional(),
}).refine(
  (d) => d.source !== 'whatsapp' || Boolean(d.whatsappPhone && d.idempotencyKey),
  { message: 'whatsappPhone e idempotencyKey são obrigatórios com source whatsapp' },
);

async function resolveTargetPartnerId(explicitPartnerId?: string): Promise<string | null> {
  const configured = explicitPartnerId || process.env.WORKSYSTEM_PARTNER_ID?.trim();
  if (configured) return configured;

  const [partner] = await sql<{ id: string }[]>`
    SELECT id FROM partners
    WHERE status = 'active'
    ORDER BY (id = 'partner_net4life_master') DESC, (razao_social ILIKE '%net4life%' OR coalesce(nome_fantasia, '') ILIKE '%net4life%') DESC, created_at ASC
    LIMIT 1
  `;
  return partner?.id ?? null;
}

type StoredQuote = {
  id: string;
  status: string;
  created_at: Date;
  premio_calculado: number | string | null;
  client_data: Record<string, unknown> | null;
  metadata: Record<string, unknown> | null;
  cadastral_conflict: { hasConflict?: boolean; divergentFields?: string[]; reason?: string } | null;
  renewed_from_cotacao_id: string | null;
};

/** Reenvio idempotente: devolve (200) a cotação já criada para a chave, se existir. */
async function replayWhatsappQuote(externalRef: string, corretoraId: string): Promise<Response | null> {
  const [existingQuote] = await sql<StoredQuote[]>`
    SELECT id, status, created_at, premio_calculado, client_data, metadata, cadastral_conflict, renewed_from_cotacao_id
    FROM cotacoes
    WHERE external_ref = ${externalRef}
      AND corretora_id = ${corretoraId}
      AND product_id = 'prod-rc-001'
    LIMIT 1
  `;
  if (!existingQuote) return null;
  const stored = existingQuote.cadastral_conflict;
  return Response.json({
    ok: true,
    cotacao: {
      id: existingQuote.id,
      status: existingQuote.status,
      valorTotal: Number(existingQuote.premio_calculado),
      valorParcela: existingQuote.client_data?.valorParcela ?? null,
      qtdParcelas: existingQuote.client_data?.parcela ?? null,
      renewedFromCotacaoId: existingQuote.renewed_from_cotacao_id,
      createdAt: existingQuote.created_at,
      dataVersion: Number(existingQuote.metadata?.whatsappDataVersion ?? 0),
    },
    conflict: stored?.hasConflict
      ? { fields: stored.divergentFields ?? [], reason: stored.reason }
      : null,
  }, { status: 200 });
}

function pgErrorCode(err: unknown): { code?: string; constraint?: string } {
  const e = err as { code?: string; constraint_name?: string; constraint?: string } | null;
  return { code: e?.code, constraint: e?.constraint_name ?? e?.constraint };
}

type CotacaoExistente = {
  id: string;
  status: string;
  client_cpf_cnpj: string | null;
  premio_calculado: string | number | null;
  client_data: unknown;
  renewed_from_cotacao_id: string | null;
  created_at: Date;
};

const soDigitos = (v: unknown) => String(v ?? '').replace(/\D/g, '');

async function buscarPorChave(chave: string): Promise<CotacaoExistente | undefined> {
  const [existente] = await sql<CotacaoExistente[]>`
    SELECT id, status, client_cpf_cnpj, premio_calculado, client_data, renewed_from_cotacao_id, created_at
    FROM cotacoes
    WHERE idempotency_key = ${chave} AND flow_type = 'worksystem'
    LIMIT 1
  `;
  return existente;
}

/** Resposta para uma chave já usada: a cotação existente, ou conflito se o pedido for de outro cliente. */
function respostaIdempotente(existente: CotacaoExistente, clientCpfCnpj: string) {
  if (soDigitos(existente.client_cpf_cnpj) !== soDigitos(clientCpfCnpj)) {
    return Response.json(
      { error: 'A chave de idempotência já foi usada por outra cotação (outro cliente).' },
      { status: 409 },
    );
  }
  const cd = parseJsonbField<Record<string, any>>(existente.client_data);
  return Response.json(
    {
      ok: true,
      idempotente: true,
      cotacao: {
        id: existente.id,
        status: existente.status,
        valorTotal: Number(existente.premio_calculado) || 0,
        valorParcela: Number(cd.valorParcela) || 0,
        qtdParcelas: Number(cd.parcela) || 1,
        renewedFromCotacaoId: existente.renewed_from_cotacao_id,
        createdAt: existente.created_at,
      },
    },
    { status: 200 },
  );
}

export async function POST(request: NextRequest) {
  if (!isInternalAuthorized(request)) {
    return Response.json({ error: 'Acesso não autorizado.' }, { status: 401 });
  }

  try {
    await ensureSchema();
    await seedInitialData();

    const parsed = requestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return Response.json({ error: 'Dados da cotação RC inválidos' }, { status: 400 });
    }
    const data = parsed.data;

    // WhatsApp: quem indicou a venda chega como código em clientData; sem código conhecido, vale o parceiro padrão.
    const codigoIndicado = data.source === 'whatsapp' ? data.clientData?.codigoParceiro : undefined;
    const indicado = typeof codigoIndicado === 'string' ? await findNet4LifePartnerByCode(codigoIndicado) : null;

    const targetPartnerId = await resolveTargetPartnerId(data.partnerId || indicado?.id);
    if (!targetPartnerId) {
      return Response.json({ error: 'Nenhum parceiro ativo encontrado no DuoLife' }, { status: 422 });
    }

    // A chave do WorkSystem só opera dentro da Net4Life: o parceiro informado (ou configurado) precisa ser dela.
    const [parceiroAlvo] = await sql<{ id: string; corretora_id: string | null }[]>`
      SELECT id, corretora_id FROM partners WHERE id = ${targetPartnerId} LIMIT 1
    `;
    if (!parceiroAlvo || !isNet4LifePartner(parceiroAlvo.id, parceiroAlvo.corretora_id)) {
      return Response.json({ error: 'Parceiro não pertence à Net4Life.' }, { status: 403 });
    }

    const targetCorretoraId = process.env.WORKSYSTEM_CORRETORA_ID?.trim() || 'corretora_net4life_001';
    const isWhatsapp = data.source === 'whatsapp';
    const externalRef = isWhatsapp ? `whatsapp:${data.idempotencyKey}` : null;

    if (externalRef) {
      const replay = await replayWhatsappQuote(externalRef, targetCorretoraId);
      if (replay) return replay;
    } else if (data.idempotencyKey) {
      const jaCriada = await buscarPorChave(data.idempotencyKey);
      if (jaCriada) return respostaIdempotente(jaCriada, data.clientCpfCnpj);
    }

    let partnerUserId: string | null = null;
    if (data.partnerUserId || data.vendedorEmail) {
      const email = data.vendedorEmail ? data.vendedorEmail.toLowerCase() : null;
      const [vendedor] = await sql<{ id: string; partner_id: string; corretora_id: string | null }[]>`
        SELECT pu.id, pu.partner_id, p.corretora_id
        FROM partner_users pu
        JOIN partners p ON p.id = pu.partner_id
        WHERE pu.is_active = true
          AND (pu.id = ${data.partnerUserId ?? null} OR lower(pu.email) = ${email})
        LIMIT 1
      `;
      if (!vendedor || !isNet4LifePartner(vendedor.partner_id, vendedor.corretora_id)) {
        return Response.json({ error: 'Vendedor não encontrado ou não pertence à Net4Life.' }, { status: 422 });
      }
      partnerUserId = vendedor.id;
    }

    const descontoManualPercent = Math.min(40, Math.max(0, Number(data.descontoManualPercent || 0)));

    let preco: Awaited<ReturnType<typeof calcularPrecoServidor>>;
    try {
      preco = await calcularPrecoServidor({
        tipoDePlano: data.tipoDePlano,
        qtdParcelasSolicitada: data.parcela,
        cupomCodigo: data.cupomCodigo || null,
        descontoManualPercent,
      });
    } catch (err) {
      const resposta = precoErrorResponse(err);
      if (resposta) return resposta;
      throw err;
    }
    if (!preco) {
      return Response.json({ error: 'Plano de RC não encontrado ou indisponível' }, { status: 422 });
    }

    const birthDate = typeof data.clientData?.dataNascto === 'string' ? data.clientData.dataNascto : null;
    let conflict: Awaited<ReturnType<typeof registerClientFromWhatsapp>>['conflict'];
    let client: { id: string; full_name: string; email: string | null; phone: string | null };
    if (isWhatsapp) {
      const registered = await registerClientFromWhatsapp({
        documentNumber: data.clientCpfCnpj,
        fullName: data.clientName,
        email: data.clientEmail || null,
        phone: data.clientPhone || null,
        birthDate,
        whatsappPhone: data.whatsappPhone as string,
        corretoraId: targetCorretoraId,
        partnerId: targetPartnerId,
      });
      client = registered.client;
      conflict = registered.conflict;
    } else {
      client = (await upsertInsuranceClient({
        documentNumber: data.clientCpfCnpj,
        fullName: data.clientName,
        email: data.clientEmail || null,
        phone: data.clientPhone || null,
        birthDate,
        metadata: {
          source: 'worksystem',
          partnerId: targetPartnerId,
        },
      })) as typeof client;
    }

    // Em conflito a cotação guarda os dados do cadastro mestre, não os enviados.
    const quoteName = conflict ? client.full_name : data.clientName;
    const quoteEmail = conflict ? client.email : data.clientEmail || null;
    const quotePhone = conflict ? client.phone : data.clientPhone || null;
    const isRenewal = Boolean(data.isRenewal || data.clientData?.renovacao === true || data.clientData?.renovacao === 'true');
    let renewedFromCotacaoId: string | null = null;
    if (isRenewal && data.renewedFromCotacaoId) {
      const [informada] = await sql<{ id: string; client_id: string | null; corretora_id: string | null; status: string }[]>`
        SELECT id, client_id, corretora_id, status FROM cotacoes WHERE id = ${data.renewedFromCotacaoId} LIMIT 1
      `;
      if (
        !informada ||
        informada.corretora_id !== targetCorretoraId ||
        informada.client_id !== client.id ||
        informada.status !== 'aprovada'
      ) {
        return Response.json(
          { error: 'renewedFromCotacaoId inválido: precisa ser uma cotação aprovada do mesmo cliente na Net4Life.' },
          { status: 422 },
        );
      }
      renewedFromCotacaoId = informada.id;
    } else if (isRenewal) {
      const [previous] = await sql<{ id: string }[]>`
        SELECT id FROM cotacoes
        WHERE client_id = ${client.id}
          AND corretora_id = ${targetCorretoraId}
          AND status = 'aprovada'
        ORDER BY created_at DESC
        LIMIT 1
      `;
      renewedFromCotacaoId = previous?.id ?? null;
    }

    // Snapshot do preço só o servidor grava (por último); o cupom fica se foi enviado (a emissão legada revalida por ele).
    const clientDataFinal = {
      ...stripSnapshotKeys(data.clientData ?? {}),
      tipoDePlano: data.tipoDePlano,
      tipo: data.tipoDePlano,
      ...(data.cupomCodigo ? { cupomCodigo: data.cupomCodigo } : {}),
      ...(descontoManualPercent > 0 ? {
        descontoManualPercent,
        descontoPercentual: preco.descontoPercentual,
      } : {}),
      ...(data.externalRef ? { worksystemRef: data.externalRef } : {}),
      renovacao: isRenewal,
      valor: preco.valorTotal,
      valorParcela: preco.valorParcela,
      parcela: preco.qtdParcelas,
      ...snapshotFields(preco, 'duolife'),
    };

    let cotacao: { id: string; status: string; created_at: Date };
    try {
      [cotacao] = await sql<{ id: string; status: string; created_at: Date }[]>`
        INSERT INTO cotacoes (
          client_id,
          partner_id,
          partner_user_id,
          product_id,
          client_name,
          client_cpf_cnpj,
          client_email,
          client_phone,
          client_data,
          importancia_segurada,
          premio_calculado,
          status,
          notes,
          flow_type,
          source_token,
          is_renewal,
          renewed_from_cotacao_id,
          corretora_id,
          external_ref,
          lead_id,
          cadastral_conflict,
          idempotency_key
        )
        VALUES (
          ${client.id},
          ${targetPartnerId},
          ${partnerUserId},
          'prod-rc-001',
          ${quoteName},
          ${data.clientCpfCnpj},
          ${quoteEmail},
          ${quotePhone},
          ${JSON.stringify(clientDataFinal)}::text::jsonb,
          ${data.importanciaSegurada ?? null},
          ${preco.valorTotal},
          'rascunho',
          ${data.notes || null},
          'worksystem',
          NULL,
          ${isRenewal},
          ${renewedFromCotacaoId},
          ${targetCorretoraId},
          ${externalRef},
          ${isWhatsapp ? data.leadId ?? null : null},
          ${conflict ? JSON.stringify(conflict) : null}::text::jsonb,
          ${isWhatsapp ? null : data.idempotencyKey ?? null}
        )
        ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
        RETURNING id, status, created_at
      `;
    } catch (insertErr) {
      const { code, constraint } = pgErrorCode(insertErr);
      if (code === '23505' && externalRef) {
        // Requisição simultânea com a mesma chave criou a cotação primeiro.
        const replay = await replayWhatsappQuote(externalRef, targetCorretoraId);
        if (replay) return replay;
      }
      if (code === '23503' && isWhatsapp && data.leadId && (constraint ?? '').includes('lead')) {
        return Response.json({ error: 'leadId não encontrado no DuoLife' }, { status: 422 });
      }
      throw insertErr;
    }

    if (!cotacao && !isWhatsapp && data.idempotencyKey) {
      // Outra chamada com a mesma chave ganhou a corrida: devolve a cotação dela.
      const vencedora = await buscarPorChave(data.idempotencyKey);
      if (vencedora) return respostaIdempotente(vencedora, data.clientCpfCnpj);
    }

    return Response.json({
      ok: true,
      cotacao: {
        id: cotacao.id,
        status: cotacao.status,
        valorTotal: preco.valorTotal,
        valorParcela: preco.valorParcela,
        qtdParcelas: preco.qtdParcelas,
        renewedFromCotacaoId,
        createdAt: cotacao.created_at,
        ...(isWhatsapp ? { dataVersion: 0 } : {}),
      },
      ...(isWhatsapp
        ? { conflict: conflict ? { fields: conflict.divergentFields, reason: conflict.reason } : null }
        : {}),
    }, { status: 201 });
  } catch (err) {
    logger.error({ err }, 'api.internal.rc.quotes.failed');
    return Response.json({ error: 'Erro interno ao criar cotação RC' }, { status: 500 });
  }
}
