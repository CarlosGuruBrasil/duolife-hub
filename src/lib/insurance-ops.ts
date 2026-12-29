import { sql } from './pg';
import { isHealthQuote } from './product-schemas';
import { logger } from './logger';
import { parseJsonbField } from './json-safe';
import { generateClientSessionToken } from './client-draft-storage';
import { decideDelinquencyOutcome } from './billing-v2/rules';
import { getAsaasPayment } from './asaas-charges';
import { recordFinancialOccurrence } from './billing-v2/support';
import { isCommissionViaSplit } from './split/guards';
import { notifyWorkSystemEvent } from './worksystem-sync';
import { decideRegistrationUpdate, type IdentityDecision, type IdentityReason } from './whatsapp-identity';

/** Executor SQL: o `sql` global ou a transação de `sql.begin`. */
export type SqlExecutor = typeof sql;

function normalizeDocument(value: string) {
  return value.replace(/\D/g, '');
}

function inferDocumentType(documentNumber: string) {
  return documentNumber.length > 11 ? 'cnpj' : 'cpf';
}

export const SPREADSHEET_EXACT_MATRIX_ADVOGADOS: Record<
  number,
  { '1x': { insurer: number; corr: number; est: number; adm: number }; '6x': { insurer: number; corr: number; est: number; adm: number } }
> = {
  0: {
    '1x': { insurer: 41.39, corr: 30.73, est: 13.04, adm: 14.84 },
    '6x': { insurer: 38.59, corr: 28.69, est: 18.74, adm: 13.98 },
  },
  10: {
    '1x': { insurer: 45.93, corr: 28.87, est: 11.18, adm: 14.02 },
    '6x': { insurer: 42.87, corr: 26.95, est: 16.74, adm: 13.44 },
  },
  20: {
    '1x': { insurer: 51.67, corr: 26.08, est: 9.31, adm: 12.94 },
    '6x': { insurer: 48.24, corr: 24.34, est: 15.07, adm: 12.35 },
  },
  30: {
    '1x': { insurer: 59.08, corr: 20.49, est: 8.38, adm: 12.05 },
    '6x': { insurer: 55.13, corr: 13.04, est: 17.74, adm: 14.09 },
  },
  40: {
    '1x': { insurer: 68.89, corr: 13.97, est: 6.52, adm: 10.62 },
    '6x': { insurer: 64.31, corr: 13.04, est: 12.13, adm: 10.52 },
  },
};

export const SPREADSHEET_EXACT_MATRIX_SAUDE: Record<
  number,
  { '1x': { insurer: number; corr: number; est: number; adm: number }; '6x': { insurer: number; corr: number; est: number; adm: number } }
> = {
  0: {
    '1x': { insurer: 41.49, corr: 30.73, est: 13.04, adm: 14.74 },
    '6x': { insurer: 41.49, corr: 30.73, est: 13.04, adm: 14.74 },
  },
  10: {
    '1x': { insurer: 46.03, corr: 28.87, est: 11.18, adm: 13.92 },
    '6x': { insurer: 46.03, corr: 28.87, est: 11.18, adm: 13.92 },
  },
  20: {
    '1x': { insurer: 51.77, corr: 26.08, est: 9.31, adm: 12.84 },
    '6x': { insurer: 51.77, corr: 26.08, est: 9.31, adm: 12.84 },
  },
  30: {
    '1x': { insurer: 59.18, corr: 20.49, est: 8.38, adm: 11.95 },
    '6x': { insurer: 59.18, corr: 13.97, est: 11.52, adm: 15.33 },
  },
  40: {
    '1x': { insurer: 69.15, corr: 13.97, est: 6.52, adm: 10.36 },
    '6x': { insurer: 69.15, corr: 13.97, est: 6.52, adm: 10.36 },
  },
};

export function parseVigenciaDate(value: unknown): string | null {
  if (value instanceof Date) {
    if (isNaN(value.getTime())) return null;
    return value.toISOString().slice(0, 10);
  }
  if (typeof value !== 'string' || !value.trim()) return null;
  const str = value.trim();
  // Formato ISO YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
    return str.slice(0, 10);
  }
  // Formato Brasileiro DD/MM/YYYY
  const brMatch = str.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (brMatch) {
    const [, day, month, year] = brMatch;
    return `${year}-${month}-${day}`;
  }
  return null;
}

export function resolveFinancialSplit(input: {
  isHealth: boolean;
  premioFinal: number;
  discountPct?: number;
  installmentsCount?: number;
  customBrokerRate?: number | null;
}) {
  const isHealth = input.isHealth;
  const matrix = isHealth ? SPREADSHEET_EXACT_MATRIX_SAUDE : SPREADSHEET_EXACT_MATRIX_ADVOGADOS;
  const rawDiscount = Number(input.discountPct) || 0;
  const discountTier = [40, 30, 20, 10].find((t) => rawDiscount >= t) || 0;
  const isParcelado = (Number(input.installmentsCount) || 1) > 1;
  const parcelKey = isParcelado ? '6x' : '1x';
  const tierData = matrix[discountTier] || matrix[0];
  const row = tierData[parcelKey] || tierData['1x'];

  const brokerPct = input.customBrokerRate !== null && input.customBrokerRate !== undefined
    ? Number(input.customBrokerRate)
    : row.corr;

  const insurerPct = row.insurer;
  const estipulantePct = row.est;
  const admPct = row.adm;

  const round2 = (val: number) => Number(val.toFixed(2));
  const premio = input.premioFinal;

  return {
    insurerName: isHealth ? 'Kovr Seguradora' : 'KEV Seguros',
    discountPct: discountTier,
    isParcelado,
    installmentsCount: Number(input.installmentsCount) || 1,
    insurerPct,
    insurerAmount: round2(premio * (insurerPct / 100)),
    brokerPct,
    brokerAmount: round2(premio * (brokerPct / 100)),
    estipulantePct,
    estipulanteAmount: round2(premio * (estipulantePct / 100)),
    admPct,
    admAmount: round2(premio * (admPct / 100)),
  };
}

