# Roteiro de sandbox — split de pagamentos Asaas

Objetivo: provar, no **sandbox do Asaas**, tudo que os testes automáticos só simulam, **antes** de ligar o split em produção.
Regra de ouro: com a chave geral e a chave da tabela **desligadas**, nada muda nas cobranças (payload idêntico ao de hoje).

> Pré-requisito do ambiente: a base usada para o teste é a de homologação/sandbox. **Nunca** rodar este roteiro apontando para o banco de produção.
> As chaves de API (Duolife e parceiros) nunca são gravadas nem logadas; o sistema usa só a chave da Duolife.

## 0. Preparar o sandbox (depende do Asaas / Carlos)

| # | Ação | Onde | Resultado esperado |
|---|------|------|--------------------|
| 0.1 | Habilitar split na conta principal | Asaas sandbox › Integrações › Segurança | Conta aceita `split` em `POST /payments` |
| 0.2 | Permissão de leitura de subcontas na chave da Duolife (`SUB_ACCOUNT:READ`) | Asaas sandbox › chave de API | `GET /accounts?walletId=` responde (senão a carteira fica só "Formato válido") |
| 0.3 | Criar a **subconta KEV** sob a conta Duolife | Asaas sandbox › Subcontas | Anotar o `walletId` da KEV |
| 0.4 | Criar uma **conta de corretora de teste** (fora do arranjo) | Asaas sandbox | Anotar o `walletId` |
| 0.5 | Criar a **conta Net4Life** (corretagem) e, sob ela, a **subconta ADM** | Asaas sandbox | Anotar os dois `walletId` |
| 0.6 | Pedir ao suporte do Asaas a **lista de carteiras autorizadas** para contas fora do arranjo (corretora, Net4Life, ADM) | Suporte Asaas | Split para essas carteiras não é recusado |

Em todos os passos abaixo, ao final de cada item, anotar: **passou / falhou / observação**.

## 1. Cadastrar carteiras e rotas (tela `/admin/split`)

1. Seção **Carteiras**: cadastrar "KEV", "Net4Life Corretagem" e "Net4Life Adm" (walletIds do passo 0).
   - KEV deve ficar **"Subconta verificada no Asaas"**; as demais, **"Formato válido"** (estão fora do arranjo da Duolife).
2. No cadastro de uma **corretora** e de um **parceiro** de teste, preencher "Carteira Asaas (walletId)". Salvar.
3. Seção **Produtos e tabelas** › RC Advogados (tabela publicada): para cada beneficiário escolher o destino
   (Duolife = conta que emite; KEV = carteira KEV; Net4Life Adm = carteira ADM; corretagem = **corretora da venda**; parceiro = **parceiro da venda**).
4. Conferir o **checklist de prontidão**: botão "Ligar split" só habilita sem pendências.
5. Conferir que **outro produto** e **outra versão da tabela** continuam **desligados** e sem rotas (independência).
6. **Carteira repetida:** tentar cadastrar o walletId da ADM como carteira de uma corretora → deve ser **recusado** ("já é usada por …").
7. **Formato inválido** (texto qualquer) → recusado.

## 2. Simulador

Em "Simulador": RC Advogados, plano, desconto, parcelas e forma de pagamento.
Conferir: a tabela "beneficiário → destino → R$" **soma o valor da parcela** e bate com o demonstrativo do preço;
o texto diz "O split seria aplicado" (ou o motivo de não aplicar, ex.: parte da Duolife não cobre a taxa estimada).

## 3. Emissões (ligar chave geral + tabela)

Ligar a **chave geral** e a **tabela** do RC Advogados. Para cada caso, após emitir, consultar `GET /v3/payments/{id}` no Asaas e conferir o campo `split`:

| Caso | O que conferir |
|------|----------------|
| Boleto à vista | `split` com os walletIds esperados e `fixedValue` por destino; o que sobra fica na Duolife (que arca com a taxa do Asaas) |
| 4x (v2: entrada + saldo) | entrada e cada parcela do saldo com `fixedValue` **proporcional ao valor da cobrança**; soma dos repasses ≤ valor da cobrança |
| Cartão de crédito | idem; conferir que a taxa estimada não deixa a parte da Duolife negativa |
| Carteira repetida em dois destinos (Net4Life corretagem + ADM) | **uma única entrada** somada para a mesma carteira |

