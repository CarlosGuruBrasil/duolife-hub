# Tabela de preços, descontos e comissões (RC Advogados) — Plano de Implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Criar no banco a tabela versionada que guarda planos, preço de tabela, faixas de desconto, parcelamento e comissões do RC Advogados, carregada da planilha oficial, e gerenciável pela tela de admin que já existe.

**Architecture:** Reaproveita o desenho já aprovado (`price_tables`, `price_plans`, `price_parties`, `price_tiers`, `price_tier_rates`, `price_plan_fixed`, `price_audit`), cujo SQL (migração 039 em `db/drafts`) **nunca foi para o git** e precisa ser recriado. O modelo da planilha oficial é o que o motor `src/lib/price-engine.ts` já implementa: cada beneficiário recebe um **percentual do valor cobrado**, por faixa de desconto e por parcelamento, e a ADM é o resto. Esta fase **só armazena e gerencia**: não liga a tabela ao cálculo de venda, ao contrato nem ao Asaas.

**Tech Stack:** Next.js (app router), Postgres via `postgres` (`sql` de `@/lib/pg`), migrações em `db/migrations` aplicadas por `scripts/migrate.mjs` no boot, Vitest (`npm test`), zod.

**Spec:** `docs/superpowers/specs/2026-12-09-tabela-precos-por-produto-design.md` (modelo de dados §4, motor §5 e §11.15, publicação §8). Este plano acrescenta a seção 14 ao spec (Task 1).

## Fonte oficial

Planilha `RC ADV NOVA DUOLIFE_DESCONTOS_10_20_30_40_FORMATADOS IA corrigida.xlsx` (corrigida pelo usuário em 18/12; é a real e mais atualizada). **Descartadas:** a versão `(2)` (tinha erros nas abas de 10% e 30%) e a `RC ADV NOVA TABELA (4)` (simplificada, só 40%, comissões 10/5/1% do líquido).

- **Preço de tabela** (aba TABELA COML, já em centavos): `100k` 516,67 · `300k` 1.200,00 · `500k` 1.451,67 · `1mi` 2.033,33 · `1.5mi` 2.660,00 · `2mi` 3.331,67 · `3mi` 4.336,67. Não existe plano 200k.
- **Preço da faixa:** `ROUND(tabela × (1 − desconto), 2)`, faixas 0/10/20/30/40%. (300k: 1.200 / 1.080 / 960 / 840 / 720.)
- **Parcelas:** 2x/3x/4x = `preço ÷ n`, sem juros (300k a 40%: 360,00 / 240,00 / 180,00). 6x = `ROUND(PMT(2% a.m., 6, preço), 2)`; total = `parcela × 6`. Não existe 5x. O `100k` é só à vista.
- **Distribuição:** percentual **do valor da parcela cobrada**, por faixa; à vista e 2x–4x usam o mesmo conjunto, o 6x tem conjunto próprio; a ADM é o resto (`parcela − KEV − corretor − estipulante`). Os percentuais são iguais nos 7 planos (verificado na planilha corrigida: cada faixa tem um único conjunto à vista/2x/3x/4x e um único conjunto 6x, e todos somam 100%). Os valores em R$ da planilha não são arredondados (ex.: KEV do 300k a 40% = 496,008).

| Faixa | KEV | Corretor | Estipulante | ADM (resto) | 6x: KEV | Corretor | Estipulante | ADM (resto) |
|---|---|---|---|---|---|---|---|---|
| 0% | 41,39% | 30,73% | 13,04% | 14,84% | 38,59% | 28,69% | 18,74% | 13,98% |
| 10% | 45,93% | 28,87% | 11,18% | 14,02% | 42,87% | 26,95% | 16,74% | 13,44% |
| 20% | 51,67% | 26,08% | 9,31% | 12,94% | 48,24% | 24,34% | 15,07% | 12,35% |
| 30% | 59,08% | 20,49% | 8,38% | 12,05% | 55,13% | 19,13% | 14,17% | 11,57% |
| 40% | 68,89% | 13,97% | 6,52% | 10,62% | 64,31% | 13,04% | 12,13% | 10,52% |

**Nome:** a planilha ainda diz "KOVR"; a seguradora passou a se chamar **KEV**. Nas tabelas novas o código é `kev`. O resto do sistema (`valorPagoKovr`, Wix, memória) não é renomeado aqui.

## Decisões

