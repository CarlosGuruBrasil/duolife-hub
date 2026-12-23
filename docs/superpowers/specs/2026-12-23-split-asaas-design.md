# Split de pagamento no Asaas — Design (v2, sobre a tabela de preços)

Data: 2026-12-23 · Status: aguardando aprovação · Nenhum código escrito.
Depende de: `docs/superpowers/specs/2026-12-09-tabela-precos-por-produto-design.md` e migrações 039–041 (**só existem na `origin/main`**, não nesta branch).

## Intenção
A tabela de preços já calcula, por venda e por parcela, quanto cabe a cada beneficiário (KEV, corretor, estipulante, ADM). Hoje isso é só demonstrativo e o pagamento é manual (era "não-meta: split automático no Asaas"). Este design é o passo seguinte: na emissão da cobrança, o Asaas já reparte esses valores entre as contas. Com liga/desliga, para testar e voltar atrás sem mexer no fluxo atual.

## Fonte única dos valores
**Nenhum percentual novo.** O split reprecifica pela versão congelada na cotação (snapshot no `client_data`: `priceTableId`, desconto, sem juros — `snapshotFromClientData`) com `priceFromTable`/`computePrice`, e usa o `distributionPerInstallment` (a mesma distribuição do demonstrativo). Antimeta da tabela de preços: "uma segunda fonte de comissão convivendo com a tabela" — o split não pode violar isso.

## Quem recebe é configuração, não código (decisão de 2026-12-23)
A tabela de preços diz **quanto** cada beneficiário (`party_code`) recebe. O split diz **para onde** vai cada um, por tabela de preços (produto + versão), numa configuração editável pelo admin:

| Destino | Significa | Entra no `split`? |
|---|---|---|
| `issuer` | fica na conta que emite (Duolife) | não |
| `wallet` | uma carteira fixa do **cadastro de carteiras** (ex.: KEV, Net4Life Adm) | sim |
| `sale_corretora` | a carteira da corretora da venda (cadastro da corretora) | sim |
| `sale_partner` | a carteira do parceiro da venda (cadastro do parceiro) | sim |

Exemplo atual (RC Advogados): `kev → wallet "KEV (subconta)"`, `broker → sale_corretora`, `adm → wallet "Net4Life Adm"`, `estipulante → issuer`. Outro produto pode ter outros beneficiários e outros destinos sem mudar código.

- A rota é por **tabela de preços + `party_code`** (`price_table_id` já identifica o produto): cada produto e cada versão da sua tabela tem destinos e **liga/desliga independentes**. A tabela publicada é imutável, mas a configuração de split vive fora dela, então pode mudar sem nova versão.
- Uma **nova versão de tabela nasce desligada e sem destinos**, com botão "copiar da versão anterior" (só rotas, nunca o "ligado"): uma tabela nova pode ter outros beneficiários e deve ser revalidada antes de ligar.
- Cotações já feitas continuam usando a configuração da **tabela congelada no snapshot** delas, não a vigente hoje.
- Só dá para ligar uma tabela quando a verificação de prontidão passa: **todo** beneficiário dela com destino e toda carteira fixa cadastrada. A chave geral `split_enabled` é apenas o freio de emergência global.
- O **cadastro de carteiras** é uma agenda de endereços reaproveitável; o `walletId` de uma entrada nunca é editado (cria-se outra), então mudar o destino de um produto troca a rota dele, sem afetar os demais. A carteira da corretora/parceiro vem do cadastro de cada um, por natureza compartilhada entre produtos; o produto escolhe se usa ou não esse destino.
- Beneficiário da tabela **sem destino** nunca é ignorado em silêncio: o split não é aplicado e o motivo é registrado.
- Tela única `/admin/split`: chave geral, taxa estimada, cadastro de carteiras, configuração por produto e versão de tabela (destino de cada beneficiário, prontidão, ligar/desligar) e **simulador** ("este plano, este desconto, estas parcelas → quanto vai para cada carteira"), mais a lista de revisão.

## Objetivos
- Split automático nas cobranças novas de cotações com snapshot de tabela de preços.
- Cadastro simples: colar o `walletId` de cada conta.
- Desligável a qualquer momento; desligado = comportamento idêntico ao de hoje.

## Não-objetivos
- Cobranças já emitidas; cotações legadas (sem snapshot) — **nunca** recebem split.
- Criar subconta por API (a da KEV é criada uma vez, fora do código).
- Pagamento automático além do split; substituir o demonstrativo/livro `distribution_entries` (o split o alimenta com os eventos, não o substitui).

## Anti-objetivos
- Cliente não conseguir pagar por erro de split.
- Repasse diferente do demonstrativo da tabela, ou para carteira errada.
- Qualquer mudança no fluxo com o interruptor desligado.

## Abordagem
- Escolhida: valor fixo em reais por parcela, vindo do snapshot, arredondado a centavos.
- Descartadas: `percentualValue` (base líquida); cobrar tudo e transferir depois (Duolife seguraria dinheiro de terceiros); percentuais próprios do split (segunda fonte).

## Desenho
**Cálculo (função pura):** da distribuição por parcela do snapshot: cada beneficiário com destino diferente de `issuer` = round2 do seu valor (half-up, mesmo helper do motor). O que sobra na conta emissora = parcela − repasses = estipulante − taxa − diferença de centavos (≤ R$ 0,01 por parcela). Como todas as parcelas de um parcelamento têm a mesma distribuição, `fixedValue` por parcela basta (sem `totalFixedValue`).

**Mesma carteira em mais de um papel** (ex.: Net4Life corretora e Adm): somar numa única entrada por `walletId` (o Asaas pode recusar repetido; confirmar no sandbox).