Registrar também em `asaas_split_log` (ou `/admin/split` › Revisão) que cada emissão ficou `aplicado`.

## 4. Pagamento e webhook

Pagar a cobrança de teste no sandbox. Conferir:
- evento `PAYMENT_SPLIT_DONE` recebido (Auditoria de webhooks) e **sem** alterar parcelas/cotações (o webhook de split só registra);
- **confirmar o formato real do payload** (onde vem o id do split) e ajustar `src/lib/split/webhook.ts` se divergir do que foi assumido;
- saldo nas carteiras (KEV, corretora, ADM) bate com os `fixedValue`.

## 5. Falhas esperadas (devem cair em "Revisão", cliente continua podendo pagar)

1. **walletId inexistente/fora da lista:** forçar uma rota com carteira inválida (ex.: carteira de outra conta não autorizada). O Asaas recusa → o sistema **reemite sem split** e a cobrança aparece em **Revisão** (`split_recusado`).
2. **Confirmar no sandbox se o Asaas rejeita walletId inexistente já na criação** (ou só no pagamento). Anotar a resposta exata: isso decide se "carteira digitada errada" é pega na emissão ou só depois.
3. Marcar o caso como **resolvido** com uma nota; ele some da lista.

## 6. Convivência com fluxos existentes

1. **Transferir** uma venda com split em aberto para outro parceiro → deve **bloquear (409)** com a mensagem pedindo cancelar e gerar de novo.
2. **Editar o valor** de uma cobrança à vista com split (Admin › Cotação › Cobrança) → o split é recalculado e enviado junto; conferir no Asaas. Em caso em que o split deixaria de caber → "recriar cobrança", sem tocar no Asaas.
3. **Comissão:** após o pagamento, a comissão da venda aparece como **"Pago via split"** em `/admin/comissoes` e **não** entra em "A Receber".
4. **Inadimplência (BR-031):** cancelar por inadimplência uma venda com comissão via split → a comissão **continua "Pago via split"** (não vira "Estornada"). Uma venda **sem** split segue sendo estornada como hoje.
5. **Trocar a carteira** de uma corretora que tem cobrança em aberto → o aviso "N cobranças em aberto continuarão repassando para a carteira anterior" aparece.
6. **Reativação por cancelamento indevido:** reativar um contrato (Admin › Cancelamentos indevidos) e conferir `split` nas parcelas restantes (repasse proporcional ao valor da parcela, com `installments` = total original do contrato).

## 7. Venda sem carteira

1. Ligar **"Exigir carteira para vender"**. Com uma corretora **sem** walletId, tentar criar cotação/gerar cobrança de um produto com split ligado → recusa com a mensagem "…ainda não tem a carteira Asaas cadastrada e não pode comercializar…".
2. Mesma corretora vendendo **outro produto sem split** → segue normal.
3. Desligar "Exigir carteira": a venda sai **sem split** (não bloqueia).

## 8. Desligar (rollback)

1. Desligar a **tabela** do RC Advogados → emitir: o payload **não** leva `split`.
2. Ligar a tabela de novo e desligar só a **chave geral** → emitir: payload **sem** `split`.
3. Conferir que cobranças já emitidas com split continuam como estão (desligar não altera cobranças existentes).

## Fora do escopo desta versão

- Cobranças emitidas **antes** de ligar o split não recebem split (repasse manual, como hoje).
- Juros/multa de atraso pagos pelo cliente ficam na Duolife (repasses são valores fixos). **Não antecipar** recebíveis de cobranças com split sem avaliar (risco de bloqueio por divergência).
- Produtos sem tabela publicada e cotações sem snapshot nunca recebem split.
- Não há estorno de repasse (clawback): parcela não paga não repassa; comissão paga via split permanece "Pago via split" no cancelamento por inadimplência.

## Pendências que dependem de fora (resumo)

