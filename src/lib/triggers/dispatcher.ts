import { sql } from '../pg';
import { logger } from '../logger';
import { sendTemplatedEmail } from '../email-service';
import { resolveWhiteLabelForContext, buildEmailWhiteLabelVariables } from '@/lib/email-whitelabel';
import { evaluateDecisionTree } from './engine';
import { getSideEffectsSuppression } from '@/lib/side-effects-guard';
import type {
  AutomationTriggerRecord,
  NoArvore,
  TriggerEvaluationContext,
  DestinatarioConfig,
} from './types';

export interface DispatchResult {
  eventType: string;
  evaluatedTriggersCount: number;
  actionsExecutedCount: number;
  /** Quantidade de e-mails efetivamente aceitos pelo provedor (enviados ou simulados em dev). */
  emailsSent: number;
  /** IDs de email_dispatch_logs dos e-mails enviados com sucesso, na ordem de envio. */
  emailLogIds: string[];
  errors: string[];
}

/**
 * Dispara um evento de domínio e avalia as árvores de decisão ativas
 */
export async function dispatchDomainEvent(
  eventType: string,
  context: TriggerEvaluationContext
): Promise<DispatchResult> {
  const result: DispatchResult = {
    eventType,
    evaluatedTriggersCount: 0,
    actionsExecutedCount: 0,
    emailsSent: 0,
    emailLogIds: [],
    errors: [],
  };

  const suppression = getSideEffectsSuppression();
  if (suppression) {
    logger.warn({ eventType, reason: suppression.reason }, 'dispatchDomainEvent: gatilhos suprimidos (reprocessamento administrativo sem disparos)');
    result.errors.push(`Suprimido: ${suppression.reason}`);
    return result;
  }

  try {
    // 1. Busca todas as árvores de decisão ativas configuradas para este evento
    let triggers = await sql<AutomationTriggerRecord[]>`
      SELECT id, code, name, description, event_type, is_active, tree_definition, created_at, updated_at
      FROM automation_triggers
      WHERE event_type = ${eventType} AND is_active = true
      ORDER BY created_at ASC
    `;

    // Se nenhuma árvore for encontrada para este evento, garante a criação das árvores padrões
    if (triggers.length === 0) {
      try {
        await ensureDefaultTriggers();
        triggers = await sql<AutomationTriggerRecord[]>`
          SELECT id, code, name, description, event_type, is_active, tree_definition, created_at, updated_at
          FROM automation_triggers
          WHERE event_type = ${eventType} AND is_active = true
          ORDER BY created_at ASC
        `;
      } catch {
        // Silencia falha de inserção
      }
    }

    result.evaluatedTriggersCount = triggers.length;

    for (const trigger of triggers) {
      const nos: NoArvore[] = trigger.tree_definition?.nos || [];
      if (nos.length === 0) continue;

      const { evaluatedNodes, executableActions } = evaluateDecisionTree(nos, context);

      const actionsExecutedLogs: Array<{
        nodeId: string;
        tipo: NoArvore['tipo'];
        status: 'success' | 'failed' | 'skipped';
        output?: any;
        error?: string;
      }> = [];

      let hasActionError = false;

      // 2. Executa as ações que passaram nos critérios da árvore
      for (const actionNode of executableActions) {
        try {
          if (actionNode.tipo === 'ACAO_EMAIL') {
            const config = actionNode.configuracao || {};
            const templateCode = config.template_id || 'boas_vindas';

            // Resolve White-Label hierárquico para o contexto
            let wlVars: Record<string, any> = {};
            let fromName: string | undefined = undefined;
            let replyTo: string | undefined = undefined;
            try {
              const { whiteLabel, partnerEmail } = await resolveWhiteLabelForContext(context);
              const built = buildEmailWhiteLabelVariables(whiteLabel, partnerEmail);
              wlVars = built;
              fromName = built.from_name;
              replyTo = built.reply_to;
            } catch (wlErr) {
              logger.warn({ wlErr, contextId: context.contextId }, 'Falha ao resolver White-Label para e-mail');
            }

            // Resolve destinatários
            const recipientsToDispatch: Array<{ email: string; nome?: string }> = [];

            const destList: DestinatarioConfig[] =
              config.destinatarios && config.destinatarios.length > 0
                ? config.destinatarios
                : [
                    {
                      destinatario_tipo: (config.destinatario_tipo as any) || 'CLIENTE',
                      destinatario_email: config.destinatario_email,
                      destinatario_nome: config.destinatario_nome,
                    },
                  ];

            const suprimidos = new Set(context.suprimirDestinatarios || []);

            for (const d of destList) {
              if (suprimidos.has(d.destinatario_tipo)) {
                continue;
              }
              if (d.destinatario_tipo === 'CLIENTE') {
                if (context.cliente?.email) {
                  recipientsToDispatch.push({
                    email: context.cliente.email,
                    nome: context.cliente.nome || 'Cliente',
                  });
                } else if (context.usuario?.email) {
                  recipientsToDispatch.push({
                    email: context.usuario.email,
                    nome: context.usuario.nome || 'Usuário',
                  });
                }
              } else if (d.destinatario_tipo === 'VENDEDOR') {
                const vendEmail = context.vendedor?.email || context.parceiro?.email;
                const vendNome = context.vendedor?.nome || context.parceiro?.nome || 'Vendedor';
                if (vendEmail) {
                  recipientsToDispatch.push({
                    email: vendEmail,
                    nome: vendNome,
                  });
                }
              } else if (d.destinatario_tipo === 'PARCEIRO') {
                if (context.parceiro?.email) {
                  recipientsToDispatch.push({
                    email: context.parceiro.email,
                    nome: context.parceiro.nome || 'Parceiro',
                  });
                }
                // Se a proposta possuir vendedor específico com e-mail diferente, garante entrega também para o vendedor
                if (context.vendedor?.email && context.vendedor.email !== context.parceiro?.email) {
                  recipientsToDispatch.push({
                    email: context.vendedor.email,
                    nome: context.vendedor.nome || 'Vendedor',
                  });
                }
              } else if (d.destinatario_tipo === 'ADMIN') {
                recipientsToDispatch.push({
                  email: d.destinatario_email || process.env.BOOTSTRAP_ADMIN_EMAIL || 'admin@duolife.com.br',
                  nome: d.destinatario_nome || 'Operação DuoLife',
                });
              } else if (d.destinatario_tipo === 'PERSONALIZADO' && d.destinatario_email) {
                recipientsToDispatch.push({
                  email: d.destinatario_email,
                  nome: d.destinatario_nome || 'Destinatário',
                });
              }
            }

            // Fallback para quando o evento for de usuário direto e não houver destinatário explícito
            if (recipientsToDispatch.length === 0 && context.usuario?.email) {
              recipientsToDispatch.push({
                email: context.usuario.email,
                nome: context.usuario.nome || 'Usuário',
              });
            }

            // URL base da aplicação
            const appBaseUrl = (
              process.env.NEXT_PUBLIC_APP_URL ||
              process.env.APP_URL ||
              'https://duolife.com.br'
            ).replace(/\/$/, '');

            const resolvedLinkAssinatura =
              context.dados?.link_assinatura ||
              context.dados?.signUrl ||
              context.dados?.sign_url ||
              context.dados?.link_contrato ||
              '';

            const resolvedLinkProposta =
              context.dados?.link_proposta ||
              context.dados?.proposta_url ||
              resolvedLinkAssinatura ||
              (context.cotacao?.id ? `${appBaseUrl}/contratar/${context.cotacao.id}` : '');

            // Variáveis formatadas para o template
            const templateVars: Record<string, any> = {
              nome: context.usuario?.nome || context.cliente?.nome || context.vendedor?.nome || context.parceiro?.nome || 'Cliente',
              email: context.usuario?.email || context.cliente?.email || context.vendedor?.email || context.parceiro?.email || '',
              cliente_nome: context.cliente?.nome || 'Cliente',
              cliente_email: context.cliente?.email || '',
              cliente_documento: context.cliente?.documento,
              cliente_telefone: context.cliente?.telefone,
              vendedor_nome: context.vendedor?.nome || context.parceiro?.nome || 'Vendedor',
              vendedor_email: context.vendedor?.email || context.parceiro?.email || '',
              documento: context.cliente?.documento,
              telefone: context.cliente?.telefone,
              cotacao_id: context.cotacao?.id,
              apolice_numero: context.dados?.apolice_numero || context.dados?.policyNumber || (context.cotacao?.id ? `DL-RC-${context.cotacao.id.slice(0, 8).toUpperCase()}` : ''),
              valor: context.cotacao?.premio_final
                ? context.cotacao.premio_final.toLocaleString('pt-BR', { minimumFractionDigits: 2 })
                : context.transacao?.valor
                ? context.transacao.valor.toLocaleString('pt-BR', { minimumFractionDigits: 2 })
                : '0,00',
              valor_parcela: context.dados?.valorParcela || (context.transacao?.valor ? context.transacao.valor.toLocaleString('pt-BR', { minimumFractionDigits: 2 }) : undefined),
              cobertura: context.cotacao?.cobertura
                ? context.cotacao.cobertura.toLocaleString('pt-BR', { minimumFractionDigits: 2 })
                : '100.000,00',
              produto_nome: context.cotacao?.produto_nome || 'Seguro RC Profissional',
              link_proposta: resolvedLinkProposta,
              link_assinatura: resolvedLinkAssinatura || resolvedLinkProposta,
              link_contrato: resolvedLinkAssinatura || resolvedLinkProposta,
              sign_url: resolvedLinkAssinatura || resolvedLinkProposta,
              link_fatura: context.transacao?.link_fatura || '',
              vencimento: context.transacao?.vencimento || '',
              data_vencimento: context.transacao?.vencimento || '',
              forma_pagamento: context.transacao?.forma_pagamento || context.dados?.forma_pagamento || 'UNDEFINED',
              forma_pagamento_texto: context.dados?.forma_pagamento_texto || (
                (context.transacao?.forma_pagamento || context.dados?.forma_pagamento) === 'BOLETO'
                  ? 'Boleto Bancário (com PIX)'
                  : (context.transacao?.forma_pagamento || context.dados?.forma_pagamento) === 'PIX'
                  ? 'PIX Instantâneo'
                  : (context.transacao?.forma_pagamento || context.dados?.forma_pagamento) === 'CREDIT_CARD'
                  ? 'Cartão de Crédito'
                  : 'Fatura (Cartão de Crédito, Boleto ou PIX)'
              ),
              parceiro_nome: context.parceiro?.nome || wlVars.empresa_nome || 'DuoLife',
              codigo_venda: context.parceiro?.codigoVenda || '',
              link_reset: context.dados?.link_reset || context.dados?.reset_url || '',
              reset_url: context.dados?.link_reset || context.dados?.reset_url || '',
              tempo_expiracao: context.dados?.tempo_expiracao || '1 hora',
              ...(context.dados || {}),
            };

            for (const r of recipientsToDispatch) {
              const emailResult = await sendTemplatedEmail({
                templateCode,
                to: r.email,
                toName: r.nome,
                fromName,
                replyTo,
                variables: {
                  ...wlVars,
                  ...templateVars,
                  nome: r.nome,
                  email: r.email,
                },
                metadata: {
                  triggerId: trigger.id,
                  nodeId: actionNode.id,
                  eventType,
                  contextId: context.contextId,
                },
              });

              if (emailResult.success) {
                result.emailsSent++;
                if (emailResult.logId) result.emailLogIds.push(emailResult.logId);
              } else {
                hasActionError = true;
                result.errors.push(`Falha no envio do e-mail (${templateCode}) para ${r.email}: ${emailResult.error}`);
              }
            }

            actionsExecutedLogs.push({
              nodeId: actionNode.id,
              tipo: 'ACAO_EMAIL',
              status: hasActionError ? 'failed' : 'success',
              output: { recipientsCount: recipientsToDispatch.length, templateCode },
            });

            if (!hasActionError) {
              result.actionsExecutedCount++;
            }
          } else if (actionNode.tipo === 'ACAO_STATUS') {
            const config = actionNode.configuracao || {};
            const novoStatus = config.status;

            if (novoStatus && context.cotacao?.id) {
              await sql`
                UPDATE cotacoes
                SET status = ${novoStatus}, updated_at = NOW()
                WHERE id = ${context.cotacao.id}
              `;
            }

            actionsExecutedLogs.push({
              nodeId: actionNode.id,
              tipo: 'ACAO_STATUS',
              status: 'success',
              output: { novoStatus, cotacaoId: context.cotacao?.id },
            });

            result.actionsExecutedCount++;
          } else if (actionNode.tipo === 'ACAO_WEBHOOK') {
            const config = actionNode.configuracao || {};
            const url = config.webhook_url;

            if (url) {
              const webhookRes = await fetch(url, {
                method: config.webhook_method || 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  ...(config.webhook_headers || {}),
                },
                body: JSON.stringify({
                  eventType,
                  contextId: context.contextId,
                  triggerCode: trigger.code,
                  timestamp: new Date().toISOString(),
                  context,
                }),
                signal: AbortSignal.timeout(10000),
              });

              if (!webhookRes.ok) {
                const text = await webhookRes.text().catch(() => '');
                throw new Error(`Webhook retornou HTTP ${webhookRes.status}: ${text.slice(0, 100)}`);
              }
            }

            actionsExecutedLogs.push({
              nodeId: actionNode.id,
              tipo: 'ACAO_WEBHOOK',
              status: 'success',
              output: { url },
            });

            result.actionsExecutedCount++;
          }
        } catch (actionErr: any) {
          hasActionError = true;
          const msg = actionErr?.message || String(actionErr);
          result.errors.push(`Erro na ação ${actionNode.id} (${actionNode.tipo}): ${msg}`);
          actionsExecutedLogs.push({
            nodeId: actionNode.id,
            tipo: actionNode.tipo,
            status: 'failed',
            error: msg,
          });
        }
      }

      // 3. Salva log de auditoria da árvore
      const finalStatus =
        executableActions.length === 0
          ? 'no_action'
          : hasActionError
          ? 'partial'
          : 'success';

      await sql`
        INSERT INTO automation_trigger_logs (
          trigger_id, event_type, context_id, context_data, evaluated_nodes, actions_executed, status, error_message
        ) VALUES (
          ${trigger.id},
          ${eventType},
          ${context.contextId || null},
          ${sql.json(context as any)},
          ${sql.json(evaluatedNodes as any)},
          ${sql.json(actionsExecutedLogs as any)},
          ${finalStatus},
          ${result.errors.length > 0 ? result.errors.join('; ') : null}
        )
      `;
    }
  } catch (err: any) {
    logger.error({ err, eventType }, 'Erro geral no despacho de gatilhos automáticos');
    result.errors.push(err?.message || String(err));
  }

  return result;
}