export interface CadastralConflictSnapshot {
  hasConflict: boolean;
  resolved: boolean;
  resolvedAt?: string | null;
  resolution?: 'MANTER_ORIGINAL' | 'USAR_NOVOS' | null;
  resolvedByUserId?: string | null;
  originalClientId: string;
  originalData: {
    fullName: string;
    email?: string | null;
    phone?: string | null;
    birthDate?: string | null;
    metadata?: Record<string, unknown>;
  };
  submittedData: {
    fullName: string;
    email?: string | null;
    phone?: string | null;
    birthDate?: string | null;
    metadata?: Record<string, unknown>;
  };
  divergentFields: string[];
  detectedAt: string;
}

export interface ClientRegistrationIntegrityResult {
  client: any;
  isNew: boolean;
  hasDuplicateConflict: boolean;
  clientSessionToken?: string;
  cadastralConflict?: CadastralConflictSnapshot;
}

export function maskEmail(email?: string | null): string | null {
  if (!email) return null;
  const parts = email.split('@');
  if (parts.length !== 2) return '***@***';
  const name = parts[0];
  const domain = parts[1];
  const first = name.slice(0, 1);
  return `${first}***@${domain}`;
}

export function maskPhone(phone?: string | null): string | null {
  if (!phone) return null;
  const clean = phone.replace(/\D/g, '');
  if (clean.length >= 10) {
    const ddd = clean.slice(0, 2);
    const last4 = clean.slice(-4);
    return `(${ddd}) *****-${last4}`;
  }
  return '(**) *****-****';
}

/** Nome mascarado: primeira palavra completa, demais como inicial com ponto ("Maria S. O."). */
export function maskFullName(name?: string | null): string | null {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  return [words[0], ...words.slice(1).map((w) => `${w.charAt(0).toUpperCase()}.`)].join(' ');
}

/** Data de nascimento mascarada: só o ano ("AAAA-**-**"). */
export function maskBirthDate(value?: string | Date | null): string | null {
  if (!value) return null;
  const iso = value instanceof Date ? value.toISOString() : String(value);
  const year = iso.slice(0, 4);
  return /^\d{4}$/.test(year) ? `${year}-**-**` : null;
}

/**
 * Bloqueios do cliente para atualização cadastral: apólice ativa e vínculo
 * com outra corretora/parceiro (mesmas consultas de resolver-duplicidade).
 */
export async function getClientBlockers(
  clientId: string,
  ctx: { corretoraId: string; partnerId: string | null },
  db: SqlExecutor = sql
): Promise<{ hasActivePolicy: boolean; hasOtherBrokerLink: boolean }> {
  const [activeSale] = await db<{ id: string }[]>`
    SELECT id
    FROM sales
    WHERE client_id = ${clientId}
      AND status = 'ativa'
    LIMIT 1
  `;
  const [otherTenantQuote] = await db<{ id: string }[]>`
    SELECT id FROM cotacoes
    WHERE client_id = ${clientId}
      AND (
        (corretora_id IS NOT NULL AND corretora_id IS DISTINCT FROM ${ctx.corretoraId})
        OR (${ctx.partnerId}::text IS NOT NULL AND partner_id IS NOT NULL AND partner_id IS DISTINCT FROM ${ctx.partnerId}::text)
      )
    LIMIT 1
  `;
  return { hasActivePolicy: Boolean(activeSale), hasOtherBrokerLink: Boolean(otherTenantQuote) };
}

/**
 * Monta o snapshot de conflito cadastral entre o cadastro mestre (`existing`) e
 * os dados enviados. Os dados originais saem mascarados.
 */
export function buildCadastralConflictSnapshot(
  existing: {
    id: string;
    full_name: string;
    email?: string | null;
    phone?: string | null;
    birth_date?: string | Date | null;
  },
  submitted: {
    fullName: string;
    email?: string | null;
    phone?: string | null;
    birthDate?: string | null;
    metadata?: Record<string, unknown>;
  }
): CadastralConflictSnapshot {
  const divergentFields: string[] = [];
  if (existing.full_name?.trim().toLowerCase() !== submitted.fullName?.trim().toLowerCase()) {
    divergentFields.push('nome');
  }
  if (submitted.email && existing.email?.trim().toLowerCase() !== submitted.email?.trim().toLowerCase()) {
    divergentFields.push('email');
  }
  if (submitted.phone && normalizeDocument(existing.phone || '') !== normalizeDocument(submitted.phone || '')) {
    divergentFields.push('celular');
  }

  return {
    hasConflict: true,
    resolved: false,
    resolvedAt: null,
    resolution: null,
    originalClientId: existing.id,
    originalData: {
      fullName: existing.full_name,
      email: maskEmail(existing.email),
      phone: maskPhone(existing.phone),
      birthDate: existing.birth_date ? String(existing.birth_date).slice(0, 10) : null,
      metadata: {},
    },
    submittedData: {
      fullName: submitted.fullName,
      email: submitted.email,
      phone: submitted.phone,
      birthDate: submitted.birthDate,
      metadata: submitted.metadata,
    },
    divergentFields,
    detectedAt: new Date().toISOString(),
  };
}

