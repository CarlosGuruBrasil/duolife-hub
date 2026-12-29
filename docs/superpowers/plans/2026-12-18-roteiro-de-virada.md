# Roteiro de virada: tabela de preços do RC Advogados

Objetivo: passar a venda do RC Advogados (origem DuoLife) do cálculo antigo para a tabela de preços publicada, sem mudar
nenhum valor já combinado. Cada etapa tem volta. Não pule a ordem.

## 0. Pré-requisitos

- [ ] Decidir merge e deploy (decisão do usuário; o roteiro não faz isso).
- [ ] Ao subir, `npm start` roda `migrate && next start`: as migrações 039 a 041 aplicam sozinhas no boot. São só aditivas
      (criam tabelas novas; nada existente é alterado ou apagado). Conferir nos logs do boot as linhas
      `Migração aplicada: 039-price-tables.sql`, `040-...`, `041-...`.
- [ ] A 040 cria a tabela da planilha oficial como **RASCUNHO** (versão 1, produto `prod-rc-001`), sem uso. Ela só vale
      depois que um administrador de plataforma abrir **Admin > Produtos > RC Advogados > Tabela de preços**, conferir os
      valores (planos, faixas 0/10/20/30/40, parcelas 1/2/3/4/6) e clicar em publicar.
- [ ] Com as duas chaves desligadas (estado inicial) nada muda na venda, mesmo com a tabela publicada.

## Como ligar e desligar as chaves

As chaves ficam na tabela `system_settings` (`key`, `value`, `updated_at`; só o valor `true`, sem diferenciar maiúsculas e
espaços, liga; qualquer outro valor ou chave ausente = desligada). Não encontrei tela de administração que liste essas
duas chaves (a tela de chaves de API não as inclui): verificar antes; na dúvida, usar SQL.

```sql
-- ligar o modo paralelo (só compara e registra em log; a venda segue com o preço antigo)
INSERT INTO system_settings (key, value) VALUES ('price_table_shadow', 'true')
ON CONFLICT (key) DO UPDATE SET value = 'true', updated_at = NOW();

-- ligar a tabela de preços na venda
INSERT INTO system_settings (key, value) VALUES ('price_table_enabled', 'true')
ON CONFLICT (key) DO UPDATE SET value = 'true', updated_at = NOW();

-- desligar (volta)
UPDATE system_settings SET value = 'false', updated_at = NOW() WHERE key IN ('price_table_enabled', 'price_table_shadow');

-- conferir
SELECT key, value, updated_at FROM system_settings WHERE key LIKE 'price_table_%';
```

Efeito de leitura: a chave é lida a cada cálculo; a tabela publicada fica em cache por até 30 s por instância.

## Logs a procurar

| Texto | Significado |
|---|---|
| `pricing.shadow.divergence` | modo paralelo: tabela e cálculo antigo dão valores diferentes (ou a tabela recusaria a venda) |
| `pricing.shadow.error` | erro ao comparar no modo paralelo (a venda não é afetada) |
| `pricing.table.unavailable` | tabela indisponível; sem snapshot a venda cai no cálculo antigo, com snapshot a emissão falha (503) |

## (a) Modo paralelo: `price_table_shadow`

Pré: tabela publicada. A chave `price_table_enabled` segue desligada.

- [ ] Ligar `price_table_shadow` (SQL acima).
- [ ] Deixar rodar alguns dias de vendas reais e ler `pricing.shadow.divergence` nos logs.
- [ ] Divergência **esperada**: só (1) 6x, porque a tabela cobra juros de 2% a.m. (cerca de +7,1% no total) e o cálculo
      antigo não, e (2) cupom de 5% (a tabela só aceita 10/20/30/40 e recusa; aparece como `tabela: { erro: ... }`).
- [ ] Qualquer outra divergência (outro plano, outra faixa, 1x a 4x): **parar**, não ligar a chave, investigar.
- [ ] Desligar `price_table_shadow` ao terminar (opcional; é inofensiva ligada, mas faz uma consulta a mais).

## (b) Comunicação

- [ ] Avisar parceiros e corretores: o 6x passa a ter juros (2% a.m., cerca de +7,1% no total). Exemplo oficial, 300k com
      40% de desconto: 6x de R$ 128,54 (total R$ 771,24), contra R$ 120,00 x 6 (total R$ 720,00) sem juros.
- [ ] Informar que a promoção de 6x sem juros, quando houver, é ligada pelo administrador da plataforma.
- [ ] Revisar os textos de contrato e propostas que citem parcelamento sem juros ou valores fixos: verificar com o
      jurídico/comercial (não verifiquei os modelos de contrato do ZapSign).

