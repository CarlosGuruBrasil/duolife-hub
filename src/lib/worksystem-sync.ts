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
  | 'quote_approved';

export async function notifyWorkSystemEvent(params: {
  event: WorkSystemEventType;
  cotacao: Record<string, any>;
  contratoPdf?: string | null;
  linkBoleto?: string | null;
  docToken?: string | null;
}) {
  const { event } = params;
  // WhatsApp independe da integração WorkSystem: dispara antes dos guards (fire and forget, nunca lança).
  void notifyWhatsappEvent({ event, cotacao: params.cotacao });
  const baseUrl = (process.env.WORKSYSTEM_API_URL || '').trim().replace(/\/+$/, '');
  const token = (process.env.WORKSYSTEM_API_TOKEN || process.env.POLICY_LOOKUP_TOKEN || '').trim();
  if (!baseUrl || !token) return;

  const cotacaoId = params.cotacao?.id;
  try {
    // Quem chama manda a linha parcial; a corretora, o CPF e o client_data vêm do banco.
    const [row] = await sql<Record<string, any>[]>`SELECT * FROM cotacoes WHERE id = ${cotacaoId} LIMIT 1`;
    const cotacao: Record<string, any> = { ...row, ...params.cotacao };
    if (!isNet4LifePartner(cotacao.partner_id, cotacao.corretora_id)) return;
    const cd = parseJsonbField<Record<string, any>>(cotacao.client_data);

    const res = await fetch(`${baseUrl}/api/integrations/duolife/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        event,
        cotacaoId: String(cotacao.id),
        partnerId: String(cotacao.partner_id),
        clientName: String(cotacao.client_name || ''),
        clientCpfCnpj: String(cotacao.client_cpf_cnpj || ''),
        clientEmail: cotacao.client_email ? String(cotacao.client_email) : null,
        clientPhone: cotacao.client_phone ? String(cotacao.client_phone) : null,
        clientAddress: {
          cep: cd.cep || '',
          logradouro: cd.logradouro || '',
          numero: cd.numero || '',
          complemento: cd.complemento || '',
          bairro: cd.bairro || '',
          cidade: cd.cidade || '',
          uf: cd.uf || '',
          dataNascimento: cd.dataNascto || '',
          oab: cd.oab || '',
          source: 'duolife_net4life',
        },
        status: String(cotacao.status || ''),
        valorTotal: Number(cotacao.premio_calculado) || 0,
        contratoPdf: params.contratoPdf || cd.contratoPdf || null,
        linkBoleto: params.linkBoleto || cd.linkBoleto || null,
        docToken: params.docToken || cd.contratoToken || null,
        worksystemRef: cd.worksystemRef || null,
      }),
      signal: AbortSignal.timeout(6000),
    });

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      logger.warn({ status: res.status, event, cotacaoId, txt }, 'worksystem-sync.rejected');
    }
  } catch (err) {
    logger.warn({ err, event, cotacaoId }, 'worksystem-sync.failed');
  }
}
