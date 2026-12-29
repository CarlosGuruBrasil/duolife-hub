# Tabela de preços e distribuição por produto — Design

Data: 2026-12-09 · Status: **RASCUNHO PARA APROVAÇÃO** · Nada deste documento foi implementado.
Escopo de produtos agora: **RC Advogados** e **RC Médicos** (únicos ativos). Os demais ficam bloqueados para venda até terem tabela publicada.

## 1. Intenção

Hoje o preço, o parcelamento, o desconto e a divisão entre KOVR/corretor/estipulante/ADM vivem em lugares
que não conversam (Wix, arquivos de código, matriz duplicada, mapa fixo de prêmio). Uma campanha como
"sem juros" só é possível alterando os valores dos planos. Não existe tela para ajustar nada disso com
histórico, e não há prova do que foi combinado em cada venda.

Objetivo: **uma tabela por produto, no banco, versionada e editável por tela**, que seja a fonte única de:
(a) preço e parcelas que o corretor vê, o contrato imprime e o Asaas cobra; (b) demonstrativo de como cada
negociação é distribuída entre os beneficiários. Campanhas (desconto, sem juros) são **promoções**, nunca
edição de valores.

### Metas
- Fonte única de preço/parcela/distribuição por produto, com versão e auditoria.
- Criar produto novo = criar a tabela dele pelo mesmo fluxo, sem alterar código de cálculo.
- Promoção configurável (desconto, juros, parcelas máximas) que se replica na negociação.
- Snapshot imutável por cotação e demonstrativo por venda (prova do que foi combinado).
- Não quebrar o que o sistema faz hoje: mesma saída de `calcularPrecoServidor`.

### Não metas
- Split automático no Asaas (hoje não existe e não é pedido).
- Criar o questionário/fluxo do produto pela tela (continua em `product-schemas`).
- Migrar os 4 produtos inativos (Contadores, Engenheiros, Odonto, D&O) agora.
- Pagamento automático de corretor (o demonstrativo informa; o pagamento segue manual).

### Antimetas (falha mesmo que "funcione")
- Produto novo vender com tabela ou split de outro produto.
- Mudar a tabela e alterar contrato/cobrança de cotação já feita.
- Uma segunda fonte de preço ou de comissão convivendo com a tabela.

## 2. Restrições

- Migrations aditivas e não destrutivas (padrão da 033). Próxima: `039`. Nenhuma tabela existente é alterada.
- Banco de produção somente leitura até autorização explícita. Sem deploy sem pedido.
- Contrato de saída de `calcularPrecoServidor` (`PrecoCalculado`) não muda: 13 chamadores dependem dele.
- BR-001: desconto máximo 40%. BR-008: IOF 7,38% sobre o líquido. Tudo em `NUMERIC`, arredondamento half-up 2 casas.

## 3. Abordagens consideradas

| | Descrição | Prós | Contras | Decisão |
|---|---|---|---|---|
| **A** | Tabelas genéricas versionadas; beneficiários e método de cálculo como **dado** | Produto novo sem código; auditável; um motor | Modelo mais abstrato; exige validação rigorosa na publicação | **Escolhida** |
| B | Uma tabela SQL física por produto (DDL por produto) | Simples de ler | Migration a cada produto; motor duplicado; não escala | Rejeitada |
| C | JSON de configuração em `products.metadata` | Rápido | Sem integridade, sem versão/índice, difícil validar e auditar | Rejeitada |

## 4. Modelo de dados (migration 039)

Convenções do projeto: `id TEXT DEFAULT gen_random_uuid()::text`, `TIMESTAMPTZ`, `ON DELETE RESTRICT`.

