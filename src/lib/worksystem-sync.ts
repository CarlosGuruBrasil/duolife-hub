import { logger } from '@/lib/logger';
import { parseJsonbField } from '@/lib/json-safe';
import { sql } from '@/lib/pg';
import { notifyWhatsappEvent } from '@/lib/whatsapp-events';

export const NET4LIFE_CORRETORA_ID = 'corretora_net4life_001';

export const NET4LIFE_PARTNER_IDS = [
  'partner_net4life_master',
  '53c6bf01-4415-40a2-baee-88b04237e8bb',
] as const;

export function isNet4LifePartner(partnerId?: string | null, corretoraId?: string | null): boolean {
  const targetCorretora = process.env.WORKSYSTEM_CORRETORA_ID?.trim() || NET4LIFE_CORRETORA_ID;
  if (corretoraId) {
    return corretoraId === targetCorretora;
  }
  if (!partnerId) return false;
  const target = process.env.WORKSYSTEM_PARTNER_ID?.trim();
  if (target && partnerId === target) return true;
  return (NET4LIFE_PARTNER_IDS as readonly string[]).includes(partnerId);
}

export type WorkSystemEventType =
  | 'quote_created'
  | 'contract_generated'
  | 'contract_signed'
  | 'payment_generated'
  | 'payment_confirmed'
  | 'quote_approved'
  // Só sai com WORKSYSTEM_EVENTS_EXTENDED=true: o receptor do WebCorr ainda não conhece este tipo.
  | 'sale_cancelled';

/** Eventos criados depois do contrato inicial com o WebCorr ficam desligados até o receptor aceitá-los. */
export function eventosEstendidosLigados(): boolean {
  return (process.env.WORKSYSTEM_EVENTS_EXTENDED || '').trim().toLowerCase() === 'true';
}

type DadosVenda = {
  saleId: string;
  policyNumber: string | null;
  issueDate: string | null;
  expiryDate: string | null;
  premioTotal: number;
  commissionAmount: number;
  status: string;
};

const diaISO = (v: unknown): string | null => {
  if (!v) return null;
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
};

/** Venda (apólice interna) da cotação; null se ainda não existe ou se a consulta falhar. */
async function buscarVenda(cotacaoId: string): Promise<DadosVenda | null> {
  try {
    const [v] = await sql<Record<string, any>[]>`
      SELECT id, policy_number, issue_date, expiry_date, premio_total, commission_amount, status
      FROM sales WHERE cotacao_id = ${cotacaoId} ORDER BY created_at DESC LIMIT 1
    `;
    if (!v) return null;
    return {
      saleId: String(v.id),
      policyNumber: v.policy_number ? String(v.policy_number) : null,
      issueDate: diaISO(v.issue_date),
      expiryDate: diaISO(v.expiry_date),
      premioTotal: Number(v.premio_total) || 0,
      commissionAmount: Number(v.commission_amount) || 0,
      status: String(v.status || ''),
    };
  } catch (err) {
    logger.warn({ err, cotacaoId }, 'worksystem-sync.venda-indisponivel');
    return null;
  }
}

// Dados pessoais e profissionais do segurado que o WorkSystem guarda no cadastro.
// Questionário de risco, preço, links e tokens não são dado cadastral e ficam de fora.
const CAMPOS_PERFIL = [
  'sexo', 'estadoCivil', 'dataAtividade',
  'oab', 'oabUf', 'ufOab', 'crm', 'crmUf', 'cro', 'croUf', 'creaCau', 'creaCauUf', 'crc', 'crcUf', 'rqe',
  'registroProfissionalNumero', 'registroProfissionalUf',
  'especialidades', 'atuacao', 'titularidade', 'titularidadeTipo', 'titularidadeOutro',
  'associadoEscritorio', 'nomeEscritorio', 'escritorioAssociado',
  'faturamentoAntes', 'faturamentoDepois', 'faturamentoAnual',
  'razaoSocialTomadora', 'cnpjTomadora', 'ativoTotal',
  'ppeCargos', 'ppeRepresenta', 'ppeCargoSelect',
];

function perfilDoCliente(cd: Record<string, any>): Record<string, unknown> {
  return Object.fromEntries(
    CAMPOS_PERFIL.map((campo) => [campo, cd[campo]] as const).filter(([, valor]) =>
      Array.isArray(valor) ? valor.length > 0 : valor !== undefined && valor !== null && valor !== '',
    ),
  );
}

/** Cadastro do segurado, para completar o que a cotação não tem. Falha na consulta não impede o envio. */
async function buscarCliente(clienteId: unknown): Promise<Record<string, any>> {
  if (!clienteId) return {};
  try {
    const [c] = await sql<Record<string, any>[]>`
      SELECT email, phone, birth_date FROM insurance_clients WHERE id = ${String(clienteId)} LIMIT 1
    `;
    return c ?? {};
  } catch (err) {
    logger.warn({ err, clienteId }, 'worksystem-sync.cliente-indisponivel');
    return {};
  }
}