- **D-A (resolvida):** 2x–4x = `preço ÷ n` (é o que a planilha oficial faz).
- **D-B (resolvida):** o valor **arredondado da planilha é o valor principal**: preço de tabela em centavos, preço da faixa e parcelas em centavos, percentuais com 4 casas exatamente como digitados. Banco com folga (`NUMERIC(14,6)` valores, `NUMERIC(9,6)` taxas) para nunca truncar; **a distribuição em R$ não é arredondada** (como na planilha) e só a tela/relatório arredondam, via `fmtMoney` (2 casas). O que é cobrado (preço e parcela) é arredondado uma única vez, pelas fórmulas acima.
- **D-C (sem objeto):** as comissões variam por faixa na planilha oficial.
- **Correção da planilha (18/12):** a versão `(2)` tinha na aba 30% os percentuais de 2x–4x copiados da faixa de 40% (corretor 13,97%) e o corretor do 6x em 13,04%, e na aba 10% a linha do 3mi em 4x com ADM errada. A versão corrigida elimina os três; o plano usa só ela. Sem pendências de dados.

## Global Constraints

- Migrações aditivas, não destrutivas; nenhuma tabela existente é alterada. Próxima numeração livre: `039` (main termina em `038`).
- `scripts/migrate.mjs` aplica **tudo** de `db/migrations/` no próximo boot de produção: não fazer merge na `main` nem deploy sem pedido explícito. Banco de produção é somente leitura até autorização.
- Desconto máximo 40% (`CHECK 0..40`); IOF `0.0738` (guardado, mas **não entra** na distribuição desta planilha).
- Tabela `published`/`archived` é imutável (gatilho no banco); edição = nova versão em rascunho.
- Textos de interface e mensagens de erro em português do Brasil.
- Contrato de saída de `calcularPrecoServidor` e todo o fluxo de venda **não mudam** nesta fase.
- Trabalhar num worktree a partir de `main` (skill `using-git-worktrees`): o diretório principal tem alterações não commitadas de outro trabalho.

## Review Focus

1. Desconto fora de faixa (45%, ou 25% sem faixa cadastrada): o banco/API recusa, nunca arredonda para a faixa de baixo.
2. Plano `100k` pedindo 2x, ou qualquer plano pedindo 5x: o motor recusa (`maxInstallments` / `allowedInstallments`).
3. Tabela com juros e 6x permitido mas **sem o conjunto de percentuais do 6x** numa faixa: a publicação é recusada (hoje o motor usaria em silêncio os percentuais do à vista).
4. Soma dos percentuais de uma faixa passando de 100% (ADM negativa): recusada na publicação e no motor.
5. Nova versão copiada de uma publicada perde `allowed_installments` ou os percentuais do 6x: a cópia tem de levá-los.

---

### Task 1: Migração 039 — estrutura das tabelas

**Files:**
- Create: `db/migrations/039-price-tables.sql`
- Create: `tests/integration/price-tables-schema.test.ts` (roda só com `TEST_DATABASE_URL`; sem ela, `describe.skip`)
- Modify: `docs/superpowers/specs/2026-12-09-tabela-precos-por-produto-design.md` (nova seção 14: planilha oficial, decisões D-A/D-B, nome KEV, e correção de que a 039 agora está em `db/migrations`)

**Interfaces:**
- Produces: tabelas e colunas exatamente como a API `app/api/admin/produtos/[id]/tabela-de-precos/route.ts` já consulta: `price_tables(id, product_id, version, name, status, iof_rate NUMERIC(9,6), interest_month NUMERIC(9,6), interest_party, max_installments, allowed_installments INT[] DEFAULT '{1,2,3,4,6}', parent_table_id, source_type, source_ref, source_hash, created_by, published_by, published_at, created_at)`; `price_plans(id, price_table_id, plan_code, group_code, display_name, coverage, deductible, list_price NUMERIC(14,6), max_installments, sort_order)`; `price_parties(price_table_id, party_code, label, method ∈ {fixed_amount,pct_of_net,pct_of_price,residual}, payee_kind, payee_ref, sort_order)`; `price_plan_fixed(price_table_id, price_plan_id, party_code, amount NUMERIC(14,6))` (existe porque a API a consulta; **não é usado** por este produto); `price_tiers(id, price_table_id, discount_pct)`; `price_tier_rates(price_table_id, tier_id, party_code, from_installments, rate NUMERIC(9,6))` (`from_installments`: a taxa vale de N parcelas em diante); `price_audit(id, entity, entity_id, action, before, after, user_id, at)`.
- `allowed_installments` é a única coluna nova em relação ao spec: lista de parcelamentos oferecidos (sem 5x).