```sql
CREATE TABLE price_tables (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  iof_rate NUMERIC(6,4) NOT NULL DEFAULT 0.0738,
  interest_month NUMERIC(6,4) NOT NULL DEFAULT 0 CHECK (interest_month >= 0),  -- 0.02 = 2% a.m.
  interest_party TEXT,                       -- quem recebe o juros (party_code); obrigatório se interest_month > 0
  max_installments INTEGER NOT NULL DEFAULT 6 CHECK (max_installments BETWEEN 1 AND 12),
  parent_table_id TEXT REFERENCES price_tables(id),   -- apenas proveniência da cópia; NÃO há herança/merge
  name TEXT NOT NULL DEFAULT 'Tabela padrão',          -- ex.: 'Padrão', 'Corretora X', 'Campanha Black'
  -- proveniência: de onde vieram os valores (resolve "qual é a planilha-fonte?")
  source_type TEXT CHECK (source_type IN ('spreadsheet','manual','copy','legacy_code')),
  source_ref TEXT, source_hash TEXT,         -- URL/ID da planilha, hash do conteúdo importado
  created_by TEXT, published_by TEXT, published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (product_id, version),
  UNIQUE (id, product_id)
);
-- ESCOPO: a tabela pode variar por produto, corretora, parceiro e link de venda. Cada tabela é COMPLETA e
-- independente (sem merge); a atribuição diz ONDE e QUANDO ela vale. Vigência vive aqui, não na tabela.
CREATE TABLE price_table_assignments (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  price_table_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('default','corretora','partner','sale_link')),
  scope_id TEXT,                             -- NULL só em 'default'
  valid_from DATE NOT NULL DEFAULT CURRENT_DATE,
  valid_until DATE,                          -- NULL = sem fim; permite agendar a próxima
  created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((scope_type = 'default') = (scope_id IS NULL)),
  FOREIGN KEY (price_table_id, product_id) REFERENCES price_tables (id, product_id) ON DELETE RESTRICT
);
-- no mesmo produto e escopo, vigências nunca se sobrepõem (requer btree_gist — confirmar no banco)
ALTER TABLE price_table_assignments ADD CONSTRAINT assignments_no_overlap
  EXCLUDE USING gist (product_id WITH =, scope_type WITH =, (COALESCE(scope_id,'')) WITH =,
                      daterange(valid_from, valid_until, '[)') WITH &&);
-- só tabela publicada pode ser atribuída (validado na camada de serviço/trigger)

CREATE TABLE price_plans (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  price_table_id TEXT NOT NULL REFERENCES price_tables(id) ON DELETE RESTRICT,
  plan_code TEXT NOT NULL,                   -- '300k', '1M' (= tipoDePlano)
  group_code TEXT,                           -- 'G1'..'G8' (Médicos); NULL nos demais
  display_name TEXT NOT NULL,
  coverage NUMERIC(14,2) NOT NULL,
  deductible NUMERIC(12,2),
  list_price NUMERIC(12,2) NOT NULL CHECK (list_price > 0),   -- valor de tabela (TABELA COML), COM juros se houver
  max_installments INTEGER,                  -- NULL = da tabela (ex.: 100k = 1)
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE NULLS NOT DISTINCT (price_table_id, plan_code, group_code)
);

CREATE TABLE price_parties (                 -- quem recebe e COMO é calculado
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  price_table_id TEXT NOT NULL REFERENCES price_tables(id) ON DELETE RESTRICT,
  party_code TEXT NOT NULL,                  -- 'insurer','broker','estipulante','adm'
  label TEXT NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('fixed_amount','pct_of_net','pct_of_price','residual')),
  sort_order INTEGER NOT NULL,
  UNIQUE (price_table_id, party_code)
);
CREATE UNIQUE INDEX price_parties_one_residual ON price_parties (price_table_id) WHERE method = 'residual';
-- quem é o destinatário real (liga o beneficiário à entidade que será paga)
ALTER TABLE price_parties ADD COLUMN payee_kind TEXT NOT NULL DEFAULT 'external'
  CHECK (payee_kind IN ('insurer','sale_partner','sale_corretora','company','external'));
ALTER TABLE price_parties ADD COLUMN payee_ref TEXT;     -- ex.: id da empresa quando payee_kind = 'company'
ALTER TABLE price_tables ADD CONSTRAINT price_tables_interest_party_fk
  FOREIGN KEY (id, interest_party) REFERENCES price_parties (price_table_id, party_code) DEFERRABLE INITIALLY DEFERRED;

-- FKs compostas: um beneficiário/faixa/plano só pode ser usado na MESMA tabela (sem referência cruzada entre produtos)
ALTER TABLE price_plans ADD UNIQUE (price_table_id, id);

CREATE TABLE price_plan_fixed (              -- valor fixo por plano (prêmio da seguradora do Advogados)
  price_table_id TEXT NOT NULL,
  price_plan_id TEXT NOT NULL,
  party_code TEXT NOT NULL,
  amount NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  PRIMARY KEY (price_plan_id, party_code),
  FOREIGN KEY (price_table_id, price_plan_id) REFERENCES price_plans (price_table_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (price_table_id, party_code) REFERENCES price_parties (price_table_id, party_code) ON DELETE RESTRICT
);

CREATE TABLE price_tiers (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  price_table_id TEXT NOT NULL REFERENCES price_tables(id) ON DELETE RESTRICT,
  discount_pct NUMERIC(5,2) NOT NULL CHECK (discount_pct BETWEEN 0 AND 40),
  UNIQUE (price_table_id, discount_pct),
  UNIQUE (price_table_id, id)
);
CREATE TABLE price_tier_rates (
  price_table_id TEXT NOT NULL,
  tier_id TEXT NOT NULL,
  party_code TEXT NOT NULL,
  rate NUMERIC(7,4) NOT NULL CHECK (rate >= 0),
  PRIMARY KEY (tier_id, party_code),
  FOREIGN KEY (price_table_id, tier_id) REFERENCES price_tiers (price_table_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (price_table_id, party_code) REFERENCES price_parties (price_table_id, party_code) ON DELETE RESTRICT
);

CREATE TABLE partner_party_overrides (       -- taxa específica de parceiro (substitui partner_commission_rates no modelo novo)
  partner_id TEXT NOT NULL REFERENCES partners(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  party_code TEXT NOT NULL,
  rate NUMERIC(7,4) NOT NULL CHECK (rate >= 0),
  valid_from DATE NOT NULL DEFAULT CURRENT_DATE, valid_until DATE,
  PRIMARY KEY (partner_id, product_id, party_code, valid_from)
);

CREATE TABLE promotions (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  code TEXT NOT NULL UNIQUE,
  product_id TEXT REFERENCES products(id),   -- NULL = todos
  partner_id TEXT REFERENCES partners(id),   -- NULL = todos
  corretora_id TEXT REFERENCES corretoras(id),   -- NULL = todas
  sale_link_id TEXT REFERENCES public_sale_links(id),   -- NULL = qualquer link
  discount_pct NUMERIC(5,2) CHECK (discount_pct BETWEEN 0 AND 40),   -- NULL = não altera
  interest_month NUMERIC(6,4) CHECK (interest_month >= 0),            -- 0 = sem juros; NULL = da tabela
  max_installments INTEGER CHECK (max_installments BETWEEN 1 AND 12),
  valid_from TIMESTAMPTZ, valid_until TIMESTAMPTZ,
  usage_limit INTEGER, is_active BOOLEAN NOT NULL DEFAULT true,
  created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE promotion_redemptions (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  promotion_id TEXT NOT NULL REFERENCES promotions(id) ON DELETE RESTRICT,
  cotacao_id TEXT NOT NULL UNIQUE REFERENCES cotacoes(id) ON DELETE RESTRICT,   -- idempotente
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE quote_price_snapshots (         -- congelado na criação da cotação
  cotacao_id TEXT PRIMARY KEY REFERENCES cotacoes(id) ON DELETE RESTRICT,
  price_table_id TEXT NOT NULL REFERENCES price_tables(id),
  promotion_id TEXT REFERENCES promotions(id),
  inputs JSONB NOT NULL, outputs JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Demonstrativo da venda como LIVRO APENDÁVEL (nunca UPDATE): cada fato é uma linha; estorno = linha inversa.
-- Cobre cancelamento, reembolso e inadimplência (o sistema já tem refund no webhook Asaas).
CREATE TABLE distribution_entries (
  id BIGSERIAL PRIMARY KEY,
  sale_id TEXT NOT NULL REFERENCES sales(id) ON DELETE RESTRICT,
  installment_no INTEGER NOT NULL,
  party_code TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('accrual','release','payout','reversal')),
     -- accrual = previsto; release = parcela paga (disponível); payout = pago ao beneficiário; reversal = estorno
  amount NUMERIC(12,2) NOT NULL,             -- sempre positivo; o sentido vem de `kind`
  reverses_entry_id BIGINT REFERENCES distribution_entries(id),
  payment_installment_id TEXT,               -- evento financeiro que originou (idempotência)
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (sale_id, installment_no, party_code, kind, payment_installment_id)
);
-- Invariante: para cada parcela, a soma dos 'accrual' por beneficiário = valor da parcela (verificada por constraint trigger).
CREATE TABLE price_audit (
  id BIGSERIAL PRIMARY KEY, entity TEXT NOT NULL, entity_id TEXT NOT NULL, action TEXT NOT NULL,
  before JSONB, after JSONB, user_id TEXT, at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

Integridade adicional (camada de serviço + trigger):
- Tabela `published`/`archived` é **imutável** (trigger bloqueia `UPDATE/DELETE` nos filhos). Edição = novo rascunho (clonado).
- `party_code` das faixas/fixos/overrides deve existir em `price_parties` da mesma tabela (validação na publicação).
- Promoção só aceita `discount_pct` que exista como faixa da tabela vigente do produto (fim do "cupom de 25% cai na faixa de 20%").

### 4.1 Princípios do modelo (por que é assim)

1. **Dado, não código**: beneficiário, método e taxa são linhas; produto novo = linhas novas. Sem DDL por produto, sem EAV, sem linguagem de regras.
2. **Versão atômica e imutável**: planos, faixas, beneficiários e parâmetros publicam juntos; publicado nunca muda. Vigências sem sobreposição garantidas pelo banco (EXCLUDE).
3. **Integridade pelo banco**: FKs compostas impedem usar beneficiário/faixa/plano de outra tabela; `CHECK` nos limites; exatamente um `residual`.
4. **Proveniência**: toda tabela registra a fonte (planilha, hash, quem importou). Ninguém mais pergunta "de onde vêm esses valores".
5. **Livro apendável** para distribuição: histórico completo, estorno por linha inversa, idempotência por evento financeiro.
6. **Snapshot por cotação** guarda entrada e saída do cálculo; a venda nunca recalcula com tabela nova.
7. **Dinheiro em `NUMERIC`**, arredondamento half-up 2 casas, resto de centavos na última parcela (a soma fecha exatamente).
8. **Convivência**: `products.pricing_strategy` liga o modelo novo produto a produto; rollback = voltar o valor.
Fora de propósito: motor de regras genérico, event sourcing completo, tabela por produto, split automático no Asaas.

### 4.2 Resolução da tabela (qual tabela vale para esta venda)

Contexto da venda: `produto`, `link de venda` (se houver), `parceiro`, `corretora do parceiro` (`partners.corretora_id`) e a **data**.
Ordem, do mais específico ao mais geral — vence a primeira atribuição vigente na data:

1. `sale_link` (o link usado) → 2. `partner` → 3. `corretora` → 4. `default` do produto.
- Sem nenhuma atribuição vigente: **venda bloqueada** (nunca fallback para tabela de outro produto).
- Duas atribuições no mesmo nível e escopo são impossíveis (EXCLUDE). Entre níveis, a regra acima é determinística.
- O **rastro da resolução** (qual atribuição venceu e por quê) vai no `quote_price_snapshots.inputs`.
- Uma tabela específica **não segue** a padrão: cada uma é completa. Para repetir uma mudança, a tela copia ("aplicar a mesma alteração em N tabelas" como assistente, nunca por herança oculta).
- Ajuste leve sem tabela nova: `partner_party_overrides` altera **somente taxas de beneficiário** (ex.: corretor de um parceiro), nunca preço nem planos.

Escopos extras (canal, região, tipo de cliente) entram como novos `scope_type` sem mudar o modelo.

## 5. Motor de cálculo (função pura, única)

Entrada: `(price_table resolvida, plano, discount_pct, promoção?, qtd_parcelas, overrides do parceiro?)`. Saída: preço,
parcela, total cobrado e **distribuição em R$ por beneficiário e por parcela**. `calcularPrecoServidor` passa a
chamar o motor e devolve o mesmo `PrecoCalculado` de hoje.

Fórmulas (conferidas na planilha "RC ADV NOVA DUOLIFE…", abas 0/10/20/30/40):
1. `preço = ROUND(list_price × (1 − desconto/100), 2)`
2. `líquido = preço ÷ (1 + iof_rate)`
3. Juros: se `i = interest_month > 0`, `parcela = PMT(i, n, preço)`; senão `preço ÷ n`. Total = parcela × n.
4. Beneficiário por método: `fixed_amount` → valor de `price_plan_fixed`; `pct_of_net` → `líquido × rate`;
   `pct_of_price` → `preço × rate`; `residual` → `preço − soma dos demais`.
5. Parcelado: cada parcela distribui `valor/n` do fixo e das taxas **sobre a parcela sem juros**; o juros
   (`parcela − preço/n`) vai para `interest_party`. Soma por parcela = valor da parcela.
6. Faixa exata: desconto sem faixa correspondente é **rejeitado** (nunca arredondado para baixo).
7. Override de parceiro: a diferença contra a taxa da faixa é absorvida pelo beneficiário `residual`. A soma sempre fecha.

Promoção: `desconto_pct` substitui/soma conforme regra atual (maior entre manual e promoção, BR-001);
`interest_month = 0` zera o juros; quem recebia o juros (`interest_party`) deixa de recebê-lo — nada mais muda.

## 6. Como as tabelas existentes cabem

| | RC Advogados | RC Médicos |
|---|---|---|
| `insurer` | `pct_of_price`, taxa por faixa (41,39 / 45,93 / 51,67 / 59,08 / 68,89%) — **como na planilha** | `pct_of_price` (41,49 / 46,03 / 51,77 / 59,18 / 69,15%) |
| `broker`, `estipulante` | `pct_of_price`, percentuais digitados da planilha por faixa (30,73 / 28,87 / 26,08 / 20,49 / 13,97% e 13,04 / 11,18 / 9,31 / 8,38 / 6,52%) | idem |
| `adm` | `residual` | `residual` |
| `interest_month` | 0,02 (tabela); campanha atual = promoção com 0 | 0 |
| `group_code` | NULL | G1–G8 |

## 7. Telas (evolução das existentes)

1. **Cadastro de produto** (`/admin/produtos/novo`): ver §8.
2. **Tabela de preços do produto** (substitui "Tabela Oficial de Planos" e a "Matriz de Repasses"):
   planos em grade, beneficiários/métodos, faixas e taxas, parâmetros; **pré-visualização** de preço, parcela e
   distribuição por plano × faixa × parcelas com a soma conferida; diff contra a versão vigente; publicar
   (com agendamento de vigência); histórico e reverter.
3. **Promoções**: criar/pausar/encerrar, limite de uso, escopo produto/parceiro/corretora/link, relatório de resgates.
   **Mapa de tabelas em uso** (produto × escopo × vigência) e **simulador** ("este parceiro, este link, esta data → qual tabela
   vale e qual o preço/distribuição"), para o ajuste por escopo nunca ser às cegas.
4. **Demonstrativo da venda**: distribuição por parcela e beneficiário, com a versão da tabela e a promoção.

## 8. Cadastro de produto — ajustes na tela atual

Defeitos verificados no código (`app/admin/produtos/novo/page.tsx`, `app/api/admin/produtos/route.ts`):
1. Padrão `useRcJourney: true` grava `flow_key = rc_professional_v1`; `pricing.ts` trata esse flow como RC Advogados
   (lê o Wix "Planos") e `resolveFinancialSplit` usa a matriz do Advogados → **produto novo herda preço e split alheios**.
2. Nasce `is_active = true`, cotável/contratável/pagável e `availability = 'all_active'`.
3. Sem etapa de tabela de preços; ao salvar volta para a lista.
4. "Comissão Base (%)" é uma segunda fonte para o corretor (e `customBrokerRate` substitui a taxa sem rebalancear — a soma deixa de fechar em 100%).
5. "Preço Mínimo (R$)" (`min_premium`) não é lido em nenhum lugar fora do cadastro/importação Wix.
6. "Seguradora" opcional na tela, mas `insurer_name` é `NOT NULL` no esquema do código → falha com mensagem errada ("verifique se o código já existe"). *Não verifiquei a restrição no banco de produção.*
7. O questionário é código (`product-schemas`); a tela não deixa isso claro.

Estrutura nova (etapas): 1 Identificação (seguradora obrigatória) → 2 Parâmetros comerciais (sem comissão base;
preço mínimo validado contra a tabela ou removido) → 3 Apresentação → 4 Jornada (tipo + **qual questionário**) →
5 **Tabela de preços** (em branco ou copiar de outro produto) → 6 Revisão e publicação (checklist) → 7 Parceiros.
Regra: produto nasce **rascunho** (`is_active=false`, não cotável, sem parceiros) e só ativa com tabela publicada +
questionário definido + parceiros escolhidos. Produto sem tabela publicada **não vende** (bloqueio explícito, nunca fallback).

Validação automática na publicação: soma = preço em toda faixa × parcelamento; nenhum valor negativo; custo da
seguradora ≤ preço; exatamente um `residual`; `interest_party` definido se há juros; toda promoção ativa referencia faixa existente.

## 9. Integração sem quebrar (a ser feita depois do desenho aprovado)

Fonte atual de valor → pontos que consomem (mapeados): catálogo (`/api/portal/planos` + `plan-resolution.ts` no
formulário), cálculo servidor (`calcularPrecoServidor`, 13 chamadores: cotações, contrato PDF/Gotenberg, `gerar-contrato`,
Asaas, Wix, MCP, `rc-service`), gravações (`cotacoes.premio_final`, `client_data.valor/valorParcela/parcela`,
`payment_orders.amount_total`, `sales.premio_total` → relatórios) e billing-v2 (total = parcela × quantidade).

Estratégia: trocar a fonte **por baixo** das mesmas assinaturas, por produto, com chave `products.pricing_strategy = 'price_table_v1'`.

| Fase | Entrega | Risco |
|---|---|---|
| F1 | Migration 039 (vazia) + motor + **testes de ouro** (planilha: 5 abas × 5 parcelamentos) + seed Advogados | Nenhum (sem ligação) |
| F2 | Modo sombra em `calcularPrecoServidor`: calcula com o motor, registra divergência, devolve o resultado antigo | Baixo |
| F3 | Telas: tabela de preços, promoções, cadastro novo | Baixo (escreve só rascunho) |
| F4 | Corte do Advogados: `/api/portal/planos` serve o mesmo formato; **snapshot na criação da cotação**; contrato/Asaas leem o snapshot (cotações legadas continuam recalculando) | Médio — janela monitorada, rollback = voltar `pricing_strategy` |
| F5 | Médicos: depois das planilhas-fonte (G1–G8 + repasses) conferidas | Médio |
| F6 | Demonstrativo por venda (`distribution_entries`); remover matriz duplicada, `PREMIO_NET_POR_TIPO` e dependência do Wix (planos e cupons) | Baixo |

## 10. Divergências a resolver ANTES do seed (dados)

| ID | Divergência | Evidência |
|---|---|---|
| D1 | Prêmio da seguradora do Advogados: planilha 496,00 / 600,00 / 840,00 × sistema 495,02 / 599,18 / 839,71 (300k/500k/1M) | `PREMIO_NET_POR_TIPO` em `vendas-csv.ts` × aba PREMIOS KOVR |
| D2 | Catálogo de reserva do Advogados no código ≠ valores de produção (ex.: 300k 1.650 × 1.200; juros +7,12% no código a partir de 500k, sem juros na tela) | `rc-advogados.ts` × tela admin |
| D3 | Médicos, faixa 30% parcelado: corretor 13,97% × 20,49% à vista (mesmo defeito corrigido na planilha do Advogados). Inferência, sem planilha-fonte | `SPREADSHEET_EXACT_MATRIX_SAUDE` |
| D4 | Médicos: plano `200k` (R$ 1.850) fora dos grupos, prêmio fixo 1.200 (65%) ≠ padrão 41,49% | `rc-medicos.ts` |
| D5 | Juros de 2% a.m. já existiu na tabela (Planos.csv de maio: 300k=720, 6x=128,54) e foi removido nos valores; a campanha "sem juros" está embutida | `Planos.csv` × tela |
| D6 | Matriz do 30% do Advogados no código ainda é a antiga (corretor 13,04 no 6x) | `SPREADSHEET_EXACT_MATRIX_ADVOGADOS` |

## 11. Decisões em aberto (do Carlos)

- **O1** Quem absorve a campanha sem juros? Proposta: o beneficiário que recebe o juros (`interest_party` = estipulante), sem subsídio cruzado.
- **O2** Corretor e demais recebem **por parcela paga** (proposta, evita pagar parcela não recebida) ou tudo na venda?
- **O3** Na planilha o juros do 6x vai ~100% ao estipulante com pequena parte à ADM (0,15–0,74 pts, constantes digitadas). O motor propõe 100% ao `interest_party`; diferença de centavos no 6x versus planilha. Aceitar ou modelar % de repasse do juros?
- **O4** Maker-checker: quem edita não publica a própria tabela?
- **O5** Prêmio correto da seguradora (D1) e dados-fonte do Médicos (G1–G8 e repasses): enviar planilhas.
- **O7** (decidido: a tabela pode variar por produto, corretora, parceiro e link) Ordem de precedência proposta: link > parceiro > corretora > padrão. Confirmar. Pendente de fora do sistema: se a seguradora aceita tabelas comerciais diferentes por canal (não verificado).
- **O6** Regra de desconto: manter `max(manual, promoção)` ou permitir empilhar (hoje não empilha)?

## 11.1 Achado na montagem (afeta o seed)

- **O8 — RESOLVIDO (decisão do Carlos: "tudo funciona conforme a planilha").** A distribuição segue o método da planilha:
  KOVR, corretor e estipulante são **percentuais digitados sobre o preço, por faixa** (`pct_of_price`); a ADM é o resíduo.
  O prêmio fixo da aba PREMIOS KOVR (ex.: 496,00 no 300k) **não entra** na distribuição (a planilha usa 41,39% × 1.200 = 496,68).
  `fixed_amount` e `pct_of_net` continuam disponíveis no modelo para outros produtos. Resultado do teste de ouro: preço, KOVR,
  corretor e estipulante batem **exatos** nos 7 casos testados; a ADM bate em 6 de 7 (100k à vista: 76,68 × 76,67 na planilha — a
  planilha não arredonda célula a célula, diferença de 1 centavo de apresentação). Ver §11.2.
  *Interpretação minha da frase do Carlos; se a intenção era outra, o seed volta ao valor fixo trocando só o método do beneficiário.*
- A campanha "sem juros" não está no seed: criar como **promoção** (`auto_apply = true`, `interest_month = 0`) no corte, senão o
  corte do Advogados passaria a cobrar 2% (a tabela comercial da planilha) de quem hoje paga sem juros.

## 11.15 Lógica da planilha replicada (O3 resolvido)

A planilha distribui assim: por faixa de desconto, KOVR, corretor e estipulante recebem um **percentual fixo da parcela cobrada**; a ADM é o resto (soma 100%).
2x–4x usam os mesmos percentuais do à vista; 6x (parcela com juros, PMT 2%) tem conjunto próprio, igual em todos os planos
(0%: 38,59/28,69/18,74/13,98; 10%: 42,87/26,95/16,74/13,44; 20%: 48,24/24,34/15,07/12,35; 30%: 55,13/19,13/14,17/11,57; 40%: 64,31/13,04/12,13/10,52).
No banco: `price_tier_rates.from_installments` (vale de N parcelas em diante; 1 = à vista até 4x, 5 = 5x/6x — **5x é minha escolha**, a planilha só tem 2/3/4/6).
Motor: `src/lib/price-engine.ts` (função pura, não ligada) + `tests/unit/price-engine.test.ts` (8 casos de ouro: à vista, 3x, 6x em 0% e 20%, 3mi, 30%, sem juros).
O `interest_party` fica só como proteção para produtos sem taxa por parcelas.

## 11.2 Artefatos de rascunho (nada aplicado em lugar algum)

- `db/drafts/039-price-tables.sql` — migração (tabelas, gatilhos de imutabilidade/validação de publicação/apêndice).
- `db/drafts/039-seed-rc-draft.sql` — seed em **rascunho** (não publicado, não atribuído) de RC Advogados (7 planos, planilha; métodos como na planilha, sem valor fixo) e
  RC Médicos (24 planos G1–G8, valores do código, fonte original não localizada).
- Ficam em `db/drafts/` porque `npm start` roda `scripts/migrate.mjs`, que aplica **tudo** em `db/migrations/` no próximo deploy.
- Testado em Postgres 16 descartável (tabelas-esqueleto de products/partners/etc.): migração e seed aplicam; publicação valida;
  14 casos negativos barrados (tabela publicada imutável, vigência sobreposta, FK composta entre tabelas, 2º residual,
  desconto > 40, residual negativo, tabela sem planos, rascunho não atribuível, log apendável).

## 12. Não verificado

Estado do banco de produção (Wix "Planos" e "CUPOM" reais, restrição `insurer_name NOT NULL`, vendas já gravadas com
`financialSplit`); comportamento em navegador do fluxo de contratação; fonte original das 8 planilhas do Médicos
(não está no HD, no git nem no Drive — só os valores digitados em `rc-medicos.ts`, commit `05f6737`).

## 13. Fica para quem constrói

Nome final das telas e rotas; política de arredondamento da última parcela (diferença de centavos);
formato do diff de versão; índices adicionais após medir consultas; estratégia de seed (script versionado com os
valores da planilha, conferido pelo teste de ouro).

## 14. Planilha oficial e decisões de 18/12/2026

- **Fonte oficial do RC Advogados:** `RC ADV NOVA DUOLIFE_DESCONTOS_10_20_30_40_FORMATADOS IA corrigida.xlsx` (corrigida pelo usuário; as versões `(2)` e `RC ADV NOVA TABELA (4)` estão descartadas). Plano de implementação: `docs/superpowers/plans/2026-12-18-tabela-precos-rc-advogados.md`.
- **Modelo:** KEV, corretor e estipulante recebem **percentual do valor da parcela cobrada**, por faixa (0/10/20/30/40%); à vista e 2x–4x usam um conjunto, o 6x outro (`from_installments` 1 e 5); a ADM é o resto. Preço da faixa = `ROUND(tabela × (1 − desconto), 2)`; 2x–4x = preço ÷ n; 6x = `ROUND(PMT(2%, 6, preço), 2)`. Não existe 5x nem plano 200k.
- **Nome:** a seguradora antes chamada KOVR passou a se chamar **KEV** (código `kev` nas tabelas novas).
- **Precisão (D-B):** valores em `NUMERIC(14,6)` e taxas em `NUMERIC(9,6)`; o valor arredondado da planilha é o principal; a distribuição em R$ não é arredondada e só a exibição arredonda.
- **Migração:** o SQL da 039 agora está em `db/migrations/039-price-tables.sql` (a versão em `db/drafts` citada na §11.2 nunca foi para o git). Acrescenta ao desenho original a coluna `price_tables.allowed_installments` e a validação de publicação das parcelas com juros (toda faixa precisa dos percentuais de 5x/6x). Fora desta fase: atribuições por escopo, promoções, snapshots e livro de distribuição.
