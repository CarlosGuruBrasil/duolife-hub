# Corte da venda para a tabela de preços (RC Advogados) — design

Data: 18/12/2026 · Branch: `worktree-tabela-precos-rc-advogados` · Depende de: [tabela de preços por produto](2026-12-09-tabela-precos-por-produto-design.md) (migrações 039/040, motor `price-engine.ts`, tela admin).

## 1. Intenção

Hoje o preço que o cliente vê e paga no RC Advogados vem do Wix "Planos" (`wix_items`) e de um catálogo de reserva em código. A tabela de preços nova já existe (banco, motor, tela admin), mas **não é lida pela venda**. Este trabalho faz a tabela publicada ser a **única fonte de verdade dos valores** de venda do RC Advogados: planos, descontos, parcelas e juros. Mudar um valor na tela admin e publicar passa a mudar o que o cliente vê.

## 2. Decisões do usuário (como foram dadas)

- A tabela nova substitui o Wix como fonte dos valores de venda (o que o cliente vê).
- **Descontos em degraus de 10%: 0, 10, 20, 30 e 40%**, tanto o do vendedor quanto o do cupom. Casa com as 5 faixas da planilha oficial.
- **Não acumulativos:** ou o vendedor dá desconto, ou o cliente usa cupom; nunca os dois.
- **6x com juros de 2% a.m.** (como a planilha oficial). Hoje o Wix vende 6x sem juros, então o 6x sobe ~7,1% no total.
- **Existe a opção "6x sem juros (promoção)".**
- **Corte por partes** (recomendação aceita): primeiro em paralelo sem efeito, depois virar a chave com volta imediata, depois aposentar o Wix.
- **O site Wix continua vendendo, com a tabela própria dele, temporariamente.** O sistema está sendo refeito em React e vai usar 100% a API do DuoLife no futuro. Portanto, nesta fase a tabela nova é a única fonte de verdade **para tudo que passa pelo DuoLife** (portal, vendedores, links, MCP); as vendas que chegam do site Wix seguem com o preço do Wix até o site ser substituído.
- Os **cupons continuam no Wix** (migrá-los é outra fase). Link do parceiro continua como está (hoje 0% e 30%).
- Cupons de 5% hoje existentes no Wix (2) não se encaixam: o sistema os **recusa** ("desconto não disponível") até serem trocados no Wix.

## 3. Objetivos, não objetivos, anti-objetivos

**Objetivos:** preço do RC Advogados lido só da tabela publicada; mesma conta no servidor, no formulário e no contrato; corte reversível; nenhuma cobrança com valor errado.

**Não objetivos (fases futuras):** mudar o site Wix nem a tabela dele; a integração `/api/v1/integracao/wix/*` mantém o cálculo antigo; RC Médicos e demais ramos (continuam como estão); comissões/split no Asaas (a tabela guarda os percentuais, mas a comissão paga continua pelo mecanismo atual); migrar cupons do Wix; preço/desconto por parceiro, atribuições e promoções por escopo; apagar dados do Wix.

**Anti-objetivos (seria falha mesmo funcionando):** mudar o preço de cotação/contrato já emitido; aceitar em silêncio desconto fora das faixas; o formulário mostrar um valor e o servidor cobrar outro; ficar sem preço de venda se a tabela estiver indisponível.

## 4. Como funciona hoje (constatado no código)

- **Costura única do servidor:** `calcularPrecoServidor` em `src/lib/pricing.ts` é chamado por 11 pontos (cotação, edição de cotação, geração de contrato PDF/Gotenberg, Asaas, MCP de vendas, integração Wix, `rc-service`, cotação interna). Ele lê as strings do Wix (`parcela`, `parcela2X`…`parcela6X`) e multiplica pelo desconto; o desconto final é o **maior** entre manual (0–40 livre) e cupom (`Math.max`).
- **Formulário:** `/api/portal/planos` devolve os planos no formato Wix e `DynamicCotacaoForm`/`calcularOpcoesParcelamentoForm` refaz a conta no navegador (string × fator de desconto). `/api/portal/validar-cupom` lê o cupom do Wix. A integração Wix (`/api/v1/integracao/wix/planos`) também serve esses planos.
- **Contrato e Asaas recalculam o preço no momento da emissão** a partir do plano atual, não de um valor guardado. Logo, uma cotação criada antes do corte mudaria de preço se fosse emitida depois.