- [ ] **Step 1: Escrever o teste de esquema (falhando)** em `tests/integration/price-tables-schema.test.ts`, usando `postgres(process.env.TEST_DATABASE_URL)` num schema descartável que recebe um `products` mínimo e depois a migração. Casos, cada um com `expect(...).rejects.toThrow()` ou `.resolves`:
  - `rejeita desconto 45` (`price_tiers.discount_pct`)
  - `rejeita segundo residual na mesma tabela`
  - `rejeita publicar sem plano`, `sem residual`, `com juros > 0 sem interest_party`
  - `rejeita publicar quando a soma das taxas de uma faixa passa de 1` (à vista e 6x, separadamente)
  - `rejeita publicar com 6x permitido e juros > 0 sem taxas de from_installments >= 5 em alguma faixa` (Review Focus 3)
  - `rejeita UPDATE/DELETE em filhos de tabela publicada`
  - `FK composta: taxa não aceita party_code de outra tabela`
  - `price_audit rejeita UPDATE e DELETE`
  - `guarda sem arredondar`: inserir `list_price 516.67`, `rate 0.4139` e `rate 0.123456` e ler de volta os mesmos valores
- [ ] **Step 2: Rodar e ver falhar.** Run: `$env:TEST_DATABASE_URL="<postgres descartável>"; npx vitest run tests/integration/price-tables-schema.test.ts` — Expected: FAIL (tabelas inexistentes).
- [ ] **Step 3: Escrever `db/migrations/039-price-tables.sql`** seguindo o SQL do spec §4 (convenções: `id TEXT DEFAULT gen_random_uuid()::text`, `TIMESTAMPTZ`, `ON DELETE RESTRICT`, FKs compostas) mais `allowed_installments`. Gatilhos em PL/pgSQL com `RAISE EXCEPTION ... USING ERRCODE = '23000'` e mensagem em português (a API já trata `23000`): (a) imutabilidade dos filhos quando a tabela-mãe não é `draft`; (b) validação ao mudar `status` para `published` (itens do teste); (c) `price_audit` apendável. **Não** incluir `price_table_assignments`, promoções, snapshots nem `distribution_entries` (fora desta fase).
- [ ] **Step 4: Rodar e ver passar.** Mesmo comando — Expected: PASS. Rodar também `npx vitest run` sem `TEST_DATABASE_URL` — Expected: integração ignorada, resto verde.
- [ ] **Step 5: Atualizar o spec (seção 14) e commitar.**

```bash
git add db/migrations/039-price-tables.sql tests/integration/price-tables-schema.test.ts docs/superpowers/specs/2026-12-09-tabela-precos-por-produto-design.md
git commit -m "feat(precos): migração 039 com tabelas de preço, faixas e comissões"
```

### Task 2: Motor — parcelamentos permitidos e distribuição sem arredondar

**Files:**
- Modify: `src/lib/price-engine.ts`
- Modify: `src/lib/format.ts` (nova `fmtMoney`)
- Create: `tests/fixtures/rc-adv-planilha-oficial.json` (extraído da planilha oficial: por faixa e plano, `preço`, `parcela6x`, e `kev/corretor/estipulante/adm` em R$ para à vista, 2x, 3x, 4x e 6x; mais os percentuais da tabela acima)
- Modify: `tests/unit/price-engine.test.ts`

**Interfaces:**
- Consumes: `computePrice(i: PriceInput): PriceResult` atual (já calcula `price = round2(list × (1−d))`, 2x–4x = `price ÷ n`, 6x = PMT arredondado, percentual por parcelamento via `from_installments`, ADM como resto).
- Produces: `PriceInput` ganha `maxInstallments?: number` e `allowedInstallments?: number[]`; `computePrice` lança `Error('parcelamento não permitido')` se `installments` não estiver em `allowedInstallments` ou exceder `maxInstallments`. `distributionPerInstallment` e `distributionTotal` deixam de ser arredondados (remover o `r2` por beneficiário); `price`, `installmentValue` e `total` continuam em centavos. `fmtMoney(n: number): string` em `src/lib/format.ts` — 2 casas, half-up, pt-BR; é o único ponto de arredondamento de exibição.