1. Habilitar split + `SUB_ACCOUNT:READ` na conta principal; criar subconta KEV e subconta ADM (passo 0).
2. Lista de carteiras autorizadas (contas fora do arranjo) no suporte do Asaas.
3. **Taxas reais** do contrato Asaas por forma de pagamento — substituem os valores **provisórios** de `split_fee_config` (BOLETO 3,00; PIX 2,00; cartão 0,49 + 4,99%).
4. Confirmar no sandbox: rejeição de walletId inexistente na criação; formato real dos webhooks `PAYMENT_SPLIT_*`.
5. Decisão do Carlos: como a equipe é avisada de um novo caso em Revisão (só a lista em `/admin/split` — como está — ou também um contador visível na home do admin).
6. **Conhecido:** o walletId da própria conta emissora não é filtrado do array de split; se alguém o colocar numa rota "carteira", o Asaas recusa e o sistema reemite sem split (cai em Revisão).

## Resultado da rodada de sandbox (2026-12-23)

Conta-mãe sandbox PJ + subcontas KEV, ADM e corretora de teste; código real do split contra o sandbox, Postgres local descartável.

| Item | Resultado |
|------|-----------|
| Migrações 001–043 do zero | passou (44 aplicadas) |
| Split vem **desabilitado** em conta nova (Integrações › Segurança › Habilitar Split, código SMS) | confirmado; com ele desabilitado o sistema reemite sem split e registra `split_recusado` (5.1 ok) |
| Carteiras KEV/ADM verificadas via `GET /accounts?walletId=` | passou ("Subconta da Duolife encontrada") |
| Boleto à vista R$ 1.200 (KEV 496,68 / corretora 368,76 / ADM 178,08 / Duolife 156,48) | `split` aceito e idêntico ao calculado |
| 3x boleto e 3x cartão (parcela R$ 400) | `split` proporcional aceito |
| walletId inexistente | **Asaas rejeita na criação** ("Wallet [...] inexistente."); sistema reemite sem split e vai para Revisão |
| Pagamento (boleto confirmado em `POST /sandbox/payment/{id}/confirm`) | splits `DONE`; saldos: KEV 496,68, corretora 368,76, ADM 178,08; Duolife 155,49 = 156,48 − taxa 0,99 (taxa fica na Duolife) |
| Cartão | pagamento `CONFIRMED`, splits `AWAITING_CREDIT` (crédito só após a liquidação do cartão) |
| Desligar tabela / chave geral | sem split (`tabela_sem_split` / `desligado`) |

| Webhooks `PAYMENT_SPLIT_DONE` (coletor temporário, já removido) | chega **um evento por destino** do split (ids `evt_…&N` distintos), **antes** de `PAYMENT_RECEIVED`; o id do split vem em `additionalInfo.splitId` (o `handleSplitEvent` já lê esse campo); o `payment` traz `split[]` com status por carteira |




## Resultado da rodada de homologação (app real em staging, 2026-12-23)

App publicado da branch `feat/split-asaas` num ambiente de homologação (Coolify, banco Postgres próprio, Asaas sandbox, webhook real).

| Item | Resultado |
|------|-----------|
| Carteiras KEV/ADM na tela `/admin/split` | "Subconta verificada no Asaas"; formato inválido e carteira repetida recusados |
| Destinos da tabela, checklist, ligar/desligar tabela | passou; com a tabela ligada os destinos ficam travados |
| Simulador (300k, 3x boleto) | KEV 165,56 / corretora 122,92 / Duolife 52,16 / ADM 59,36 = emissão real |
| Chave geral desligada | cobrança sem split (nada muda) |
| Emissão pelo app + pagamento no sandbox | split aplicado; webhooks `PAYMENT_SPLIT_DONE` x3 + `PAYMENT_RECEIVED` com assinatura válida; parcela recebida |
| 5. Carteira inexistente | Asaas recusa na criação; reemite sem split; caso aparece em Revisão e foi resolvido com nota pela tela |
| 6.1 Transferir venda com split em aberto | 409 com a mensagem de cancelar e gerar de novo |
| 6.3 Comissão | "Pago via split" em `/admin/comissoes` e fora de "A Receber" (depois da correção abaixo) |
| 6.4 BR-031 | comissão sem split estornada; via split continua "Pago via split" |
| 6.5 Trocar carteira com cobrança em aberto | aviso "1 cobrança em aberto continuará repassando para a carteira anterior" |
| 6.6 Reativação | cobrança de R$ 800 (2 parcelas) com split proporcional: KEV 331,12 / corretora 245,84 / ADM 118,72 |
| 7.1 Exigir carteira + corretora sem carteira | venda recusada com a mensagem esperada (vale só para tabela **publicada**) |
| 7.3 Exigir carteira desligado | cobrança sai sem split e o log registra `sem_carteira` |