## 5. Abordagens consideradas

1. **Trocar a implementação por trás de `calcularPrecoServidor`** e fazer `/api/portal/planos` entregar a grade pronta do servidor (escolhida).
2. Reescrever cada um dos 11 chamadores para usar o motor direto — mais invasivo, mesma conta em 11 lugares, risco de divergência.
3. Manter a conta do formulário no navegador e só trocar os dados — duas contas diferentes (o 6x com juros e o arredondamento por faixa não são fator × string).

Escolha: 1. Uma conta só, no servidor, usando `computePrice` (a mesma do teste com 155 casos da planilha); o formulário só exibe a grade recebida.

## 6. Desenho

**6.1 Preço pelo servidor.** Novo módulo de leitura da tabela publicada do produto (com cache curto) e uma função que, dado plano, parcelas, desconto e opção de juros, devolve `PrecoCalculado` pelo `computePrice`. `calcularPrecoServidor` mantém a assinatura e o formato de retorno (`valorOriginal`, `descontoPercentual`, `valorDesconto`, `valorTotal`, `valorParcela`, `qtdParcelasSolicitada` → `qtdParcelas`) e, para RC Advogados com a chave ligada, usa a tabela.

**6.2 Regras de desconto (servidor é a autoridade).** Desconto do vendedor ∈ {0,10,20,30,40}; cupom ∈ {10,20,30,40} (o valor do Wix precisa ser uma faixa da tabela, senão o cupom é recusado); o link do parceiro conta como desconto do vendedor. Se houver desconto do vendedor (>0) **e** cupom, o cupom é recusado com mensagem clara (substitui o `Math.max`). Valor fora das faixas = erro, nunca arredondamento.

**6.3 Juros.** 6x com juros da tabela (2% a.m. a partir do 5x, só o 6x permitido). Promoção "6x sem juros" (decidido): **só administradores a criam**, e **durante a promoção todas as vendas** (diretas e por vendedores) são cobradas no 6x sem juros. Como a tabela publicada é imutável, a promoção **não é um campo da tabela**: é um registro à parte, editável e auditado (tipo "sem juros", parcelas afetadas, início e fim opcionais, ativa/inativa, quem criou), com uma tela de administração. Cotação criada durante a promoção guarda que foi sem juros (6.5) e mantém esse valor mesmo depois que a promoção acaba. A promoção não altera desconto nem comissão por faixa.

**6.4 Formulário.** `/api/portal/planos` passa a incluir, por plano, a grade `opcoes[desconto][parcelas] = {parcela, total}` calculada no servidor, mais as parcelas permitidas e se há promoção de 6x. O formulário e a edição de proposta usam a grade e param de multiplicar strings. O seletor de desconto do vendedor mostra só 0/10/20/30/40; o campo de cupom valida contra a regra de exclusividade. A integração Wix de planos serve os mesmos dados da tabela.

**6.5 Cotações em andamento e emitidas.** Ao criar/atualizar uma cotação pela tabela nova, grava-se no `client_data` a versão da tabela (`priceTableId`, `priceTableVersion`) e os valores calculados. Contrato e Asaas, ao recalcular, **usam a versão gravada**; cotação sem esse registro (criada antes do corte) segue pelo cálculo antigo. Assim nenhum valor já combinado muda.

**6.6 Corte por partes e chave.** Duas configurações em `system_settings`: `price_table_shadow` (modo paralelo) e `price_table_enabled` (fonte do preço). Passo 1, paralelo: toda chamada calcula pelas duas fontes, registra divergências (log estruturado) e retorna o valor do Wix; divergências esperadas são só 6x (juros) e cupom de 5%. Passo 2: `price_table_enabled` liga a tabela como fonte; desligar volta ao Wix na hora. Passo 3: depois de alguns dias estáveis, remover o caminho do Wix para preços. **Falha segura:** com a chave ligada mas sem tabela publicada (ou erro ao lê-la), cai no cálculo antigo e registra alerta, nunca devolve preço vazio.

**6.7 Admin.** A edição de planos/cupons de preço do Wix em `/api/admin/produtos/planos` deixa de ser a via de alterar valores do RC Advogados (a tela de tabela de preços é a via). Os cupons seguem como estão.