const MINUTO = 60_000;
// Espera depois da 1ª, 2ª... 7ª falha. Na 8ª falha o evento é dado como esgotado.
const ATRASOS_MS = [1, 5, 15, 60, 180, 720, 1440].map((m) => m * MINUTO);
// Quanto tempo um lote reivindicado fica "reservado" para que outro processo não reenvie o mesmo evento.
const RESERVA_MIN = 5;

/** Quanto esperar antes da próxima tentativa, dado quantas já falharam. `null` = desistir. */
export function proximoAtrasoMs(tentativasFeitas: number): number | null {
  return ATRASOS_MS[tentativasFeitas - 1] ?? null;
}

/** Erros do nosso payload (o WorkSystem recusou o formato): repetir não adianta. */
export function envioDefinitivamenteRejeitado(status: number | null): boolean {
  return status === 400 || status === 422;
}

type ResultadoEnvio = { ok: boolean; status: number | null; erro: string | null };

function configuracao() {
  const baseUrl = (process.env.WORKSYSTEM_API_URL || '').trim().replace(/\/+$/, '');
  const token = (process.env.WORKSYSTEM_API_TOKEN || process.env.POLICY_LOOKUP_TOKEN || '').trim();
  return baseUrl && token ? { baseUrl, token } : null;
}

async function postarEvento(cfg: { baseUrl: string; token: string }, payload: unknown): Promise<ResultadoEnvio> {
  try {
    const res = await fetch(`${cfg.baseUrl}/api/integrations/duolife/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.token}` },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) return { ok: true, status: res.status, erro: null };
    const txt = await res.text().catch(() => '');
    return { ok: false, status: res.status, erro: `HTTP ${res.status} ${txt}`.trim().slice(0, 500) };
  } catch (err) {
    return { ok: false, status: null, erro: (err instanceof Error ? err.message : String(err)).slice(0, 500) };
  }
}

/** Grava o resultado de uma tentativa; decide entre enviado, pendente (com próxima tentativa) e esgotado. */
async function registrarResultado(
  id: string,
  tentativasAnteriores: number,
  resultado: ResultadoEnvio,
  contexto: { event?: string; cotacaoId?: string },
): Promise<'enviado' | 'pendente' | 'esgotado'> {
  const tentativas = tentativasAnteriores + 1;
  let status: 'enviado' | 'pendente' | 'esgotado' = 'enviado';
  let proxima: Date | null = null;
  if (!resultado.ok) {
    const atraso = envioDefinitivamenteRejeitado(resultado.status) ? null : proximoAtrasoMs(tentativas);
    if (atraso === null) {
      status = 'esgotado';
    } else {
      status = 'pendente';
      proxima = new Date(Date.now() + atraso);
    }
  }
  const enviadoEm = status === 'enviado' ? new Date() : null;
  try {
    await sql`
      UPDATE worksystem_events
         SET status = ${status},
             attempts = ${tentativas},
             last_status = ${resultado.status},
             last_error = ${resultado.erro},
             next_attempt_at = COALESCE(${proxima}, next_attempt_at),
             sent_at = ${enviadoEm},
             payload = CASE WHEN ${status} = 'enviado' THEN NULL ELSE payload END
       WHERE id = ${id}
    `;
  } catch (err) {
    logger.warn({ err, id, ...contexto }, 'worksystem-sync.registro-falhou');
  }
  if (status === 'pendente') logger.warn({ ...contexto, tentativas, erro: resultado.erro }, 'worksystem-sync.falhou-vai-tentar-de-novo');
  if (status === 'esgotado') logger.error({ ...contexto, tentativas, erro: resultado.erro }, 'worksystem-sync.esgotado');
  return status;
}

export type ResumoReenvio = { processados: number; enviados: number; pendentes: number; esgotados: number };

/** Reenvia eventos pendentes cuja hora de nova tentativa já passou. Seguro rodar em paralelo. */
export async function drainWorkSystemEvents(limite = 20): Promise<ResumoReenvio> {
  const resumo: ResumoReenvio = { processados: 0, enviados: 0, pendentes: 0, esgotados: 0 };
  const cfg = configuracao();
  if (!cfg) return resumo;

  const linhas = await sql<{ id: string; attempts: number; payload: unknown }[]>`
    UPDATE worksystem_events
       SET next_attempt_at = NOW() + make_interval(mins => ${RESERVA_MIN})
     WHERE id IN (
       SELECT id FROM worksystem_events
        WHERE status = 'pendente' AND next_attempt_at <= NOW()
        ORDER BY next_attempt_at
        LIMIT ${limite}
        FOR UPDATE SKIP LOCKED
     )
    RETURNING id, attempts, payload
  `;

  for (const linha of linhas) {
    const payload = parseJsonbField<Record<string, any>>(linha.payload);
    const resultado = await postarEvento(cfg, payload);
    const status = await registrarResultado(linha.id, linha.attempts, resultado, {
      event: payload.event,
      cotacaoId: payload.cotacaoId,
    });
    resumo.processados += 1;
    if (status === 'enviado') resumo.enviados += 1;
    else if (status === 'pendente') resumo.pendentes += 1;
    else resumo.esgotados += 1;
  }
  return resumo;
}

