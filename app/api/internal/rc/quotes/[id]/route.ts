import { NextRequest } from 'next/server';
import { z } from 'zod';
import { isInternalAuthorized } from '@/lib/internal-auth';
import { buildCadastralConflictSnapshot, registerClientFromWhatsapp, type SqlExecutor } from '@/lib/insurance-ops';
import { parseJsonbField } from '@/lib/json-safe';
import { logger } from '@/lib/logger';
import { sql } from '@/lib/pg';
import {
  calcularPrecoServidor,
  precoErrorResponse,
  snapshotFields,
  snapshotFromClientData,
  stripSnapshotKeys,
} from '@/lib/pricing';
import { stripServerClientDataKeys } from '@/lib/rc-client-data';
import { getNet4LifeRcQuoteById, getRcQuoteDetail } from '@/lib/rc-service';
import { ensureSchema } from '@/lib/schema';
import { normalizePhoneKey, type IdentityReason } from '@/lib/whatsapp-identity';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!isInternalAuthorized(request)) {
    return Response.json({ error: 'Acesso não autorizado.' }, { status: 401 });
  }

  const { id } = await params;

  try {
    const cotacao = await getRcQuoteDetail(id);
    if (!cotacao) {
      return Response.json({ error: 'Cotação não encontrada' }, { status: 404 });
    }
    return Response.json({ ok: true, cotacao });
  } catch (err) {
    logger.error({ err, cotacaoId: id }, 'api.internal.rc.quotes.detail_failed');
    return Response.json({ error: 'Erro interno ao buscar detalhes da cotação RC' }, { status: 500 });
  }
}

const patchSchema = z.object({
  dataVersion: z.coerce.number().int().min(1),
  whatsappPhone: z.string().trim().min(1),
  fields: z.object({
    clientName: z.string().trim().min(2).optional(),
    clientEmail: z.string().trim().email().optional().or(z.literal('')),
    clientPhone: z.string().trim().optional(),
    dataNascto: z.string().trim().optional(),
  }).optional(),
  clientData: z.record(z.string(), z.unknown()).optional(),
  tipoDePlano: z.string().trim().min(1).optional(),
  parcela: z.coerce.number().int().min(1).max(6).optional(),
  cupomCodigo: z.string().trim().optional(),
});

/** Aborta a transação (rollback) quando a gravação protegida por versão não afeta linhas. */
class StaleWriteError extends Error {}

type OpenConflict = { fields: string[]; reason: IdentityReason | string | undefined };

function patchResponse(
  quote: Record<string, any>,
  dataVersion: number,
  flags: { applied: boolean; stale: boolean },
  conflict: OpenConflict | null,
  price?: { valorTotal: number; valorParcela: number; qtdParcelas: number },
) {
  const cd = parseJsonbField<Record<string, any>>(quote.client_data);
  return Response.json({
    ok: true,
    ...flags,
    conflict,
    cotacao: {
      id: String(quote.id),
      status: String(quote.status),
      dataVersion,
      valorTotal: price?.valorTotal ?? Number(quote.premio_calculado),
      valorParcela: price?.valorParcela ?? Number(cd.valorParcela ?? 0),
      qtdParcelas: price?.qtdParcelas ?? Number(cd.parcela ?? 1),
    },
  });
}

function openConflictOf(quote: Record<string, any>): OpenConflict | null {
  const stored = parseJsonbField<Record<string, any>>(quote.cadastral_conflict);
  return stored.hasConflict && !stored.resolved
    ? { fields: stored.divergentFields ?? [], reason: stored.reason }
    : null;
}