**Bug achado e corrigido (commit 9e11088):** o log do split e a checagem de carteira gravavam o JSON com `JSON.stringify(...)::jsonb`, que o driver grava como texto. Com isso a comissão nunca ficava `via_split`. Corrigido com `sql.json`. Os testes unitários usam `sql` simulado e não pegavam.

**Não rodado nesta rodada:** 6.2 e cartão — rodados depois, na rodada local abaixo.

**Bug anterior ao split, fora do escopo (a decidir):** `insurance-ops.ts` (estorno de comissão no reembolso e na inadimplência BR-031) faz `UPDATE commissions ... updated_at = NOW()`, mas nenhuma migração cria `commissions.updated_at`. Na base atual esse estorno falha e o cancelamento por inadimplência não conclui. Na homologação foi preciso criar a coluna à mão para testar. Confirmar se a produção tem a coluna.

**Observação:** o gate de venda e o `loadPublishedPriceTable` só enxergam tabela com `status = 'published'`; a tabela da homologação estava em rascunho e foi publicada à mão para o teste.


## Rodada final local (app em `localhost`, Postgres novo, Asaas sandbox, 2026-12-23)

| Item | Resultado |
|------|-----------|
| Migrações 001–044 do zero | passou (45 registradas; `commissions.split_status` e `updated_at` existem) |
| `next build` de produção | passou |
| Suíte unitária | 1486 passando |
| Testes de integração com banco (`TEST_DATABASE_URL`) | 63 passando |
| 6.2 Editar valor à vista com split | Asaas ficou com R$ 1.100 e split recalculado proporcional (KEV 455,29 / corretora 338,03 / ADM 163,24); valor 4 → `requiresRecreate` (`nao_cobre_taxa`) |
| Cartão de crédito à vista R$ 1.200 | split enviado (KEV 496,68 / corretora 368,76 / ADM 178,08); pagamento `CONFIRMED`, repasses `AWAITING_CREDIT`; taxa R$ 24,37 coberta pela parte da Duolife |
| Cartão "Split do pagamento" no detalhe da cotação | conferido no navegador; mostra as 3 parcelas do 3x, cada uma com seus destinos |
| Regressão: transferir 409, aviso de troca de carteira, carteira repetida, exigir carteira, chave geral desligada | passou (desligada: cobrança sem `split`) |

Sem webhook nesta rodada (app local); o webhook real já foi validado na homologação.

## Rodada v2 (entrada + saldo) no sandbox — 2026-12-23

App real (`generateAsaasPaymentForQuote`, `issueBalanceForOrder`) contra o sandbox do Asaas e Postgres local descartável, com `billing_v2_enabled` e split ligados. Tabela RC 300k, 3x.

| Item | Resultado |
|------|-----------|
| Boleto 3x, entrada | Cobrança avulsa de R$ 400 com split: KEV 165,56 / corretora 122,92 / ADM 59,36 (Duolife fica com 52,16) |
| Boleto 3x, saldo | Emitido após a entrada constar paga no banco: 2 parcelas de R$ 400, cada uma com o mesmo split |
| Boleto à vista com v2 ligada | `single_v2`, cobrança única com split |
| Pix em 3x | Saiu como boleto entrada + saldo (Pix só existe à vista na v2); split igual. Pix à vista puro não testado |
| Log do split | Tudo "aplicado"; nenhum caso em Revisão |
| Baixa manual ("recebido em dinheiro") | Asaas põe os 3 repasses em `CANCELLED`: o dinheiro fica todo na Duolife. O webhook trata como Revisão |
| Pagamento após cancelamento | Evento `PAYMENT_SPLIT_DONE` de cotação cancelada/recusada vai para Revisão (teste unitário; produção tem 72 parcelas pagas nesse estado) |

**Limite:** a entrada foi marcada como paga direto no banco local, sem webhook real; o repasse efetivo após pagamento foi provado nas rodadas anteriores (boleto à vista e 3x), não neste caminho.

**Produção (leitura, 23/12):** 1.180 ordens, todas `legacy` (v2 desligada); `commissions.updated_at` não existe (migração `044`); última migração aplicada 041.