**Trava:** a parte que sobra na Duolife (cobrança − repasses) precisa cobrir a taxa estimada do tipo (boleto/Pix/cartão, configurável). Se a distribuição exceder a parcela ou a sobra não cobrir a taxa, não aplica split e registra o motivo.

**Dados (mutáveis, fora da tabela de preços imutável):** `split_wallets` (cadastro de carteiras), `split_table_config` (liga/desliga por tabela de preços), `split_party_routes` (destino por tabela e beneficiário), `corretoras.asaas_wallet_id/_status`, `partners.asaas_wallet_id/_status`, `asaas_split_log`; chaves `split_enabled`, `split_obrigatorio`, `split_fee_config` em `system_settings` (padrão desligado).

**Aplica somente se:** chave geral `split_enabled` E split da tabela do snapshot ligado E cotação tem snapshot E todo beneficiário da tabela tem destino E as carteiras dos destinos existem. Faltando algo, a cobrança sai como hoje (e fica registrado o motivo).

**Ponto de montagem:** um módulo `split-builder` chamado onde o payload da cobrança é montado em `asaas-service.ts` e na criação da entrada do billing-v2. **Cobranças v2 entrada + saldo:** a entrada absorve o resíduo de centavos e as parcelas do saldo são iguais; cada cobrança recebe a distribuição proporcional: `round2(dist_parte × valor_da_cobrança ÷ valor_da_parcela)`.

**Falha do split:** Asaas recusa → emite sem split uma vez, grava `split_status='pendente_revisao'` com o erro; equipe acerta depois.

**Webhook:** registrar `PAYMENT_SPLIT_DONE` e eventos de divergência/bloqueio; alimentar o livro `distribution_entries` (`payout`) sem alterar status de fatura.

**Exclusão/recriação:** o Asaas apaga o split com a cobrança; a recriação remonta pelo builder (já reprecifica na `origin/main`). Estorno reverte os repasses (Asaas) → lançar `reversal`.

## Carteiras e cadastro (decisões de 2026-12-23)
- **ADM e KEV:** entram no **cadastro de carteiras** do `/admin/split` (nome + `walletId`): "Net4Life Adm" (subconta criada **sob a conta principal da Net4Life**, que recebe a parte administrativa) e "KEV (subconta da Duolife)".
- **Corretoras:** `walletId` preenchido no cadastro de cada corretora. **Obrigatório**: corretora sem carteira não pode comercializar (bloqueio de nova cotação e de geração de cobrança) até preencher.
- **Net4Life como corretora:** a **conta principal da Net4Life** recebe a corretagem; o `walletId` dela fica no cadastro da corretora Net4Life. A parte ADM vai para uma **subconta da própria Net4Life** (separada da conta principal), registrada no cadastro de carteiras. São carteiras diferentes, então normalmente não há soma de carteira repetida (a regra de somar continua valendo por segurança). Ambas são contas da Net4Life, **fora do arranjo da Duolife**.
- **Validação ao salvar (3 níveis, conforme a documentação do Asaas):** (1) formato UUID e não repetida em nenhum outro lugar (carteiras, corretoras, parceiros) → `formato_ok`; (2) se for **subconta da Duolife** (só a KEV), o sistema consulta `GET /v3/accounts?walletId=` (listar subcontas, filtro por `walletId`) e, achando, mostra "Subconta verificada no Asaas: <nome>" → `subconta_verificada`; (3) vira `confirmada` quando o Asaas aceita uma cobrança com split para a carteira. **Contas externas** (corretoras independentes, Net4Life Adm) **não têm verificação direta**: `GET /v3/wallets/` só devolve o `walletId` da conta dona da chave de API, e não há consulta de carteira de terceiro; ficam em `formato_ok` até a primeira cobrança aceita (se o Asaas recusar carteira inexistente na criação — **a confirmar no sandbox**).
- **Obrigatoriedade x liga/desliga:** o bloqueio só vale com `split_obrigatorio` ligado **e** tabela vigente do produto com split ligado cujo destino inclua `sale_corretora`/`sale_partner`. Tudo desligado = venda como hoje. Fase piloto: chave geral e a tabela de um produto ligados, `split_obrigatorio` desligado — venda de corretora sem carteira segue normal, sem split nessa venda (motivo registrado). Antes de ligar `split_obrigatorio`, uma lista mostra as corretoras/parceiros sem carteira.

## Pré-requisitos fora do código
1. Habilitar Split na conta principal (Integrações > Segurança, SMS).
2. Criar a subconta da KEV (conta-pai PJ; avaliação regulatória: 10 subcontas, R$ 2.000/subconta, 60 dias) e copiar o `walletId`.
3. Confirmar com o suporte do Asaas como as contas Adm e das corretoras (fora do arranjo) entram na lista de carteiras autorizadas.
4. Confirmar se os limites da avaliação contam splits recebidos.
5. Testar primeiro no sandbox.

## Rollout
Sandbox → uma tabela ligada com cobrança real de valor baixo → demais produtos, um a um. Desligar = chave geral ou liga/desliga da tabela; cobranças criadas seguem sozinhas.

## Base de código
Implementar numa **branch nova a partir da `origin/main`** (tem a tabela de preços e 17 commits que mudam `asaas-service.ts`; esta branch do WhatsApp não tem nada disso). Migração: próximo número livre após 041.

## Em aberto
- Taxa do Asaas por tipo de cobrança no contrato da Duolife.
- Só RC Advogados tem tabela publicada/atribuída até agora; os demais produtos não terão split até terem tabela.