export async function handleClientRegistrationIntegrity(input: {
  documentNumber: string;
  fullName: string;
  email?: string | null;
  phone?: string | null;
  birthDate?: string | null;
  metadata?: Record<string, unknown>;
  clientSessionToken?: string | null;
  isPublicRegistration?: boolean;
}): Promise<ClientRegistrationIntegrityResult> {
  const documentNumber = normalizeDocument(input.documentNumber);
  const documentType = inferDocumentType(documentNumber);
  const birthDate =
    input.birthDate && /^\d{4}-\d{2}-\d{2}/.test(input.birthDate)
      ? input.birthDate.slice(0, 10)
      : null;

  // 1. Busca se cliente já existe na base
  const [existing] = await sql`
    SELECT id, document_number, document_type, full_name, email, phone, birth_date, metadata
    FROM insurance_clients
    WHERE document_number = ${documentNumber}
    LIMIT 1
  `;

  // Cenário 1: Novo cliente
  if (!existing) {
    const sessionToken = generateClientSessionToken();
    const newMetadata = {
      ...(input.metadata || {}),
      client_session_token: sessionToken,
    };

    const [created] = await sql`
      INSERT INTO insurance_clients (
        document_number,
        document_type,
        full_name,
        email,
        phone,
        birth_date,
        metadata,
        updated_at
      )
      VALUES (
        ${documentNumber},
        ${documentType},
        ${input.fullName},
        ${input.email || null},
        ${input.phone || null},
        ${birthDate ? birthDate : null}::date,
        ${JSON.stringify(newMetadata)}::jsonb,
        NOW()
      )
      RETURNING id, document_number, document_type, full_name, email, phone, metadata
    `;

    return {
      client: created,
      isNew: true,
      hasDuplicateConflict: false,
      clientSessionToken: sessionToken,
    };
  }

  // Cenário 2: Cliente já existe. Se não for registro público do cliente, permite fluxo interno do corretor
  if (!input.isPublicRegistration) {
    return {
      client: existing,
      isNew: false,
      hasDuplicateConflict: false,
    };
  }

  // Cenário 3: Registro público por link do cliente.
  const storedToken = (existing.metadata as any)?.client_session_token;
  const isSameClientSession =
    Boolean(input.clientSessionToken) &&
    Boolean(storedToken) &&
    input.clientSessionToken === storedToken;

  if (isSameClientSession) {
    // Mesma máquina/navegador com o token legítimo: sobrescreve dados cadastrais diretamente
    const mergedMetadata = {
      ...((existing.metadata as any) || {}),
      ...(input.metadata || {}),
      client_session_token: storedToken,
    };

    const [updated] = await sql`
      UPDATE insurance_clients
      SET
        full_name = ${input.fullName},
        email = COALESCE(${input.email || null}, email),
        phone = COALESCE(${input.phone || null}, phone),
        birth_date = COALESCE(${birthDate ? birthDate : null}::date, birth_date),
        metadata = ${JSON.stringify(mergedMetadata)}::jsonb,
        updated_at = NOW()
      WHERE id = ${existing.id}
      RETURNING id, document_number, document_type, full_name, email, phone, metadata
    `;

    return {
      client: updated || existing,
      isNew: false,
      hasDuplicateConflict: false,
      clientSessionToken: storedToken,
    };
  }

  // Cenário 4: Documento em duplicidade sem token idêntico.
  // NÃO atualiza insurance_clients e retém snapshot de conflito para decisão obrigatória do vendedor
  const cadastralConflict = buildCadastralConflictSnapshot(existing as Parameters<typeof buildCadastralConflictSnapshot>[0], {
    fullName: input.fullName,
    email: input.email,
    phone: input.phone,
    birthDate,
    metadata: input.metadata,
  });

  return {
    client: existing,
    isNew: false,
    hasDuplicateConflict: true,
    cadastralConflict,
  };
}

export async function upsertInsuranceClient(input: {
  documentNumber: string;
  fullName: string;
  email?: string | null;
  phone?: string | null;
  birthDate?: string | null;
  metadata?: Record<string, unknown>;
}, db: SqlExecutor = sql) {
  const documentNumber = normalizeDocument(input.documentNumber);
  const documentType = inferDocumentType(documentNumber);
  const birthDate =
    input.birthDate && /^\d{4}-\d{2}-\d{2}/.test(input.birthDate)
      ? input.birthDate.slice(0, 10)
      : null;

  const [client] = await db`
    INSERT INTO insurance_clients (
      document_number,
      document_type,
      full_name,
      email,
      phone,
      birth_date,
      metadata,
      updated_at
    )
    VALUES (
      ${documentNumber},
      ${documentType},
      ${input.fullName},
      ${input.email || null},
      ${input.phone || null},
      ${birthDate ? birthDate : null}::date,
      ${JSON.stringify(input.metadata || {})}::jsonb,
      NOW()
    )
    ON CONFLICT (document_number)
    DO UPDATE SET
      full_name = EXCLUDED.full_name,
      email = COALESCE(EXCLUDED.email, insurance_clients.email),
      phone = COALESCE(EXCLUDED.phone, insurance_clients.phone),
      birth_date = COALESCE(EXCLUDED.birth_date, insurance_clients.birth_date),
      metadata = insurance_clients.metadata || EXCLUDED.metadata,
      updated_at = NOW()
    RETURNING id, document_number, document_type, full_name, email, phone
  `;

  return client;
}