function buildSingleEmailTrigger(opts: {
  code: string;
  name: string;
  description: string;
  eventType: string;
  eventLabel: string;
  actionTitle: string;
  templateId: string;
  recipient: DestinatarioConfig['destinatario_tipo'];
}) {
  const rootId = `root-${opts.code}`;
  return {
    code: opts.code,
    name: opts.name,
    description: opts.description,
    event_type: opts.eventType,
    tree_definition: {
      nos: [
        {
          id: rootId,
          tipo: 'GATILHO',
          titulo: opts.eventLabel,
          subtitulo: `Evento: ${opts.eventType}`,
          parentId: null,
          ativo: true,
          posicaoX: 500,
          posicaoY: 60,
          configuracao: { gatilho_codigo: opts.eventType },
        },
        {
          id: `action-email-${opts.code}`,
          tipo: 'ACAO_EMAIL',
          titulo: opts.actionTitle,
          subtitulo: `Dispara o template ${opts.templateId}`,
          parentId: rootId,
          ativo: true,
          posicaoX: 500,
          posicaoY: 220,
          configuracao: {
            template_id: opts.templateId,
            destinatarios: [{ destinatario_tipo: opts.recipient, destinatario_email: '', destinatario_nome: '' }],
          },
        },
      ],
    },
  };
}