- [ ] **Step 1: Gerar o fixture** com um script Python avulso (não commitado) lendo a planilha oficial com `openpyxl data_only=True` e gravando o JSON; conferir à mão 2 linhas contra a tabela deste plano.
- [ ] **Step 2: Escrever os testes (falhando)** em `tests/unit/price-engine.test.ts`, bloco `describe('planilha oficial RC Advogados')`, parametrizado pelo fixture (5 faixas × 7 planos), com `parties = kev, broker, estipulante (pct_of_price) + adm (residual)`, as taxas da tabela deste plano (`from_installments` 1 e 5), `iofRate 0.0738`, `interestMonth 0.02`:
  - `preço da faixa e parcela 6x = planilha` (exatos em centavos)
  - `kev, broker, estipulante e adm = planilha` em à vista, 2x, 3x, 4x e 6x, com `toBeCloseTo(valor, 6)` (ex.: KEV 300k a 40% à vista = 496,008)
  - `2x/3x/4x = preço ÷ n` (300k a 40%: 360,00 / 240,00 / 180,00)
  - `a soma da distribuição é igual à parcela` com `toBeCloseTo(parcela, 9)` em todos os casos
  - `percentuais do fixture são consistentes`: em cada faixa, 2x/3x/4x repetem exatamente o conjunto do à vista, e cada conjunto soma 1 (pega o tipo de erro que existia na versão (2))
  - `lança: 100k em 2x` (`maxInstallments: 1`), `lança: 5x` (`allowedInstallments: [1,2,3,4,6]`), `lança: faixa cujas taxas somam mais de 100%`
  - `fmtMoney(496.008)` = `"496,01"` e `fmtMoney(1.005)` conforme half-up decimal (usar caso sem ambiguidade binária, ex. `fmtMoney(2.675)` = `"2,68"` com a implementação escolhida)
- [ ] **Step 3: Rodar e ver falhar.** Run: `npx vitest run tests/unit/price-engine.test.ts` — Expected: FAIL nos casos novos; os 8 antigos ainda verdes (ainda com `toEqual` em centavos).
- [ ] **Step 4: Implementar** as mudanças descritas em Interfaces. Atualizar os 8 casos antigos de `toEqual` para `toBeCloseTo(valor, 2)` por beneficiário (a distribuição deixou de ser arredondada); eles continuam provando que o cálculo por percentual não mudou.
- [ ] **Step 5: Rodar tudo.** Run: `npx vitest run tests/unit/price-engine.test.ts` — Expected: PASS (antigos + novos).
- [ ] **Step 6: Commit.**

```bash
git add src/lib/price-engine.ts src/lib/format.ts tests/unit/price-engine.test.ts tests/fixtures/rc-adv-planilha-oficial.json
git commit -m "feat(precos): motor valida parcelamentos e distribui sem arredondar"
```

### Task 3: Carga da planilha oficial como rascunho de RC Advogados

**Files:**
- Create: `db/migrations/040-seed-rc-advogados-price-table.sql`
- Create: `tests/integration/price-table-seed.test.ts` (só com `TEST_DATABASE_URL`)

**Interfaces:**
- Consumes: esquema da Task 1; `computePrice` e o fixture da Task 2.
- Produces: no produto `prod-rc-001`, uma `price_tables` **`draft`**, versão 1, `name 'RC Advogados — planilha oficial 18/12'`, `source_type 'spreadsheet'`, `source_ref 'RC ADV NOVA DUOLIFE_DESCONTOS_10_20_30_40_FORMATADOS IA corrigida.xlsx'`, `iof_rate 0.0738`, `interest_month 0.02`, `interest_party 'adm'`, `max_installments 6`, `allowed_installments {1,2,3,4,6}`; 7 planos com os preços de tabela acima (`100k` com `max_installments 1`; `coverage` do capital; `deductible` mantendo o do catálogo atual em `rc-advogados.ts`); 4 beneficiários (`kev` pct_of_price/payee `insurer`; `broker` pct_of_price/`sale_corretora`, rótulo "Corretor"; `estipulante` pct_of_price/`company`; `adm` residual/`company`); 5 faixas (0/10/20/30/40) com as taxas da tabela deste plano, `from_installments` 1 e 5. **Não publica nem atribui** a tabela a nada.