type ClientSummary = { id: string; full_name: string; email: string | null; phone: string | null };

/**
 * Registro de cliente vindo do WhatsApp. Cliente novo é inserido; existente só
 * é atualizado quando a regra de identidade permite. Em conflito, o cadastro
 * mestre não é alterado e o snapshot do conflito é devolvido.
 */
export async function registerClientFromWhatsapp(input: {
  documentNumber: string;
  fullName: string;
  email?: string | null;
  phone?: string | null;
  birthDate?: string | null;
  whatsappPhone: string;
  corretoraId: string;
  partnerId: string | null;
}, db: SqlExecutor = sql): Promise<{
  client: ClientSummary;
  isNew: boolean;
  decision: IdentityDecision;
  conflict?: CadastralConflictSnapshot & { reason: IdentityReason };
}> {
  const documentNumber = normalizeDocument(input.documentNumber);
  const metadata = { source: 'whatsapp', partnerId: input.partnerId };

  const [existing] = await db<
    {
      id: string;
      full_name: string;
      email: string | null;
      phone: string | null;
      birth_date: string | Date | null;
    }[]
  >`
    SELECT id, full_name, email, phone, birth_date
    FROM insurance_clients
    WHERE document_number = ${documentNumber}
    LIMIT 1
  `;

  if (!existing) {
    const created = (await upsertInsuranceClient({ ...input, metadata }, db)) as ClientSummary;
    return { client: created, isNew: true, decision: { action: 'apply' } };
  }

  const blockers = await getClientBlockers(existing.id, {
    corretoraId: input.corretoraId,
    partnerId: input.partnerId,
  }, db);
  const decision = decideRegistrationUpdate({
    existingPhone: existing.phone,
    whatsappPhone: input.whatsappPhone,
    ...blockers,
  });

  if (decision.action === 'apply') {
    const updated = (await upsertInsuranceClient({ ...input, metadata }, db)) as ClientSummary;
    return { client: updated, isNew: false, decision };
  }

  const birthDate =
    input.birthDate && /^\d{4}-\d{2}-\d{2}/.test(input.birthDate) ? input.birthDate.slice(0, 10) : null;
  const snapshot = buildCadastralConflictSnapshot(existing, {
    fullName: input.fullName,
    email: input.email,
    phone: input.phone,
    birthDate,
  });
  return {
    client: {
      id: existing.id,
      full_name: existing.full_name,
      email: existing.email,
      phone: existing.phone,
    },
    isNew: false,
    decision,
    conflict: { ...snapshot, reason: decision.reason },
  };
}