/**
 * Cria árvores de automação padrões no banco caso não existam
 */
export async function ensureDefaultTriggers(): Promise<void> {
  const defaultTriggers = [
    {
      code: 'trigger_pagamento_confirmado',
      name: 'Fluxo Padrão — Pagamento Confirmado',
      description: 'Dispara e-mail de apólice ativa quando o pagamento é aprovado via Asaas',
      event_type: 'PAGAMENTO_CONFIRMADO',
      tree_definition: {
        nos: [
          {
            id: 'root-pagamento',
            tipo: 'GATILHO',
            titulo: 'Pagamento Confirmado',
            subtitulo: 'Evento: PAGAMENTO_CONFIRMADO',
            parentId: null,
            ativo: true,
            posicaoX: 500,
            posicaoY: 60,
            configuracao: { gatilho_codigo: 'PAGAMENTO_CONFIRMADO' },
          },
          {
            id: 'action-email-cliente',
            tipo: 'ACAO_EMAIL',
            titulo: 'Enviar E-mail de Confirmação',
            subtitulo: 'Dispara template de pagamento aprovado',
            parentId: 'root-pagamento',
            ativo: true,
            posicaoX: 500,
            posicaoY: 220,
            configuracao: {
              template_id: 'pagamento_confirmado',
              destinatarios: [
                { destinatario_tipo: 'CLIENTE', destinatario_email: '', destinatario_nome: '' },
              ],
            },
          },
        ],
      },
    },
    {
      code: 'trigger_split_em_revisao',
      name: 'Fluxo Padrão — Split em Revisão',
      description: 'Avisa a equipe quando um repasse do split de pagamentos cai em Revisão (editável: troque os destinatários aqui)',
      event_type: 'SPLIT_EM_REVISAO',
      tree_definition: {
        nos: [
          {
            id: 'root-split-revisao',
            tipo: 'GATILHO',
            titulo: 'Split em Revisão',
            subtitulo: 'Evento: SPLIT_EM_REVISAO',
            parentId: null,
            ativo: true,
            posicaoX: 500,
            posicaoY: 60,
            configuracao: { gatilho_codigo: 'SPLIT_EM_REVISAO' },
          },
          {
            id: 'action-email-split-revisao',
            tipo: 'ACAO_EMAIL',
            titulo: 'Avisar a equipe',
            subtitulo: 'Dispara template split_em_revisao',
            parentId: 'root-split-revisao',
            ativo: true,
            posicaoX: 500,
            posicaoY: 220,
            configuracao: {
              template_id: 'split_em_revisao',
              destinatarios: [
                { destinatario_tipo: 'PERSONALIZADO', destinatario_email: 'supervisor@worknetseguros.com.br', destinatario_nome: 'Supervisão Worknet' },
                { destinatario_tipo: 'PERSONALIZADO', destinatario_email: 'marketing@net4life.com.br', destinatario_nome: 'Net4Life' },
              ],
            },
          },
        ],
      },
    },
    {
      code: 'trigger_whatsapp_aviso_falhou',
      name: 'Fluxo Padrão — Aviso pelo WhatsApp não entregue',
      description: 'Avisa a equipe quando contrato ou boleto não chega ao atendimento por WhatsApp (editável: troque os destinatários aqui)',
      event_type: 'WHATSAPP_AVISO_FALHOU',
      tree_definition: {
        nos: [
          {
            id: 'root-whatsapp-aviso',
            tipo: 'GATILHO',
            titulo: 'Aviso não entregue',
            subtitulo: 'Evento: WHATSAPP_AVISO_FALHOU',
            parentId: null,
            ativo: true,
            posicaoX: 500,
            posicaoY: 60,
            configuracao: { gatilho_codigo: 'WHATSAPP_AVISO_FALHOU' },
          },
          {
            id: 'action-email-whatsapp-aviso',
            tipo: 'ACAO_EMAIL',
            titulo: 'Avisar a equipe',
            subtitulo: 'Dispara template whatsapp_aviso_falhou',
            parentId: 'root-whatsapp-aviso',
            ativo: true,
            posicaoX: 500,
            posicaoY: 220,
            configuracao: {
              template_id: 'whatsapp_aviso_falhou',
              destinatarios: [
                { destinatario_tipo: 'PERSONALIZADO', destinatario_email: 'supervisor@worknetseguros.com.br', destinatario_nome: 'Supervisão Worknet' },
                { destinatario_tipo: 'PERSONALIZADO', destinatario_email: 'marketing@net4life.com.br', destinatario_nome: 'Net4Life' },
              ],
            },
          },
        ],
      },
    },
    {
      code: 'trigger_contrato_assinado',
      name: 'Fluxo Padrão — Contrato Assinado ZapSign',
      description: 'Dispara confirmação de assinatura para o cliente e notificação para o vendedor/parceiro',
      event_type: 'CONTRATO_ASSINADO',
      tree_definition: {
        nos: [
          {
            id: 'root-contrato',
            tipo: 'GATILHO',
            titulo: 'Contrato Assinado',
            subtitulo: 'Evento: CONTRATO_ASSINADO',
            parentId: null,
            ativo: true,
            posicaoX: 500,
            posicaoY: 60,
            configuracao: { gatilho_codigo: 'CONTRATO_ASSINADO' },
          },
          {
            id: 'action-email-contrato',
            tipo: 'ACAO_EMAIL',
            titulo: 'Enviar Confirmação ao Cliente',
            subtitulo: 'Dispara template de contrato assinado ao segurado',
            parentId: 'root-contrato',
            ativo: true,
            posicaoX: 340,
            posicaoY: 220,
            configuracao: {
              template_id: 'contrato_assinado',
              destinatarios: [
                { destinatario_tipo: 'CLIENTE', destinatario_email: '', destinatario_nome: '' },
              ],
            },
          },
          {
            id: 'action-email-vendedor',
            tipo: 'ACAO_EMAIL',
            titulo: 'Notificar Vendedor da Assinatura',
            subtitulo: 'Dispara aviso de contrato assinado para o consultor/corretora',
            parentId: 'root-contrato',
            ativo: true,
            posicaoX: 660,
            posicaoY: 220,
            configuracao: {
              template_id: 'contrato_assinado_vendedor',
              destinatarios: [
                { destinatario_tipo: 'VENDEDOR', destinatario_email: '', destinatario_nome: '' },
                { destinatario_tipo: 'PARCEIRO', destinatario_email: '', destinatario_nome: '' },
              ],
            },
          },
        ],
      },
    },
    {
      code: 'trigger_fatura_gerada',
      name: 'Fluxo Padrão — Fatura Gerada Asaas',
      description: 'Dispara e-mail com link do boleto e PIX para o cliente assim que a cobrança é emitida',
      event_type: 'FATURA_GERADA',
      tree_definition: {
        nos: [
          {
            id: 'root-fatura',
            tipo: 'GATILHO',
            titulo: 'Fatura Gerada',
            subtitulo: 'Evento: FATURA_GERADA',
            parentId: null,
            ativo: true,
            posicaoX: 500,
            posicaoY: 60,
            configuracao: { gatilho_codigo: 'FATURA_GERADA' },
          },
          {
            id: 'action-email-fatura',
            tipo: 'ACAO_EMAIL',
            titulo: 'Enviar Boleto e PIX ao Segurado',
            subtitulo: 'Dispara template de fatura com link',
            parentId: 'root-fatura',
            ativo: true,
            posicaoX: 500,
            posicaoY: 220,
            configuracao: {
              template_id: 'fatura_gerada',
              destinatarios: [
                { destinatario_tipo: 'CLIENTE', destinatario_email: '', destinatario_nome: '' },
              ],
            },
          },
        ],
      },
    },
    {
      code: 'trigger_cotacao_gerada',
      name: 'Fluxo Padrão — Nova Cotação Gerada',
      description: 'Envia proposta detalhada para o cliente quando a cotação é criada',
      event_type: 'COTACAO_CRIADA',
      tree_definition: {
        nos: [
          {
            id: 'root-cotacao',
            tipo: 'GATILHO',
            titulo: 'Cotação Gerada',
            subtitulo: 'Evento: COTACAO_CRIADA',
            parentId: null,
            ativo: true,
            posicaoX: 500,
            posicaoY: 60,
            configuracao: { gatilho_codigo: 'COTACAO_CRIADA' },
          },
          {
            id: 'action-email-proposta',
            tipo: 'ACAO_EMAIL',
            titulo: 'Enviar Proposta ao Cliente',
            subtitulo: 'Dispara template de cotação com link',
            parentId: 'root-cotacao',
            ativo: true,
            posicaoX: 500,
            posicaoY: 220,
            configuracao: {
              template_id: 'cotacao_gerada',
              destinatarios: [
                { destinatario_tipo: 'CLIENTE', destinatario_email: '', destinatario_nome: '' },
              ],
            },
          },
        ],
      },
    },
    {
      code: 'trigger_recuperar_senha',
      name: 'Fluxo Padrão — Recuperação de Senha',
      description: 'Dispara e-mail com link de redefinição de senha quando solicitado pelo usuário',
      event_type: 'RECUPERAR_SENHA',
      tree_definition: {
        nos: [
          {
            id: 'root-recuperar-senha',
            tipo: 'GATILHO',
            titulo: 'Solicitação de Reset de Senha',
            subtitulo: 'Evento: RECUPERAR_SENHA',
            parentId: null,
            ativo: true,
            posicaoX: 500,
            posicaoY: 60,
            configuracao: { gatilho_codigo: 'RECUPERAR_SENHA' },
          },
          {
            id: 'action-email-reset',
            tipo: 'ACAO_EMAIL',
            titulo: 'Enviar E-mail de Redefinição',
            subtitulo: 'Dispara template com o link seguro',
            parentId: 'root-recuperar-senha',
            ativo: true,
            posicaoX: 500,
            posicaoY: 220,
            configuracao: {
              template_id: 'recuperacao_senha',
              destinatarios: [
                { destinatario_tipo: 'CLIENTE', destinatario_email: '', destinatario_nome: '' },
              ],
            },
          },
        ],
      },
    },
    {
      code: 'trigger_proposta_criada',
      name: 'Fluxo Padrão — Proposta Criada / Envio de Contrato',
      description: 'Dispara e-mail com o link de assinatura digital da ZapSign para o cliente assim que o contrato é gerado',
      event_type: 'PROPOSTA_CRIADA',
      tree_definition: {
        nos: [
          {
            id: 'root-proposta',
            tipo: 'GATILHO',
            titulo: 'Proposta Criada / Contrato Gerado',
            subtitulo: 'Evento: PROPOSTA_CRIADA',
            parentId: null,
            ativo: true,
            posicaoX: 500,
            posicaoY: 60,
            configuracao: { gatilho_codigo: 'PROPOSTA_CRIADA' },
          },
          {
            id: 'action-email-proposta-cliente',
            tipo: 'ACAO_EMAIL',
            titulo: 'Enviar Contrato ao Cliente para Assinatura',
            subtitulo: 'Dispara template com link de assinatura ZapSign',
            parentId: 'root-proposta',
            ativo: true,
            posicaoX: 500,
            posicaoY: 220,
            configuracao: {
              template_id: 'proposta_criada',
              destinatarios: [
                { destinatario_tipo: 'CLIENTE', destinatario_email: '', destinatario_nome: '' },
              ],
            },
          },
        ],
      },
    },
    // E-mails que antes eram disparados direto no código (fora de Gatilhos & Fluxos).
    // Agora nascem como árvores padrão: desativar o gatilho interrompe o envio.
    buildSingleEmailTrigger({
      code: 'trigger_apolice_a_expirar',
      name: 'Fluxo Padrão — Renovação de Apólice (Corretor)',
      description: 'Avisa o corretor responsável nas janelas D-N antes do vencimento da apólice, com link de renovação',
      eventType: 'APOLICE_A_EXPIRAR',
      eventLabel: 'Apólice a Expirar',
      actionTitle: 'Avisar Corretor da Renovação',
      templateId: 'alerta_renovacao_corretor',
      recipient: 'PARCEIRO',
    }),
    buildSingleEmailTrigger({
      code: 'trigger_fatura_a_vencer',
      name: 'Fluxo Padrão — Parcela a Vencer (Corretor)',
      description: 'Avisa o corretor responsável que uma parcela do cliente está para vencer',
      eventType: 'FATURA_A_VENCER',
      eventLabel: 'Parcela a Vencer',
      actionTitle: 'Avisar Corretor da Parcela a Vencer',
      templateId: 'alerta_fatura_a_vencer_corretor',
      recipient: 'PARCEIRO',
    }),
    buildSingleEmailTrigger({
      code: 'trigger_fatura_vencida_alerta',
      name: 'Fluxo Padrão — Inadimplência (Corretor)',
      description: 'Avisa o corretor responsável que uma parcela do cliente está em atraso',
      eventType: 'FATURA_VENCIDA_ALERTA',
      eventLabel: 'Parcela em Atraso',
      actionTitle: 'Avisar Corretor da Inadimplência',
      templateId: 'alerta_inadimplencia_corretor',
      recipient: 'PARCEIRO',
    }),
    buildSingleEmailTrigger({
      code: 'trigger_conflito_cadastral',
      name: 'Fluxo Padrão — Conflito Cadastral (Vendedor)',
      description: 'Avisa o vendedor quando uma proposta é pausada por divergência com um cadastro existente',
      eventType: 'CONFLITO_CADASTRAL_DETECTADO',
      eventLabel: 'Conflito Cadastral Detectado',
      actionTitle: 'Avisar Vendedor do Conflito',
      templateId: 'alerta_conflito_cadastral_vendedor',
      recipient: 'VENDEDOR',
    }),
    buildSingleEmailTrigger({
      code: 'trigger_convite_acesso',
      name: 'Fluxo Padrão — Convite de Acesso',
      description: 'Envia o link para o novo usuário (vendedor, parceiro ou corretora) criar a própria senha',
      eventType: 'CONVITE_ACESSO',
      eventLabel: 'Convite de Acesso',
      actionTitle: 'Enviar Link de Criação de Senha',
      templateId: 'convite_acesso',
      recipient: 'CLIENTE',
    }),
  ];

  for (const trig of defaultTriggers) {
    await sql`
      INSERT INTO automation_triggers (code, name, description, event_type, is_active, tree_definition)
      VALUES (
        ${trig.code},
        ${trig.name},
        ${trig.description},
        ${trig.event_type},
        true,
        ${sql.json(trig.tree_definition)}
      )
      ON CONFLICT (code) DO NOTHING
    `;
  }

  // Migração idempotente: enriquece a árvore ativa de CONTRATO_ASSINADO com o nó de notificação ao vendedor/parceiro
  try {
    const [activeTrigger] = await sql<AutomationTriggerRecord[]>`
      SELECT id, tree_definition FROM automation_triggers WHERE code = 'trigger_contrato_assinado' LIMIT 1
    `;
    if (activeTrigger && activeTrigger.tree_definition?.nos) {
      const nos: NoArvore[] = activeTrigger.tree_definition.nos;
      const hasVendedorAction = nos.some(
        (n) =>
          n.id === 'action-email-vendedor' ||
          n.configuracao?.template_id === 'contrato_assinado_vendedor' ||
          n.configuracao?.destinatarios?.some((d) => d.destinatario_tipo === 'VENDEDOR')
      );

      if (!hasVendedorAction) {
        const rootNode = nos.find((n) => n.tipo === 'GATILHO') || nos[0];
        nos.push({
          id: 'action-email-vendedor',
          tipo: 'ACAO_EMAIL',
          titulo: 'Notificar Vendedor da Assinatura',
          subtitulo: 'Dispara aviso de contrato assinado para o consultor/corretora',
          parentId: rootNode ? rootNode.id : null,
          ativo: true,
          posicaoX: 660,
          posicaoY: 220,
          configuracao: {
            template_id: 'contrato_assinado_vendedor',
            destinatarios: [
              { destinatario_tipo: 'VENDEDOR', destinatario_email: '', destinatario_nome: '' },
              { destinatario_tipo: 'PARCEIRO', destinatario_email: '', destinatario_nome: '' },
            ],
          },
        });

        await sql`
          UPDATE automation_triggers
          SET tree_definition = ${sql.json({ nos } as any)}, updated_at = NOW()
          WHERE id = ${activeTrigger.id}
        `;
      }
    }
  } catch (migErr) {
    logger.error({ migErr }, 'Falha na migracao de trigger_contrato_assinado para o vendedor');
  }
}