## (c) Cupons de 5% no Wix

- [ ] Trocar ou apagar os 2 cupons de 5% no Wix (coleção de cupons). Com a tabela ligada, cupom só vale 10/20/30/40; os de
      5% passam a ser recusados na venda e na validação do cupom na tela (`/api/portal/validar-cupom`). Com a chave
      desligada nada muda: os cupons de 5% seguem aceitos até a virada.
- [ ] Lembrar: cupom e desconto do vendedor não se combinam (erro `cupom_com_desconto_vendedor`).

## (d) Ligar `price_table_enabled`

- [ ] Etapas (a) a (c) concluídas e tabela publicada conferida.
- [ ] Conferir links públicos de venda ativos com desconto fora das faixas 0/10/20/30/40 (com a tabela ligada eles não
      têm preço na grade e a cotação por eles é recusada). Trocar o desconto ou desativar o link antes de ligar:

```sql
SELECT id, token, partner_id, product_id, label, discount_percent, expires_at
FROM public_sale_links
WHERE status = 'active'
  AND (expires_at IS NULL OR expires_at > NOW())
  AND discount_percent NOT IN (0, 10, 20, 30, 40);
```

- [ ] Ligar em horário de pouco movimento, depois de publicar a tabela e esperar 30 s (cache da tabela publicada por
      instância), para que nenhuma cotação seja feita no meio da troca.
- [ ] Ligar `price_table_enabled` (SQL acima) e fazer uma cotação de teste: 300k, desconto 40%, 6x deve dar
      **R$ 771,24 (6x de R$ 128,54)** com `fonte: 'tabela'`. 300k, 40%, 2x deve dar 2x de R$ 360,00.
- [ ] Efeito: só valem para cotações **novas**. Cotação antiga sem snapshot segue no cálculo antigo; cotação nova grava
      versão da tabela, desconto, cupom e se tinha promoção (snapshot) e nunca muda de preço depois.
- [ ] Vendas vindas do site Wix (origem Wix) seguem com a tabela do Wix, não usam a nova.
- [ ] Promoção 6x sem juros: só administrador de plataforma, na tela Tabela de preços (promoções do produto). Vale só para
      cotações novas feitas enquanto estiver ativa; as já emitidas não mudam quando ela é ligada ou desligada.

## (e) Volta

- [ ] Desligar `price_table_enabled` (e `price_table_shadow`) com o SQL acima.
- [ ] Cotações já gravadas mantêm snapshot e preço (a emissão delas continua usando a versão congelada).
- [ ] Cotações novas voltam ao cálculo antigo.

## Avisos operacionais

- Com `price_table_enabled` ligada, o `PUT /api/admin/produtos/planos` (itens Wix do RC Advogados, incluindo nome e
  franquia) é bloqueado com a mensagem "Os valores do RC Advogados agora são alterados em Tabela de preços." Preços e planos
  passam a ser editados só na tela Tabela de preços.
- Produtos RC com flow `rc_professional_v1` e id diferente de `prod-rc-001` não têm tabela publicada própria e geram log
  `pricing.table.unavailable` (caem no cálculo antigo). Verificar se existe algum em produção:
  `SELECT id, name, flow_key FROM products WHERE flow_key = 'rc_professional_v1' AND id <> 'prod-rc-001';`
- Override manual de prêmio por usuário interno ainda existe (decisão pendente do usuário: manter ou remover). Verificar
  o impacto antes de divulgar que "o preço só vem da tabela".
- 5x não existe na tabela: pedido de 5 parcelas é recusado (`parcelamento_nao_permitido`). 100k só à vista. Plano que não
  está na tabela (ex.: 200k) não retorna preço pela tabela.

## Como mudar a tabela depois

- [ ] Em Tabela de preços, criar nova versão a partir da publicada (rascunho), editar e **publicar**. A publicada anterior
      vira arquivada.
- [ ] Publicar nova versão **não altera** cotações já emitidas: elas ficam presas à versão gravada no snapshot.
- [ ] Cotações novas passam a usar a nova versão em até 30 s (cache; a publicação pela tela já limpa o cache da instância
      que atendeu a requisição).
- [ ] Nunca editar tabela publicada direto no banco (gatilhos bloqueiam; só rascunho é editável).

## Prova de que funciona (antes da virada)

O teste `tests/integration/price-cutover-e2e.test.ts` percorre este roteiro num banco descartável com as migrações reais:
771,24 com a chave ligada, versão congelada após publicar preço maior, promoção 6x (120,00 x 6 = 720,00), volta ao cálculo
antigo, e paridade da grade da rota `/api/portal/planos` com o cálculo do servidor em todos os planos, faixas e parcelas.