export async function ensureSaleForPaidQuote(input: {
  cotacaoId: string;
  clientId: string | null;
  partnerId: string;
  productId: string;
  importanciaSegurada: number | null;
  premioFinal: number;
}) {
  return await sql.begin(async (tx) => {
    // 1. Lock de linha na cotação para garantir que concorrência não processe duas vezes
    const [quote] = await tx<{ id: string; client_data: Record<string, any> | null; corretora_id: string | null; created_at: Date }[]>`
      SELECT id, client_data, corretora_id, created_at
      FROM cotacoes
      WHERE id = ${input.cotacaoId}
      FOR UPDATE
    `;

    // 2. Verifica se a venda já existe
    const existing = await tx<{ id: string }[]>`
      SELECT id
      FROM sales
      WHERE cotacao_id = ${input.cotacaoId}
      LIMIT 1
    `;

    if (existing[0]) {
      return { saleId: existing[0].id, created: false };
    }

    // Extrai data de início da vigência indicada na proposta, com fallback obrigatório para a data de inclusão no sistema (created_at).
    // NUNCA utilizar data de vencimento da cobrança ou data de pagamento do segurado.
    const clientData = parseJsonbField<Record<string, any>>(quote?.client_data);
    const rawInicioVigencia =
      clientData.dataInicioVigencia ||
      clientData.dataVigencia ||
      clientData.inicioVigencia ||
      clientData.vigencia;
    const quoteCreatedAtIso = quote?.created_at ? parseVigenciaDate(quote.created_at) : null;
    const inicioVigenciaIso = parseVigenciaDate(rawInicioVigencia) || quoteCreatedAtIso || new Date().toISOString().slice(0, 10);

    // 3. Taxa de comissão e Split Financeiro Oficial
    const isHealthProduct = isHealthQuote(
      {
        productId: input.productId,
      },
      clientData
    );
    const [rateRow] = await tx<{ rate: number | null; policy_prefix: string | null }[]>`
      SELECT
        (
          SELECT rate
          FROM partner_commission_rates
          WHERE partner_id = ${input.partnerId}
            AND product_id = ${input.productId}
            AND valid_from <= CURRENT_DATE
            AND (valid_until IS NULL OR valid_until >= CURRENT_DATE)
          ORDER BY valid_from DESC
          LIMIT 1
        ) AS rate,
        p.policy_prefix
      FROM products p
      WHERE id = ${input.productId}
    `;

    // Verifica se há parcelas na ordem de pagamento
    const [orderRow] = await tx<{ installment_count: number | null }[]>`
      SELECT installment_count FROM payment_orders WHERE cotacao_id = ${input.cotacaoId} ORDER BY created_at DESC LIMIT 1
    `;

    const installmentsCount = Number(orderRow?.installment_count || clientData.parcela || 1);
    const discountPct = Number(clientData.descontoManualPercent ?? clientData.descontoPercentual) || 0;
    const customBrokerRate = rateRow?.rate !== null && rateRow?.rate !== undefined ? Number(rateRow.rate) : null;

    const split = resolveFinancialSplit({
      isHealth: isHealthProduct,
      premioFinal: input.premioFinal,
      discountPct,
      installmentsCount,
      customBrokerRate,
    });

    const commissionRate = split.brokerPct;
    const commissionAmount = split.brokerAmount;
    const policyNumber = `${rateRow?.policy_prefix || (isHealthProduct ? 'DL-RC-MED' : 'DL-RC-ADV')}-${input.cotacaoId.slice(0, 8).toUpperCase()}`;

    // Obtém corretora vinculada ao parceiro da cotação (com fallback para a corretora da cotação ou NET4Life)
    const [partnerCorretora] = await tx<{ corretora_id: string | null }[]>`
      SELECT corretora_id FROM partners WHERE id = ${input.partnerId} LIMIT 1
    `;
    const corretoraId = partnerCorretora?.corretora_id || quote?.corretora_id || 'corretora_net4life_001';

    // 4. Insere venda — Vigência de 1 ano securitária: até o dia anterior do próximo ano
    const [sale] = await tx<{ id: string }[]>`
      INSERT INTO sales (
        cotacao_id,
        client_id,
        partner_id,
        corretora_id,
        product_id,
        policy_number,
        importancia_segurada,
        premio_total,
        commission_rate,
        commission_amount,
        status,
        issue_date,
        expiry_date,
        metadata
      )
      VALUES (
        ${input.cotacaoId},
        ${input.clientId},
        ${input.partnerId},
        ${corretoraId},
        ${input.productId},
        ${policyNumber},
        ${input.importanciaSegurada || 0},
        ${input.premioFinal},
        ${commissionRate},
        ${commissionAmount},
        'ativa',
        ${inicioVigenciaIso}::date,
        (${inicioVigenciaIso}::date + interval '1 year' - interval '1 day')::date,
        ${JSON.stringify({ ...((quote as any)?.metadata || {}), financialSplit: split })}::jsonb
      )
      RETURNING id
    `;

    // 5. Insere comissão se houver valor
    if (commissionAmount > 0) {
      // Split: se o repasse da corretora/parceiro sai direto pelo Asaas, a comissão não é paga manualmente.
      const viaSplit = await isCommissionViaSplit({ cotacaoId: input.cotacaoId, corretoraId, partnerId: input.partnerId });
      await tx`
        INSERT INTO commissions (
          sale_id,
          partner_id,
          corretora_id,
          amount,
          rate,
          status,
          reference_month,
          split_status
        )
        VALUES (
          ${sale.id},
          ${input.partnerId},
          ${corretoraId},
          ${commissionAmount},
          ${commissionRate},
          'pendente',
          to_char(CURRENT_DATE, 'YYYY-MM'),
          ${viaSplit ? 'via_split' : 'nenhum'}
        )
      `;
    }

    // 6. Atualiza cotação para aprovada
    await tx`
      UPDATE cotacoes
      SET status = 'aprovada', updated_at = NOW()
      WHERE id = ${input.cotacaoId}
    `;

    // 7. Incremento atômico e idempotente de cupons promocionais (TD-012)
    const rawCupom = clientData.cupomCodigo || (quote as any)?.cupom_codigo || null;
    if (rawCupom && typeof rawCupom === 'string' && rawCupom.trim()) {
      const cupomCodigo = rawCupom.trim().toUpperCase();
      try {
        const insertedEvent = await tx<{ id: string }[]>`
          INSERT INTO cupom_uso_eventos (cupom_codigo, cotacao_id)
          VALUES (${cupomCodigo}, ${input.cotacaoId})
          ON CONFLICT (cotacao_id) DO NOTHING
          RETURNING id
        `;

        if (insertedEvent.length > 0) {
          await tx`
            INSERT INTO cupom_usos (cupom_codigo, usos, updated_at)
            VALUES (${cupomCodigo}, 1, NOW())
            ON CONFLICT (cupom_codigo) DO UPDATE
            SET usos = cupom_usos.usos + 1, updated_at = NOW()
          `;
          logger.info(
            { cotacaoId: input.cotacaoId, cupomCodigo },
            'insurance-ops.cupom_usage_incremented'
          );
        }
      } catch (cupomErr) {
        logger.warn(
          { cotacaoId: input.cotacaoId, cupomCodigo, err: cupomErr },
          'insurance-ops.cupom_increment_failed'
        );
      }
    }

    return { saleId: sale.id, created: true };
  });
}