**6.8 Decisões minhas (para conferir; vieram da leitura do design por um construtor).**
- **O que a cotação congela:** a versão da tabela **e** o desconto já resolvido (percentual, origem vendedor ou cupom, código do cupom e valores calculados). Na emissão (contrato/Asaas) o cupom **não é revalidado no Wix**: vale o que foi aceito quando a cotação foi criada. Assim um cupom que expira ou esgota depois não muda um valor já combinado.
- **Chave desligada:** a chave controla só o cálculo de **cotações novas ou sem versão gravada**. Cotações já gravadas com versão da tabela continuam com os valores gravados mesmo se a chave for desligada (valores já combinados não mudam; a volta ao Wix vale daí em diante). Se um valor gravado estiver errado, corrige-se recriando a cotação, não por interruptor.
- **Passo 3 (aposentar o Wix) fica fora deste trabalho.** O leitor do Wix permanece, só para cotações antigas sem versão gravada, até elas serem emitidas ou vencerem. Remoção é uma fase posterior, quando não restar nenhuma.
- **Escopo do corte:** entram `prod-rc-001` e as chamadas que hoje caem como RC Advogados (`rc_professional_v1`, sem `flowKey`, sem produto). RC Médicos e demais ramos não mudam. O plano 200k, que só existe no catálogo de reserva, é **recusado** ("plano não disponível") com a chave ligada, porque não consta na planilha oficial.

**6.9 Origem da venda: o site Wix fica no cálculo antigo.** O cliente do site Wix vê os preços da tabela do Wix e o DuoLife recalcula o preço ao receber a venda; se esse recálculo usasse a tabela nova, o cliente veria um valor e seria cobrado outro (o 6x, por exemplo). Por isso `calcularPrecoServidor` ganha o parâmetro `origem`: vendas vindas da integração Wix (`/api/v1/integracao/wix/cotacoes` e a rota de planos que serve o site) usam o cálculo antigo; todo o resto (portal, vendedores, links públicos, MCP, edição de proposta, contrato e Asaas das cotações do DuoLife) usa a tabela. A cotação guarda a origem. O espelho do Wix (`wix_items`/sincronização de Planos e cupons) continua existindo para isso e para os cupons. Quando o React com a API do DuoLife substituir o site Wix, a origem Wix deixa de existir e o caminho antigo pode ser removido. **Consequência a aceitar:** até lá existem duas tabelas de preço vivas, e mudar um valor na tela nova **não** muda o que o site Wix mostra; alinhar o Wix é manual e fora deste trabalho. Em contrapartida, a API de planos (`/api/portal/planos`) é desenhada já como a API que o React vai consumir: a grade por desconto e parcelas, com as regras de 6.2 e 6.3, vem pronta do servidor.

## 7. Restrições

Migrações rodam sozinhas no boot de produção: este trabalho não deve exigir migração destrutiva; nenhum merge/deploy sem pedido explícito; textos de UI e erros em pt-BR; valores monetários com ≥ 4 casas internamente e cobrança arredondada uma vez a centavos (regras já em vigor no motor); o 6x subir ~7,1% deve ser comunicado a parceiros/corretores antes de ligar a chave.

## 8. Testes (resultado esperado)

- Os 155 casos da planilha oficial passam por `calcularPrecoServidor` (não só pelo motor).
- Servidor e grade do formulário dão o mesmo valor em todas as combinações plano × desconto × parcelas.
- Desconto fora das faixas, cupom + desconto do vendedor, cupom de 5%: recusados com a mensagem correta.
- Cotação com versão gravada não muda se uma nova versão for publicada; cotação antiga segue pelo cálculo antigo.
- Chave desligada = comportamento atual idêntico; chave ligada sem tabela publicada = cai no antigo e alerta.
- Modo paralelo registra divergência quando elas existem e só nelas.

## 9. Em aberto (decisão do usuário)

1. ~~Quem oferece o 6x sem juros~~ — **decidido:** administradores; vale para todas as vendas durante a promoção (6.3).
2. ~~O site Wix ainda vende?~~ — **decidido:** sim, com tabela própria, temporariamente (6.9).
3. Confirmar que os cupons de 5% existentes ficam recusados até serem ajustados no Wix.

## 10. Fica para quem constrói

Formato exato das chaves em `system_settings`, cache da tabela publicada, desenho do log de divergências, nome do campo da grade na resposta de `/api/portal/planos`, e como a tela de edição de proposta trata cotações antigas com 6x sem juros ao reeditar.