async function lockQuote(tx: SqlExecutor, id: string, corretoraId: string) {
  const [row] = await tx<Record<string, any>[]>`
    SELECT * FROM cotacoes
    WHERE id = ${id}
      AND product_id = 'prod-rc-001'
      AND corretora_id = ${corretoraId}
    LIMIT 1
    FOR UPDATE
  `;
  return row ?? null;
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!isInternalAuthorized(request)) {
    return Response.json({ error: 'Acesso não autorizado.' }, { status: 401 });
  }

  const { id } = await params;

  try {
    await ensureSchema();

    const parsed = patchSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return Response.json({ error: 'Dados da atualização inválidos' }, { status: 400 });
    }
    const data = parsed.data;

    const corretoraId = process.env.WORKSYSTEM_CORRETORA_ID?.trim() || 'corretora_net4life_001';

    // Serializa por cotação: o cadastro mestre e a cotação gravam na mesma transação,
    // sob a trava da linha, então uma versão antiga nunca desfaz uma nova.
    return await sql.begin(async (txRaw) => {
      const tx = txRaw as unknown as SqlExecutor;
      const quote = await lockQuote(tx, id, corretoraId);
      if (!quote) {
        return Response.json({ error: 'Cotação não encontrada' }, { status: 404 });
      }
      if (quote.status !== 'rascunho') {
        return Response.json({ error: 'Cotação não está em rascunho' }, { status: 409 });
      }

      const metadata = parseJsonbField<Record<string, any>>(quote.metadata);
      const storedVersion = Number(metadata.whatsappDataVersion ?? 0);
      if (data.dataVersion <= storedVersion) {
        return patchResponse(quote, storedVersion, { applied: false, stale: true }, openConflictOf(quote));
      }

      const clientData = parseJsonbField<Record<string, any>>(quote.client_data);
      const fields = data.fields ?? {};

      // O preço sai antes de qualquer escrita, para o 422 não deixar o cadastro mestre alterado.
      // O WhatsApp reenvia plano, parcela e cupom em todo PATCH: só recalcula o que de fato mudou.
      const cupomAtual = String(clientData.cupomCodigo ?? '').trim();
      const cupomNovo = data.cupomCodigo !== undefined && data.cupomCodigo.toUpperCase() !== cupomAtual.toUpperCase();
      const planoAtual = String(clientData.tipoDePlano ?? clientData.tipo ?? '');
      const repricing = cupomNovo
        || (data.tipoDePlano !== undefined && data.tipoDePlano !== planoAtual)
        || (data.parcela !== undefined && data.parcela !== Number(clientData.parcela ?? 1));
      let price: { valorTotal: number; valorParcela: number; qtdParcelas: number; descontoPercentual?: number } | undefined;
      const pricingPatch: Record<string, unknown> = {};
      if (repricing) {
        const tipoDePlano = data.tipoDePlano ?? planoAtual;
        const cupomCodigo = (cupomNovo ? data.cupomCodigo : cupomAtual) || null;
        const descontoManualPercent = Math.min(40, Math.max(0, Number(clientData.descontoManualPercent || 0)));
        let calculated: Awaited<ReturnType<typeof calcularPrecoServidor>>;
        try {
          calculated = await calcularPrecoServidor({
            tipoDePlano,
            qtdParcelasSolicitada: data.parcela ?? Number(clientData.parcela ?? 1),
            cupomCodigo,
            descontoManualPercent,
            // Cotação com tabela mantém versão e desconto congelados; cupom novo calcula do zero.
            snapshot: cupomNovo ? null : snapshotFromClientData(clientData),
          });
        } catch (err) {
          const resposta = precoErrorResponse(err);
          if (resposta) return resposta;
          throw err;
        }
        if (!calculated) {
          return Response.json({ error: 'Plano de RC não encontrado ou indisponível' }, { status: 422 });
        }
        price = calculated;
        Object.assign(pricingPatch, {
          tipoDePlano,
          tipo: tipoDePlano,
          ...(cupomCodigo ? { cupomCodigo } : {}),
          ...(descontoManualPercent > 0 ? { descontoPercentual: calculated.descontoPercentual } : {}),
          valor: calculated.valorTotal,
          valorParcela: calculated.valorParcela,
          parcela: calculated.qtdParcelas,
          ...snapshotFields(calculated, 'duolife'),
        });
      }

      // Cadastro mestre: só passa pela regra de identidade quando há campo do cadastro.
      let quoteName: string = quote.client_name;
      let quoteEmail: string | null = quote.client_email ?? null;
      let quotePhone: string | null = quote.client_phone ?? null;
      let newConflict: (OpenConflict & { snapshot: unknown }) | null = null;

      const hasMasterFields = Boolean(
        fields.clientName || fields.clientEmail || fields.clientPhone || fields.dataNascto,
      );
      if (hasMasterFields) {
        const [master] = await tx<
          { id: string; full_name: string; email: string | null; phone: string | null; birth_date: string | Date | null }[]
        >`
          SELECT id, full_name, email, phone, birth_date
          FROM insurance_clients
          WHERE id = ${quote.client_id}
          LIMIT 1
        `;
        if (!master) {
          return Response.json({ error: 'Cadastro do cliente não encontrado' }, { status: 422 });
        }

        // O telefone é a credencial de identidade: um telefone novo nunca é aplicado ao mestre.
        const phoneChanged = Boolean(fields.clientPhone)
          && normalizePhoneKey(fields.clientPhone) !== normalizePhoneKey(master.phone);
        const needsRegistration = Boolean(
          fields.clientName || fields.clientEmail || fields.dataNascto || (fields.clientPhone && !phoneChanged),
        );

        let client = { id: master.id, full_name: master.full_name, email: master.email, phone: master.phone };
        let snapshot: (ReturnType<typeof buildCadastralConflictSnapshot> & { reason: IdentityReason }) | null = null;

        if (needsRegistration) {
          const registered = await registerClientFromWhatsapp({
            documentNumber: quote.client_cpf_cnpj,
            fullName: fields.clientName ?? master.full_name,
            email: fields.clientEmail || null,
            phone: phoneChanged ? null : fields.clientPhone || null,
            birthDate: fields.dataNascto ?? null,
            whatsappPhone: data.whatsappPhone,
            corretoraId,
            partnerId: quote.partner_id ?? null,
          }, tx);
          client = {
            id: registered.client.id,
            full_name: registered.client.full_name,
            email: registered.client.email ?? master.email,
            phone: registered.client.phone ?? master.phone,
          };
          snapshot = registered.conflict ?? null;
        }

        if (phoneChanged) {
          if (snapshot) {
            if (!snapshot.divergentFields.includes('celular')) snapshot.divergentFields.push('celular');
            snapshot.submittedData.phone = fields.clientPhone;
          } else {
            snapshot = {
              ...buildCadastralConflictSnapshot(
                { ...master, full_name: client.full_name, email: client.email, phone: client.phone },
                { fullName: client.full_name, phone: fields.clientPhone },
              ),
              reason: 'PHONE_MISMATCH',
            };
          }
        }

        quoteName = client.full_name;
        quoteEmail = client.email;
        quotePhone = client.phone;
        if (snapshot) {
          newConflict = { fields: snapshot.divergentFields, reason: snapshot.reason, snapshot };
        }
      }

      const mergedClientData = { ...clientData, ...stripSnapshotKeys(stripServerClientDataKeys(data.clientData) ?? {}), ...pricingPatch };
      const conflictJson = newConflict ? JSON.stringify(newConflict.snapshot) : null;

      const updated = await tx<{ id: string }[]>`
        UPDATE cotacoes
        SET client_name = ${quoteName},
            client_email = ${quoteEmail},
            client_phone = ${quotePhone},
            client_data = ${JSON.stringify(mergedClientData)}::text::jsonb,
            premio_calculado = ${price?.valorTotal ?? Number(quote.premio_calculado)},
            metadata = metadata || ${JSON.stringify({ whatsappDataVersion: data.dataVersion })}::text::jsonb,
            cadastral_conflict = CASE WHEN ${conflictJson}::text IS NULL THEN cadastral_conflict ELSE ${conflictJson}::text::jsonb END,
            updated_at = NOW()
        WHERE id = ${id}
          AND status = 'rascunho'
          AND coalesce((metadata->>'whatsappDataVersion')::int, 0) < ${data.dataVersion}
        RETURNING id
      `;

      if (updated.length === 0) {
        // Outra versão igual ou mais nova venceu: reverte tudo (inclusive o cadastro mestre).
        throw new StaleWriteError();
      }

      const conflict: OpenConflict | null = newConflict
        ? { fields: newConflict.fields, reason: newConflict.reason }
        : openConflictOf(quote);
      return patchResponse(
        { ...quote, premio_calculado: price?.valorTotal ?? quote.premio_calculado, client_data: mergedClientData },
        data.dataVersion,
        { applied: true, stale: false },
        conflict,
        price,
      );
    });
  } catch (err) {
    if (err instanceof StaleWriteError) {
      const current = await getNet4LifeRcQuoteById(id);
      if (current) {
        const currentMeta = parseJsonbField<Record<string, any>>(current.metadata);
        return patchResponse(
          current,
          Number(currentMeta.whatsappDataVersion ?? 0),
          { applied: false, stale: true },
          openConflictOf(current),
        );
      }
    }
    logger.error({ err, cotacaoId: id }, 'api.internal.rc.quotes.patch_failed');
    return Response.json({ error: 'Erro interno ao atualizar cotação RC' }, { status: 500 });
  }
}