export async function handleAsaasPaymentRefund(
  cotacaoId: string,
  eventName: string
): Promise<{ success: boolean; updated: boolean }> {
  if (!cotacaoId || !cotacaoId.trim()) {
    return { success: false, updated: false };
  }

  const cleanId = cotacaoId.trim();

  const resultado = await sql.begin(async (tx) => {
    // 1. Estorna comissões geradas para a apólice
    await tx`
      UPDATE commissions
      SET status = 'estornada',
          notes = COALESCE(notes || ' | ', '') || ${'Estornado via Webhook Asaas (' + eventName + ')'},
          updated_at = NOW()
      WHERE sale_id IN (SELECT id FROM sales WHERE cotacao_id = ${cleanId})
        AND status != 'estornada'
    `;

    // 2. Cancela a apólice emitida
    const vendasCanceladas = await tx<{ id: string }[]>`
      UPDATE sales
      SET status = 'cancelada',
          updated_at = NOW()
      WHERE cotacao_id = ${cleanId}
        AND status != 'cancelada'
      RETURNING id
    `;

    // 3. Cancela a proposta/cotação
    await tx`
      UPDATE cotacoes
      SET status = 'cancelada',
          updated_at = NOW()
      WHERE id = ${cleanId}
        AND status != 'cancelada'
    `;

    logger.warn(
      { cotacaoId: cleanId, eventName },
      'insurance-ops: estorno de comissoes e cancelamento de apolice executados com sucesso'
    );

    return { success: true, updated: true, vendaCancelada: vendasCanceladas.length > 0 };
  });

  // Aviso ao WorkSystem fora da transação, só quando esta chamada cancelou a venda (webhook repetido não reavisa).
  if (resultado.vendaCancelada) {
    void notifyWorkSystemEvent({
      event: 'sale_cancelled',
      cotacao: { id: cleanId, status: 'cancelada' },
      motivo: 'estorno_asaas',
    }).catch((err) => logger.warn({ err, cotacaoId: cleanId }, 'insurance-ops: aviso de estorno ao WorkSystem falhou'));
  }
  return { success: resultado.success, updated: resultado.updated };
}

export interface CancelDelinquencyParams {
  cotacaoId: string;
  installmentId?: string;
  installmentNumber?: number;
  dueDate?: string;
  reason?: string;
  onlyOverdueCharge?: boolean;
}

/**
 * Aplica a regra de inadimplência (BR-031) a uma parcela que ultrapassou o prazo de tolerância
 * (prazo verificado pelo chamador conforme o billing_model persistido).
 * - NUNCA remove cobranças no Asaas (sem DELETE) nem registros locais.
 * - Cancela o contrato AUTOMATICAMENTE na DuoLife: entrada não paga (sem pagamentos/apólice) ou
 *   parcela recorrente vencida (cancela apólice e estorna comissões internamente).
 * - O contrato cancelado é marcado com cancel_reason = 'delinquency' (relatório de cancelamentos
 *   usado para solicitar o cancelamento às seguradoras) e insurer_cancellation_status = 'pending_manual'.
 * - Nunca cancela nada junto à seguradora.
 * - Análise antifraude pendente ou pagamento confirmado no Asaas: nenhuma ação.
 */