export async function notifyWorkSystemEvent(params: {
  event: WorkSystemEventType;
  cotacao: Record<string, any>;
  contratoPdf?: string | null;
  linkBoleto?: string | null;
  docToken?: string | null;
  motivo?: string | null;
}) {
  const { event } = params;
  // WhatsApp independe da integração WorkSystem: dispara antes dos guards (fire and forget, nunca lança).
  void notifyWhatsappEvent({ event, cotacao: params.cotacao });
  const cfg = configuracao();
  if (!cfg) return;
  if (event === 'sale_cancelled' && !eventosEstendidosLigados()) return;

  const cotacaoId = params.cotacao?.id;
  try {
    // Quem chama manda a linha parcial; a corretora, o CPF e o client_data vêm do banco.
    const [row] = await sql<Record<string, any>[]>`SELECT * FROM cotacoes WHERE id = ${cotacaoId} LIMIT 1`;
    const cotacao: Record<string, any> = { ...row, ...params.cotacao };
    if (!isNet4LifePartner(cotacao.partner_id, cotacao.corretora_id)) return;
    const cd = parseJsonbField<Record<string, any>>(cotacao.client_data);
    const comVenda = event === 'payment_confirmed' || event === 'sale_cancelled';
    const sale = comVenda ? await buscarVenda(String(cotacao.id)) : undefined;
    const cliente = await buscarCliente(cotacao.client_id);
    const email = cotacao.client_email || cliente.email;
    const telefone = cotacao.client_phone || cliente.phone || cd.celular || cd.telefone;

    const payload = {
      event,
      cotacaoId: String(cotacao.id),
      partnerId: String(cotacao.partner_id),
      clientName: String(cotacao.client_name || ''),
      clientCpfCnpj: String(cotacao.client_cpf_cnpj || ''),
      clientEmail: email ? String(email) : null,
      clientPhone: telefone ? String(telefone) : null,
      clientProfile: perfilDoCliente(cd),
      clientAddress: {
        cep: cd.cep || '',
        logradouro: cd.logradouro || '',
        numero: cd.numero || '',
        complemento: cd.complemento || '',
        bairro: cd.bairro || '',
        cidade: cd.cidade || '',
        uf: cd.uf || '',
        dataNascimento: cd.dataNascto || diaISO(cliente.birth_date) || '',
        oab: cd.oab || '',
        source: 'duolife_net4life',
      },
      status: String(cotacao.status || ''),
      valorTotal: Number(cotacao.premio_calculado) || 0,
      contratoPdf: params.contratoPdf || cd.contratoPdf || null,
      linkBoleto: params.linkBoleto || cd.linkBoleto || null,
      docToken: params.docToken || cd.contratoToken || null,
      worksystemRef: cd.worksystemRef || null,
      ...(comVenda ? { sale } : {}),
      ...(params.motivo ? { cancelReason: params.motivo } : {}),
    };

    // Grava antes de enviar: se o WorkSystem estiver fora do ar, o evento fica pendente em vez de se perder.
    let eventoId: string | null = null;
    try {
      const [criado] = await sql<{ id: string }[]>`
        INSERT INTO worksystem_events (cotacao_id, event, payload)
        VALUES (${String(cotacao.id)}, ${event}, ${JSON.stringify(payload)}::text::jsonb)
        RETURNING id
      `;
      eventoId = criado?.id ?? null;
    } catch (err) {
      logger.warn({ err, event, cotacaoId }, 'worksystem-sync.sem-registro');
    }

    const resultado = await postarEvento(cfg, payload);
    if (eventoId) {
      await registrarResultado(eventoId, 0, resultado, { event, cotacaoId });
      // Aproveita para reenviar o que ficou para trás (não depende de agendador externo).
      void drainWorkSystemEvents(5).catch((err) => logger.warn({ err }, 'worksystem-sync.reenvio-falhou'));
    } else if (!resultado.ok) {
      logger.warn({ status: resultado.status, event, cotacaoId, erro: resultado.erro }, 'worksystem-sync.failed');
    }
  } catch (err) {
    logger.warn({ err, event, cotacaoId }, 'worksystem-sync.failed');
  }
}