- [ ] **Step 1: Escrever o teste (falhando)** `price-table-seed.test.ts`: aplica 039+040 no banco descartável; `carrega 7 planos, 4 beneficiários, 5 faixas e 30 taxas`; `idempotente` (aplicar 040 duas vezes não duplica); para cada faixa, plano e n ∈ {1,2,3,4,6}, lê a tabela do banco, roda `computePrice` e compara com o fixture (`toBeCloseTo(valor, 6)`); `publicar a carga passa na validação` (`UPDATE ... SET status='published'` não lança).
- [ ] **Step 2: Rodar e ver falhar.** Run: `npx vitest run tests/integration/price-table-seed.test.ts` — Expected: FAIL (migração 040 não existe).
- [ ] **Step 3: Escrever `040-...sql`** com `INSERT ... WHERE NOT EXISTS` (chave: `product_id` + `source_ref`), ids `gen_random_uuid()::text`, valores exatamente como na planilha (sem arredondar nem recalcular), e pular silenciosamente se `prod-rc-001` não existir.
- [ ] **Step 4: Rodar e ver passar.** Mesmo comando — Expected: PASS.
- [ ] **Step 5: Commit.**

```bash
git add db/migrations/040-seed-rc-advogados-price-table.sql tests/integration/price-table-seed.test.ts
git commit -m "feat(precos): carga da planilha oficial RC Advogados como rascunho"
```

### Task 4: Tela e API de admin gerenciam parcelas permitidas e mostram valores arredondados

**Files:**
- Modify: `app/api/admin/produtos/[id]/tabela-de-precos/route.ts` (GET, PUT, POST `new_draft`)
- Modify: `app/admin/produtos/[id]/tabela-de-precos/page.tsx`
- Create: `src/lib/price-table-input.ts` (validação pura do corpo do PUT)
- Create: `tests/unit/price-table-input.test.ts`

**Interfaces:**
- Produces: `parsePriceTableInput(body: unknown): { ok: true; data: PriceTableInput } | { ok: false; error: string }` em `src/lib/price-table-input.ts` (move o `putSchema` e as checagens do `PUT` para lá). `PriceTableInput` ganha `allowedInstallments: number[]`. GET devolve o mesmo campo.

- [ ] **Step 1: Escrever os testes (falhando)** em `tests/unit/price-table-input.test.ts`: `aceita o payload da planilha oficial`; `recusa dois residuais`; `recusa juros > 0 sem interestParty`; `recusa faixa 45`; `recusa faixas repetidas`; `recusa allowedInstallments com valor > maxInstallments`; `recusa soma de taxas > 1 numa faixa`; `aceita taxa com 4 casas e valor com 2 casas sem alterá-los`.
- [ ] **Step 2: Rodar e ver falhar.** Run: `npx vitest run tests/unit/price-table-input.test.ts` — Expected: FAIL (módulo inexistente).
- [ ] **Step 3: Implementar `parsePriceTableInput`** extraindo o schema/checagens hoje inline no `PUT`; o `PUT` passa a chamá-la.
- [ ] **Step 4: Rodar e ver passar.** Mesmo comando — Expected: PASS.
- [ ] **Step 5: Ajustar a API.** `PUT` grava `allowed_installments`; `POST new_draft` copia `allowed_installments` (Review Focus 5); a cópia de taxas já leva `from_installments`.
- [ ] **Step 6: Ajustar a tela.** Campo de parcelas permitidas; todas as colunas calculadas e a simulação exibem via `fmtMoney` (valor armazenado nunca é arredondado ao gravar); a simulação passa `allowedInstallments` e `maxInstallments` ao `computePrice`.
- [ ] **Step 7: Verificar de ponta a ponta no navegador.** Com a Task 3 aplicada num banco local e `npm run dev`: abrir `/admin/produtos/prod-rc-001/tabela-de-precos`; conferir os 7 planos e, no 300k a 40%, preço 720,00, 2x 360,00, 6x 128,54 e KEV 496,01 (exibido; 496,008 armazenado); ativar edição, alterar uma taxa, salvar, recarregar (persiste), publicar (versão anterior vira `archived`), tentar editar a publicada (cria nova versão com 6x e parcelas permitidas copiados). Run: `npx tsc --noEmit` e `npx vitest run` — Expected: sem erros, tudo verde.
- [ ] **Step 8: Commit.**

```bash
git add src/lib/price-table-input.ts tests/unit/price-table-input.test.ts app/api/admin/produtos app/admin/produtos
git commit -m "feat(precos): tela gerencia parcelas permitidas e exibe valores arredondados"
```

### Task 5: Verificação final e revisão

- [ ] **Step 1:** Rodar `npx vitest run`, `npx tsc --noEmit` e `npm run lint`; todos limpos. Rodar os dois testes de integração contra o Postgres descartável.
- [ ] **Step 2:** Usar `superpowers:verification-before-completion` e `superpowers:requesting-code-review` sobre o diff da branch; resolver achados.
- [ ] **Step 3:** Parar e pedir ao usuário a decisão sobre merge/deploy (a 039 e a 040 rodam sozinhas no boot de produção). Só então `superpowers:finishing-a-development-branch`.