export async function cancelSaleAndQuoteForDelinquency(
  params: CancelDelinquencyParams
): Promise<{ success: boolean; canceled: boolean; error?: string }> {
  if (!params.cotacaoId || !params.cotacaoId.trim()) {
    return { success: false, canceled: false, error: 'ID da cotação não informado' };
  }

  const cleanId = params.cotacaoId.trim();

  try {
    // 0. Verifica se a proposta ou venda possui flag de proteção/imunidade contra cancelamento automático
    const [protectionCheck] = await sql<Array<{
      cotacao_metadata: any;
      sale_metadata: any;
    }>>`
      SELECT
        c.metadata AS cotacao_metadata,
        s.metadata AS sale_metadata
      FROM cotacoes c
      LEFT JOIN sales s ON s.cotacao_id = c.id
      WHERE c.id = ${cleanId}
      LIMIT 1
    `;

    const cotMeta = (protectionCheck?.cotacao_metadata || {}) as Record<string, any>;
    const saleMeta = (protectionCheck?.sale_metadata || {}) as Record<string, any>;

    if (
      cotMeta.isento_cancelamento === true ||
      cotMeta.reativado_manualmente === true ||
      saleMeta.isento_cancelamento === true ||
      saleMeta.reativado_manualmente === true
    ) {
      logger.info(
        { cotacaoId: cleanId, reason: params.reason },
        'insurance-ops: cancelamento ignorado pois contrato possui imunidade/reativacao manual'
      );
      return { success: true, canceled: false };
    }

    // 1. Busca APENAS a cobrança específica ou cobranças estritamente vencidas
    type TargetRow = { id: string; external_payment_id: string | null; installment_number: number; status: string | null };
    let targetInstallments: TargetRow[];

    if (params.installmentId) {
      targetInstallments = await sql<TargetRow[]>`
        SELECT id, external_payment_id, installment_number, status
        FROM payment_installments
        WHERE id = ${params.installmentId}
          AND cotacao_id = ${cleanId}
          AND status NOT IN ('paid', 'received', 'confirmed', 'RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH', 'cancelled', 'canceled', 'deleted')
      `;
    } else {
      targetInstallments = await sql<TargetRow[]>`
        SELECT id, external_payment_id, installment_number, status
        FROM payment_installments
        WHERE cotacao_id = ${cleanId}
          AND status NOT IN ('paid', 'received', 'confirmed', 'RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH', 'cancelled', 'canceled', 'deleted')
          AND due_date < CURRENT_DATE
      `;
    }

    if (targetInstallments.length === 0) {
      return { success: true, canceled: false };
    }

    // IMPORTANTE: nenhuma cobrança é removida no Asaas (DELETE) por inadimplência. O cancelamento
    // é ADMINISTRATIVO na DuoLife; a cobrança e seu histórico permanecem intactos no Asaas e no banco.
    // Um eventual pagamento posterior é registrado pelo webhook e encaminhado para análise.

    const [healthCheck] = await sql<Array<{
      paid_count: number;
      has_active_sale: boolean;
      has_risk_analysis: boolean;
      billing_model: string | null;
      order_id: string | null;
    }>>`
      SELECT
        (SELECT COUNT(*) FROM payment_installments pi
          WHERE pi.cotacao_id = ${cleanId}
            AND LOWER(COALESCE(pi.status, '')) IN ('paid', 'received', 'confirmed', 'received_in_cash'))::int AS paid_count,
        EXISTS(SELECT 1 FROM sales s WHERE s.cotacao_id = ${cleanId} AND s.status = 'ativa') AS has_active_sale,
        EXISTS(SELECT 1 FROM payment_installments pi
          WHERE pi.cotacao_id = ${cleanId}
            AND LOWER(COALESCE(pi.status, '')) IN ('awaiting_risk_analysis', 'authorized')) AS has_risk_analysis,
        (SELECT po.billing_model FROM payment_orders po WHERE po.cotacao_id = ${cleanId} LIMIT 1) AS billing_model,
        (SELECT po.id FROM payment_orders po WHERE po.cotacao_id = ${cleanId} LIMIT 1) AS order_id
    `;

    const hasPaid = (healthCheck?.paid_count || 0) > 0;
    const hasSale = healthCheck?.has_active_sale === true;
    const contractSequence = Math.min(...targetInstallments.map((i) => Number(i.installment_number) || 1));

    const decision = decideDelinquencyOutcome({
      contractSequence,
      hasAnyPaid: hasPaid,
      hasActiveSale: hasSale,
      hasPendingRiskAnalysis: healthCheck?.has_risk_analysis === true,
    });

    const targetIds = targetInstallments.map((i) => i.id);
    const reasonText = params.reason || 'Decurso de prazo';

    if (decision.action === 'skip') {
      return { success: true, canceled: false };
    }

    if (decision.action === 'cancel_installment_only') {
      // Cobrança inicial substituída (já existe outro pagamento): marca apenas administrativamente,
      // preservando o registro e sem qualquer exclusão no Asaas.
      await sql`
        UPDATE payment_installments
        SET status = 'cancelled',
            admin_cancelled_at = NOW(),
            admin_cancel_reason = ${'Cobrança inicial substituída/sem efeito (' + reasonText + ')'},
            notes = COALESCE(notes || ' | ', '') || ${'Cancelamento administrativo DuoLife (cobrança NÃO removida do Asaas): ' + reasonText},
            updated_at = NOW()
        WHERE id IN ${sql(targetIds)}
      `;
      return { success: true, canceled: true };
    }

    // Salvaguarda "sem pagamento válido": confere no Asaas o estado atual das parcelas vencidas antes
    // de cancelar (um webhook perdido não pode causar cancelamento indevido). Na dúvida, não cancela.
    for (const inst of targetInstallments) {
      if (!inst.external_payment_id) continue;
      const remote = await getAsaasPayment(inst.external_payment_id).catch(() => null);
      if (!remote || !remote.ok || !remote.charge) {
        logger.warn({ cotacaoId: cleanId, externalPaymentId: inst.external_payment_id }, 'insurance-ops: cancelamento adiado (Asaas indisponivel para conferencia)');
        return { success: true, canceled: false };
      }
      const remoteStatus = String(remote.charge.status || '').toUpperCase();
      if (['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH', 'AWAITING_RISK_ANALYSIS', 'AUTHORIZED'].includes(remoteStatus)) {
        logger.warn({ cotacaoId: cleanId, externalPaymentId: inst.external_payment_id, remoteStatus }, 'insurance-ops: cancelamento abortado (pagamento confirmado/em analise no Asaas)');
        return { success: true, canceled: false };
      }
    }

    const isRecurring = decision.reason === 'parcela_recorrente_apos_prazo_br031';
    const cancelMeta = {
      cancel_reason: 'delinquency',
      cancel_rule: 'BR-031',
      cancel_detail: decision.reason,
      cancelled_at: new Date().toISOString(),
      cancellation_origin: 'duolife_automatic_br031',
      // O cancelamento é interno. A apólice junto à seguradora é cancelada manualmente pela equipe
      // a partir do relatório de cancelamentos; não presumir cancelamento externo.
      insurer_cancellation_status: 'pending_manual',
    };

    // Contrato cancelado AUTOMATICAMENTE na DuoLife (BR-031). Nada é removido: parcelas vencidas
    // mantêm seu estado real (histórico e valores em atraso no relatório); parcelas ainda não vencidas
    // são encerradas administrativamente. Nenhuma cobrança é excluída no Asaas.
    const resultado = await sql.begin(async (tx) => {
      await tx`
        UPDATE payment_installments
        SET admin_cancelled_at = NOW(),
            admin_cancel_reason = ${'Inadimplência (BR-031): ' + reasonText},
            notes = COALESCE(notes || ' | ', '') || ${'Contrato cancelado por inadimplência (' + reasonText + ') — cancelamento interno DuoLife; cobrança NÃO removida do Asaas'},
            updated_at = NOW()
        WHERE cotacao_id = ${cleanId}
          AND due_date < CURRENT_DATE
          AND LOWER(COALESCE(status, '')) NOT IN ('paid', 'received', 'confirmed', 'received_in_cash', 'cancelled', 'canceled', 'deleted', 'refunded')
      `;
      await tx`
        UPDATE payment_installments
        SET status = 'cancelled',
            admin_cancelled_at = NOW(),
            admin_cancel_reason = ${'Parcela futura encerrada: contrato cancelado por inadimplência (BR-031)'},
            notes = COALESCE(notes || ' | ', '') || ${'Parcela não vencida encerrada administrativamente (contrato cancelado); cobrança NÃO removida do Asaas'},
            updated_at = NOW()
        WHERE cotacao_id = ${cleanId}
          AND (due_date IS NULL OR due_date >= CURRENT_DATE)
          AND LOWER(COALESCE(status, '')) NOT IN ('paid', 'received', 'confirmed', 'received_in_cash', 'cancelled', 'canceled', 'deleted', 'refunded')
      `;

      if (isRecurring) {
        // BR-031 (demais parcelas): cancela a apólice e estorna as comissões — internamente.
        await tx`
          UPDATE commissions
          SET status = 'estornada',
              notes = COALESCE(notes || ' | ', '') || ${'Estornado por inadimplência (BR-031): ' + reasonText},
              updated_at = NOW()
          WHERE sale_id IN (SELECT id FROM sales WHERE cotacao_id = ${cleanId})
            AND status != 'estornada'
            AND split_status <> 'via_split'
        `;
        await tx`
          UPDATE sales
          SET status = 'cancelada',
              metadata = COALESCE(metadata, '{}'::jsonb) || ${JSON.stringify(cancelMeta)}::jsonb,
              updated_at = NOW()
          WHERE cotacao_id = ${cleanId}
            AND status != 'cancelada'
        `;
        await tx`
          UPDATE cotacoes
          SET status = 'cancelada',
              metadata = COALESCE(metadata, '{}'::jsonb) || ${JSON.stringify(cancelMeta)}::jsonb,
              updated_at = NOW()
          WHERE id = ${cleanId}
            AND status NOT IN ('cancelada', 'recusada')
        `;
      } else {
        await tx`
          UPDATE cotacoes
          SET status = 'cancelada',
              metadata = COALESCE(metadata, '{}'::jsonb) || ${JSON.stringify(cancelMeta)}::jsonb,
              updated_at = NOW()
          WHERE id = ${cleanId}
            AND status NOT IN ('aprovada', 'emitida', 'ativa')
        `;
      }

      await tx`
        UPDATE payment_orders
        SET status = 'cancelled',
            updated_at = NOW()
        WHERE cotacao_id = ${cleanId}
      `;

      // Modelo entrada + saldo: as parcelas previstas nunca chegam a ser emitidas.
      await tx`
        UPDATE payment_schedule_items
        SET status = 'not_issued_cancelled', notes = ${'Contrato cancelado: ' + reasonText}, updated_at = NOW()
        WHERE cotacao_id = ${cleanId} AND status = 'scheduled'
      `;
      await tx`
        UPDATE billing_balance_issuances
        SET status = 'not_issued_cancelled', last_error = ${isRecurring ? 'recurring_delinquency' : 'entry_delinquency'}, updated_at = NOW()
        WHERE cotacao_id = ${cleanId} AND status IN ('awaiting_entry', 'failed', 'unknown')
      `;

      // Trilha de auditoria (não substitui o cancelamento: apenas o documenta)
      await recordFinancialOccurrence(
        {
          type: isRecurring ? 'contrato_cancelado_inadimplencia_recorrente' : 'contrato_cancelado_inadimplencia_entrada',
          dedupKey: `delinquency_cancel:${cleanId}`,
          cotacaoId: cleanId,
          paymentOrderId: healthCheck?.order_id || null,
          severity: 'info',
          details: {
            reason: reasonText,
            installmentNumber: params.installmentNumber,
            dueDate: params.dueDate,
            billingModel: healthCheck?.billing_model || 'legacy',
            insurerCancellation: 'pending_manual',
          },
        },
        tx
      );

      logger.warn(
        { cotacaoId: cleanId, reason: params.reason, installmentNumber: params.installmentNumber, recurring: isRecurring },
        'insurance-ops: contrato cancelado internamente por inadimplencia (BR-031), sem exclusao no Asaas'
      );

      return { success: true, canceled: true };
    });

    // Aviso ao WorkSystem fora da transação: falha ou lentidão de lá nunca desfaz o cancelamento.
    if (resultado.canceled) {
      void notifyWorkSystemEvent({
        event: 'sale_cancelled',
        cotacao: { id: cleanId, status: 'cancelada' },
        motivo: 'inadimplencia_br031',
      }).catch((err) => logger.warn({ err, cotacaoId: cleanId }, 'insurance-ops: aviso de cancelamento ao WorkSystem falhou'));
    }
    return resultado;
  } catch (err: any) {
    const errorMsg = err?.message || String(err);
    logger.error({ err, cotacaoId: cleanId }, 'insurance-ops: falha ao cancelar cobranca por inadimplencia');
    return { success: false, canceled: false, error: errorMsg };
  }
}



