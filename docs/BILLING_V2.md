# Arquitetura de Cobranças v2 (Asaas) — DuoLife Hub

> Branch: `feature/asaas-billing-v2`. Estado: **implementado, desligado por padrão, pendente de homologação no sandbox do Asaas.**
> Ativação: `system_settings.billing_v2_enabled = 'true'` (ou `BILLING_V2_ENABLED=true`). Com a chave desligada, toda nova cobrança segue o fluxo legado inalterado.

## 1. Modelos coexistentes (`payment_orders.billing_model`)

| Valor | Quando | Comportamento |
|---|---|---|
| `legacy` | Toda ordem existente (DEFAULT da migração 033) e novas ordens com a v2 desligada, modalidade `UNDEFINED` ou regeração forçada | Fluxo antigo: parcelamento nativo único do Asaas |
| `boleto_entry_balance_v2` | Boleto com 2+ pagamentos, v2 ligada | Entrada avulsa agora; saldo parcelado só após a entrada paga |
| `single_v2` | Pix (sempre à vista) ou boleto 1x, v2 ligada | Cobrança única; boleto com `daysAfterDueDateToRegistrationCancellation = 2` |
| `card_native_v2` | Cartão, v2 ligada | Parcelamento nativo do Asaas (igual ao legado), identificado para regras de cartão |

A identificação é persistida; nenhuma rotina decide o modelo pela data de criação ou pelo número de parcelas.

**Regra de permanência:** `billing_v2_enabled` só decide o modelo no momento da criação da contratação (`asaas-service.ts`, único ponto que lê a chave). Depois disso, webhook, conciliação, emissão do saldo, prazos de inadimplência e relatórios seguem exclusivamente o `billing_model` persistido. Exemplo: V2 ligada na segunda, contrato criado; V2 desligada na terça; entrada paga na quarta → o saldo é emitido pelo modelo entrada + saldo. Novas contratações após desligar → `legacy`. (Coberto por teste estático em `billing-v2-legacy-compat.test.ts`.)

**Cronograma × cobranças:** `payment_schedule_items` liga cada parcela prevista a no máximo uma cobrança emitida (índices únicos em `payment_installment_id` e `external_payment_id`). Relatórios continuam somando apenas `payment_installments` (cobranças reais); o cronograma nunca é somado junto.

## 2. Boleto parcelado (entrada + saldo)

1. Condições comerciais vêm do motor existente (`calcularPrecoServidor`, que lê o cadastro). `resolveCommercialTerms` preserva encargos já embutidos na tabela (total = parcela × n) e não reaplica juros; na divisão linear o total é o valor à vista e o resíduo de centavos vai para a entrada (somatório exato).
2. Vencimento da entrada: regra existente `calculateBillingDueDate` (vigência + 2 dias úteis, com as exceções já existentes para vigência passada).
3. Cronograma completo em `payment_schedule_items` (sequência 1 = entrada; 2..n = saldo, mensal a partir do vencimento da entrada, último dia do mês quando necessário, sem deslocar para dia útil).
4. No Asaas é criada **somente a entrada** (`POST /v3/payments`, `externalReference = cotação`, `daysAfterDueDateToRegistrationCancellation = 2`).
5. Confirmação da entrada (webhook `PAYMENT_CONFIRMED`/`PAYMENT_RECEIVED`): decisão por `decideEntryConfirmation` usando a **data efetiva** (`clientPaymentDate` > `paymentDate` > `confirmedDate`):
   - paga até vencimento + 2 dias úteis → emite o saldo (mesmo se a confirmação chegar depois);
   - paga no prazo, mas contrato cancelado pela própria rotina da entrada → confere no Asaas (`GET /payments/{id}`) e corrige o estado;
   - paga depois do prazo ou contrato cancelado por outro motivo → ocorrência para análise, sem reativação e sem saldo.
6. Saldo: `POST /v3/payments` com `installmentCount = n-1`, `installmentValue`, `daysAfterDueDateToRegistrationCancellation = 20`. IDs vinculados às parcelas previstas; `installment_number` = numeração contratual (2..n). Se o Asaas devolver vencimentos diferentes do cronograma, a DuoLife os corrige via atualização da cobrança; falha vira ocorrência.

### Idempotência, concorrência e recuperação
- Ordem reservada no banco antes de chamar o Asaas (`payment_orders.cotacao_id` é único; status `creating` com lease).
- `billing_balance_issuances` (1 linha por ordem) é a trava lógica do saldo: claim atômico com `locked_until`.
- Resultado `unknown` (timeout/5xx) nunca é repetido às cegas: a próxima tentativa lista as cobranças por `externalReference` e **adota** o que já existir; mais de um parcelamento → `needs_review` + ocorrência crítica.
- Recuperação automática no cron de lifecycle (`runBalanceIssuanceRecovery`).
- A sincronização legada desvia ordens v2 para `reconcileBillingV2Order` (que nunca remove registros).