## Fora desta fase (planos próprios, depois)

1. **Modo sombra** em `calcularPrecoServidor`: calcula pela tabela, registra divergência, devolve o resultado antigo.
2. **Corte do RC Advogados:** `/api/portal/planos`, contrato e Asaas leem a tabela; snapshot por cotação; `products.pricing_strategy = 'price_table_v1'`; fim da dependência do Wix "Planos" e do catálogo em `rc-advogados.ts`.
3. **Split real no Asaas** por parcela (a planilha oficial não define o split; a (4) definia e foi descartada).
4. **Atribuição por corretora/parceiro/link, promoções (campanha sem juros, cupom ≤ 40%) e overrides de comissão por parceiro.**
5. **RC Médicos** (aguarda planilha-fonte G1–G8).
6. **Custo da seguradora (aba PREMIOS KEV):** não entra na distribuição; pode virar alerta de margem (KEV recebe menos que o custo, como no 100k a 40%: 213,559 contra 213,6862).

## Registro da execução (18/12/2026)

Tasks 1 a 5 executadas na branch `worktree-tabela-precos-rc-advogados`. Desvios em relação ao plano, todos por descoberta durante a implementação:

- **Juros só a partir de N parcelas (`interest_from_installments`).** O motor aplicava juros a toda parcela > 1 quando `interest_month > 0`; a planilha tem 2x–4x sem juros e só o 6x com 2% a.m. Nova coluna `price_tables.interest_from_installments` (RC Advogados = 5), novo campo `interestFromInstallments` no motor, na API e na tela. A validação de publicação passou a exigir os percentuais "de N parcelas em diante" a partir dessa coluna, e não de um 5 fixo.
- **Sem `fmtMoney` novo.** A tela usa o formatador `brl` local (`toLocaleString` pt-BR, 2 casas); nenhum formatador novo foi criado e `formatCurrency` não é importado.
- **2x–4x:** o valor cobrado é `ROUND(preço ÷ n, 2)`; a planilha divide sem arredondar (ex.: 1mi em 3x = 677,776667). Os testes aceitam diferença de até meio centavo na parcela e na distribuição nesses casos. Consequência a decidir na fase de cobrança: 3 × parcela pode diferir do preço em 1 centavo (resto de centavos na última parcela, spec §4.1 item 7).
- **`price_plan_fixed`** continua na migração só porque a API a consulta; o bloqueio "valor fixo ainda não é editável" foi mantido, já que o RC Advogados não usa valor fixo.
- **Teste de API com banco real** (`tests/integration/price-table-api.test.ts`, auth simulada) no lugar da verificação manual no navegador: a tela exige login de administrador. Ele pegou um erro real (parâmetro `integer[]` enviado como `text[]`). **A tela em si não foi aberta no navegador.**
- Planilha oficial lida do arquivo `... IA corrigida.xlsx`; fixture em `tests/fixtures/rc-adv-planilha-oficial.json` (155 casos).

### Revisão independente (18/12/2026) e correções
Revisor (Opus, contexto limpo) sobre `42307c5..9485eeb`: nenhum achado crítico. Corrigidos, cada um com teste que falhava antes:
- **Arredondamento do motor:** `Math.round(n + EPSILON)` não era half-up decimal (43.639 divergências de 1 centavo em preços de R$ 100–10.000; ex.: 100,35 a 30% dava 70,24, certo 70,25). Agora limpa o ponto flutuante a 12 dígitos antes de arredondar.
- **Publicação com juros:** a regra só exigia que existisse algum percentual "de N em diante"; agora cada parcelamento com juros precisa usar esse conjunto (SQL e zod). Na tela, "Juros a partir de" e "A partir de quantas parcelas" andam juntos.
- **Imutabilidade:** `UPDATE` não pode mais mover linhas para fora de tabela publicada; `INSERT` já como publicada é recusado; `TRUNCATE` do histórico é bloqueado.
- **Concorrência:** publicar e criar versão travam o produto (`FOR UPDATE`).
- **Tela:** baixar o máximo de parcelas remove as parcelas permitidas acima dele.
Não corrigidos (registrados): migração 039 não re-executável (protegida por `schema_migrations`); `payee_ref` perdido ao salvar; limites de casas decimais no zod; validação de entrada do motor (NaN/negativo); auditoria `save_draft` só com contagens; conflito entre dois admins editando o mesmo rascunho.