## 3. Inadimplência (BR-031) — cancelamento interno automático, sem DELETE
- Após o fim da tolerância sem pagamento válido, o contrato é **cancelado automaticamente na DuoLife**:
  - Entrada (qualquer modelo): vencimento + 2 dias úteis. Cancela a cotação.
  - Parcelas recorrentes do **saldo v2**: vencimento + **20 dias úteis** (mesmo prazo do cancelamento do registro bancário).
  - Parcelas recorrentes de **contratos legados**: regra original de 30 dias corridos (prorrogada ao próximo dia útil) — prazos com que foram contratados.
  - Recorrente vencida (mesmo com parcelas anteriores pagas): cancela cotação e apólice e estorna comissões **internamente**.
- Antes de cancelar, o estado da cobrança é conferido no Asaas; se estiver paga/em análise, ou se o Asaas não responder, o cancelamento é adiado.
- Nada é excluído: `DELETE /v3/payments` não é usado. Parcelas vencidas mantêm o estado real (valores em atraso continuam no relatório); parcelas ainda não vencidas são encerradas administrativamente (`status = cancelled`, `admin_cancelled_at`), permanecendo no Asaas.
- Marcação para o relatório usado no cancelamento junto às seguradoras: `metadata.cancel_reason = 'delinquency'` (exibido como "Inadimplência (Regra BR-031)" em `/admin` e `/portal/pendencias-cancelamentos`), `cancellation_origin = 'duolife_automatic_br031'` e `insurer_cancellation_status = 'pending_manual'` — o cancelamento interno **não** significa que a apólice foi cancelada na seguradora.
- Nenhuma ação é executada nas seguradoras.
- Contratos cancelados internamente deixam de receber a régua de cobrança (D+1…D+15).
- Análise antifraude, estorno e chargeback não entram na varredura.

## 4. Webhooks (todos os modelos no mesmo endpoint)
- Cobrança paga não é rebaixada por evento atrasado (`OVERDUE`/`UPDATED`); só estorno/chargeback/desfazimento alteram.
- `effective_payment_date` e `bank_slip_cancelled_at` gravados (aditivos).
- Pagamento sobre cotação cancelada: **não cria venda** (não reativa); registra `pagamento_apos_cancelamento`.
- Chargeback, estorno parcial/em processamento e análise de risco: ocorrências, sem mudança contratual.
- Estorno total: modelos v2 → ocorrência para análise, sem cancelamento automático; **legado mantém o comportamento anterior** (`handleAsaasPaymentRefund`: estorna comissões e cancela venda/cotação — confirmado no código).
- Chargeback: modelos v2 → ocorrência para análise, sem cancelamento; legado → apenas ocorrência adicional (o legado nunca tratou chargeback; nenhum estado é alterado).

## 5. Cartão e troca de modalidade
- Regras prontas e testadas: classificação de tentativas (timeout ≠ recusa), limite de 3 recusas por contratação, bloqueio de tentativa concorrente, decisão de troca (até o vencimento automática; dentro da tolerância → corretora; depois → bloqueada).
- Persistência: `card_payment_attempts`, `payment_modality_change_requests`.
- **Limitação:** o cliente paga cartão na fatura hospedada (`invoiceUrl`); recusas comuns não geram webhook. Contagem completa exige `POST /v3/payments/{id}/payWithCreditCard` (escopo PCI) — decisão pendente. A emissão da nova cobrança na troca não está ligada a rotas/UI.

## 6. Ocorrências (`financial_occurrences`)
Deduplicadas por `dedup_key`; coluna `ticket_id` reservada para o futuro sistema de chamados.

## 7. Histórico
Rotinas de manutenção que ainda removem linhas locais (regerar cobrança legada, correção de contrato, exclusão de boleto pelo admin, expurgos do sync) copiam antes as linhas para `financial_record_archive`. Ordens v2 são bloqueadas nessas rotinas (e protegidas por `ON DELETE RESTRICT`).

## 8. Limitações / pendências de homologação
- `daysAfterDueDateToRegistrationCancellation` conta **dias úteis** (confirmado pelo responsável). Validar no sandbox o comportamento efetivo.
- Pix embutido no boleto após cancelamento do registro: não documentado; tratado pelo fluxo de pagamento após cancelamento.
- Comportamento do Asaas para vencimentos em dia não útil e meses curtos no parcelamento: validar no sandbox (a DuoLife corrige divergências).
- `updateAsaasPayment` usa `POST /v3/payments/{id}` (implementação existente): confirmar no sandbox.
- Feriados: apenas nacionais (`business-days.ts`; Carnaval considerado só na terça-feira).
- Ambientes com `ALLOW_RUNTIME_SCHEMA=true` não criam as tabelas novas: aplicar `node scripts/migrate.mjs`.
- Contratos legados cancelados: sem DELETE, parcelas não vencidas continuam pagáveis no Asaas; pagamento posterior vira ocorrência (sem reativação).

## 9. Implantação (após homologação; nada disso foi executado)
1. Backup do banco.
2. Deploy do código com a migração 033 (o `npm start` aplica migrações antes de subir; se falhar, a aplicação não sobe).
3. Com a V2 ainda desligada, rodar o lifecycle de cancelamento em **dry-run** (`runDelinquencyCancellationScan({ dryRun: true })`) e revisar a lista: a correção da BR-031 pode cancelar internamente, na primeira execução, contratos legados já vencidos além do prazo que antes eram ignorados.
4. Ligar `billing_v2_enabled` somente após homologar o fluxo completo no sandbox.
