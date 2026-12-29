# Corte da venda para a tabela de preços — Plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** O preço de venda do RC Advogados que passa pelo DuoLife (portal, vendedores, links, MCP, contrato, Asaas) é lido só da tabela de preços publicada, com descontos 0/10/20/30/40%, 6x com juros e promoção "6x sem juros" ligada por administrador.

**Architecture:** `calcularPrecoServidor` (`src/lib/pricing.ts`, 11 chamadores) mantém a assinatura e ganha `origem`, `snapshot` e duas chaves (`price_table_shadow`, `price_table_enabled`). Um módulo novo lê a tabela publicada e as promoções e usa `computePrice` (motor já testado com 155 casos da planilha). `/api/portal/planos` entrega a grade pronta; o formulário só exibe. Vendas vindas do site Wix (`origem: 'wix'`) e cotações antigas sem snapshot seguem no cálculo antigo.

**Tech Stack:** Next.js (app router), TypeScript, `postgres` (porsager), zod, Vitest (unit com `global._pg` mockado como em `tests/unit/pricing.test.ts`; integração com `tests/integration/_db.ts` e `TEST_DATABASE_URL`).

**Spec:** `docs/superpowers/specs/2026-12-18-corte-venda-tabela-precos-design.md` (aprovado em 18/12/2026). Base já pronta: migrações 039/040, `src/lib/price-engine.ts`, tela `app/admin/produtos/[id]/tabela-de-precos`.

## Global Constraints

- Descontos válidos, do vendedor e do cupom: **0, 10, 20, 30, 40** (inteiros). Qualquer outro valor é erro, nunca arredondado.
- **Não acumulam:** desconto do vendedor > 0 **e** cupom informado = cupom recusado. Link público conta como desconto do vendedor.
- 6x com **2% a.m.** a partir do 5x (`interest_from_installments = 5`); sem 5x; 100k só à vista; plano 200k não existe na tabela → `calcularPrecoServidor` devolve `null`.
- Valor cobrado = preço e parcela arredondados a centavos **uma vez** pelo `computePrice`; nada de multiplicar strings do Wix no caminho novo.
- Chaves em `system_settings` (`getSystemSetting`, padrão `'false'`): `price_table_shadow`, `price_table_enabled`. Ligar `enabled` faz a tabela ser a fonte; desligar volta ao Wix **para cotações novas**.
- Cotação grava snapshot no `client_data`: `priceTableId`, `priceTableVersion`, `descontoOrigem` (`'vendedor' | 'cupom' | 'nenhum'`), `cupomCodigo`, `semJuros`, `origemVenda`. Emissão (contrato/Asaas) usa o snapshot e **não revalida cupom no Wix**.
- Falha segura: chave ligada sem tabela publicada, ou erro ao ler → cálculo antigo + `logger.error('pricing.table.unavailable')`; nunca preço vazio.
- Textos de erro/UI em pt-BR. Migração só aditiva. **Sem merge, push nem deploy**; a 041 roda no boot de produção.
- Fora de escopo: RC Médicos e demais ramos, comissão/split no Asaas, migrar cupons, remover o leitor do Wix, alterar o site Wix.

## Review Focus

1. Desconto vindo como string/NaN/negativo/`'10'`/15 ou 5 em qualquer ponto de entrada → recusa com mensagem, sem cobrar (Task 1, 3).
2. Cupom e desconto do vendedor juntos, inclusive link público com cupom no corpo (Task 1, 4).
3. Promoção que termina (ou é desligada) entre a cotação e a emissão → emissão mantém sem juros (Task 3).
4. Nova versão da tabela publicada entre a cotação e a emissão → emissão usa a versão do snapshot (Task 3).
5. Parcelamento não permitido pedido (5x, 2x no 100k): hoje vira 1x em silêncio; no caminho novo é erro (Task 3).

## Estrutura de arquivos

- Create `src/lib/price-discount-rules.ts` — regras puras de desconto.
- Create `db/migrations/041-price-promotions.sql` — tabela `price_promotions`.
- Create `src/lib/price-table-runtime.ts` — leitura da tabela publicada/por versão, promoções ativas, grade.
- Modify `src/lib/pricing.ts` — origem, snapshot, chaves, paralelo, fallback.
- Modify os chamadores de `calcularPrecoServidor` (lista na Task 4), `app/api/portal/planos/route.ts`, `app/api/portal/validar-cupom/route.ts`.
- Modify `src/components/portal/DynamicCotacaoForm.tsx`, `src/components/modals/EditarPropostaModal.tsx`.
- Create `app/api/admin/produtos/[id]/promocoes/route.ts`; modify `app/admin/produtos/[id]/tabela-de-precos/page.tsx` (seção Promoções).
- Tests: `tests/unit/price-discount-rules.test.ts`, `tests/unit/pricing-table.test.ts`, `tests/integration/price-runtime.test.ts`, `tests/integration/price-promotions-api.test.ts`.

---

### Task 1: Regras de desconto (puras)

**Files:** Create `src/lib/price-discount-rules.ts`; Test `tests/unit/price-discount-rules.test.ts`.

**Interfaces:**
- Produces:
  - `export const DESCONTOS_VALIDOS = [0, 10, 20, 30, 40] as const`
  - `export class PrecoRegraError extends Error { code: 'desconto_fora_das_faixas' | 'cupom_com_desconto_vendedor' | 'parcelamento_nao_permitido'; }`
  - `export function resolverDesconto(i: { vendedor: unknown; cupom: number | null; temCupom: boolean }): { percentual: 0|10|20|30|40; origem: 'vendedor' | 'cupom' | 'nenhum' }` — lança `PrecoRegraError`.

- [ ] **Step 1: Escrever os testes (falhando).** Casos, com as mensagens exatas:
  - `resolverDesconto({vendedor: 0, cupom: null, temCupom: false})` → `{percentual: 0, origem: 'nenhum'}`.
  - vendedor `20` → `{20, 'vendedor'}`; vendedor `'20'` (string) → igual; cupom `30` com `temCupom: true` e vendedor 0 → `{30, 'cupom'}`.
  - vendedor `15`, `5`, `45`, `-10`, `NaN`, `'abc'` → lança `desconto_fora_das_faixas` com mensagem `Desconto de X% não está disponível. Use 10%, 20%, 30% ou 40%.` (X = valor recebido; para NaN/'abc' a mensagem `Desconto inválido. Use 10%, 20%, 30% ou 40%.`).
  - cupom `5` e `35` → `desconto_fora_das_faixas`.
  - vendedor `10` e `temCupom: true` → `cupom_com_desconto_vendedor`, mensagem `Não é possível usar cupom junto com desconto do vendedor. Remova um dos dois.`
  - vendedor `0` e `temCupom: true` com `cupom: 0` → origem `'nenhum'`, percentual 0 (cupom sem desconto).
- [ ] **Step 2:** `npx vitest run tests/unit/price-discount-rules.test.ts` → FAIL.
- [ ] **Step 3: Implementar** as três exportações em `src/lib/price-discount-rules.ts`. Normaliza `vendedor` com `Number()`; aceita só inteiros de `DESCONTOS_VALIDOS`.
- [ ] **Step 4:** mesmo comando → PASS.
- [ ] **Step 5: Commit** `feat(precos): regras de desconto 0/10/20/30/40 e exclusividade cupom × vendedor`.

### Task 2: Promoções e leitor da tabela publicada

**Files:** Create `db/migrations/041-price-promotions.sql`, `src/lib/price-table-runtime.ts`; Test `tests/integration/price-runtime.test.ts`.

**Interfaces:**
- Consumes: `computePrice`, `PriceInput`, `PriceResult` de `@/lib/price-engine`; `sql` de `@/lib/pg`; tabelas da 039/040.
- Produces (em `price-table-runtime.ts`):
  - `export interface LoadedPriceTable { id: string; version: number; productId: string; iofRate: number; interestMonth: number; interestFromInstallments: number; maxInstallments: number; allowedInstallments: number[]; plans: { planCode: string; displayName: string; coverage: number; listPrice: number; maxInstallments: number | null; franchise: number | null }[]; tiers: { discountPct: number; rates: PriceRateRow[] }[]; parties: PricePartyRow[] }`
  - `export function loadPublishedPriceTable(productId: string): Promise<LoadedPriceTable | null>` — tabela com `status = 'published'`; cache em memória de 30 s por produto.
  - `export function loadPriceTableById(id: string): Promise<LoadedPriceTable | null>` — qualquer status (para snapshot); sem cache de promoção.
  - `export function getActivePromotion(productId: string, now?: Date): Promise<{ id: string; kind: 'no_interest'; installments: number[] } | null>`
  - `export function priceFromTable(t: LoadedPriceTable, i: { planCode: string; installments: number; discountPct: number; semJuros: boolean }): PriceResult & { listPrice: number }` — lança `PrecoRegraError('parcelamento_nao_permitido')` se o parcelamento não é permitido; devolve erro de plano desconhecido como `null` no chamador (aqui lança `Error('plano não encontrado')`).
  - `export function buildPriceGrid(t: LoadedPriceTable, opts: { semJuros: boolean }): Record<string /*planCode*/, Record<string /*desconto*/, Record<string /*n*/, { parcela: number; total: number }>>>`

- [ ] **Step 1: Migração 041** (`db/migrations/041-price-promotions.sql`, aditiva): `price_promotions(id TEXT PK DEFAULT gen_random_uuid()::text, product_id TEXT NOT NULL REFERENCES products(id), kind TEXT NOT NULL CHECK (kind='no_interest'), installments INTEGER[] NOT NULL DEFAULT '{6}', name TEXT NOT NULL, starts_at TIMESTAMPTZ NULL, ends_at TIMESTAMPTZ NULL, active BOOLEAN NOT NULL DEFAULT false, created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at))` + índice `(product_id, active)`. `IF NOT EXISTS` onde couber.
- [ ] **Step 2: Escrever os testes de integração (falhando)** em `tests/integration/price-runtime.test.ts` com `createScratchDb(['039-...','040-...','041-...'])`, publicando a tabela do seed antes (UPDATE para `published`):
  - `loadPublishedPriceTable('prod-rc-001')` devolve 7 planos, 5 faixas, `allowedInstallments [1,2,3,4,6]`; sem tabela publicada devolve `null`.
  - Para os 155 casos de `tests/fixtures/rc-adv-planilha-oficial.json`: `priceFromTable` bate `price`/`installment` (tolerância 0,005 nos 2x–4x, como em `price-engine.test.ts`).
  - Valores fixos: 300k, 0%, 6x → parcela `214.23`, `total` `1285.38`; 300k, 40%, 6x → `128.54`; 300k, 40%, 2x → `360.00`; `semJuros: true` 300k, 40%, 6x → `120.00` (total 720).
  - `priceFromTable` 100k em 2x e qualquer plano em 5x → `PrecoRegraError('parcelamento_nao_permitido')`.
  - `buildPriceGrid` contém `300k['40']['6'] = {parcela: 128.54, total: 771.24}` e **não** tem a chave `'5'` nem `'2'` para o 100k.
  - Promoções: sem registro → `null`; registro `active=true` sem datas → ativa; `starts_at` futuro → `null`; `ends_at` passado → `null`; `active=false` → `null`.
- [ ] **Step 3:** `$env:TEST_DATABASE_URL=...; npx vitest run tests/integration/price-runtime.test.ts` → FAIL.
- [ ] **Step 4: Implementar** `price-table-runtime.ts`. `priceFromTable` monta o `PriceInput` (juros = 0 se `semJuros`, senão `interestMonth` da tabela) e chama `computePrice`; usa o `maxInstallments` do plano quando existir. Carregamento em consultas simples às tabelas 039.
- [ ] **Step 5:** mesmo comando → PASS; `npx tsc --noEmit` limpo.
- [ ] **Step 6: Commit** `feat(precos): promoções e leitor da tabela publicada para a venda`.

### Task 3: `calcularPrecoServidor` com tabela, snapshot, chaves e modo paralelo

**Files:** Modify `src/lib/pricing.ts`; Test `tests/unit/pricing-table.test.ts` (mock de `@/lib/price-table-runtime` e `@/lib/system-settings`); manter `tests/unit/pricing.test.ts` verde sem alteração.

**Interfaces:**
- Consumes: Tasks 1 e 2.
- Produces: `CalcularPrecoServidorParams` ganha `origem?: 'duolife' | 'wix'` (padrão `'duolife'`) e `snapshot?: PriceSnapshot | null`; `PrecoCalculado` ganha campos **opcionais** `fonte?: 'tabela' | 'legado'`, `priceTableId?: string`, `priceTableVersion?: number`, `descontoOrigem?: 'vendedor' | 'cupom' | 'nenhum'`, `cupomCodigo?: string | null`, `semJuros?: boolean`. `export interface PriceSnapshot { priceTableId: string; priceTableVersion: number; descontoPercentual: number; descontoOrigem: 'vendedor' | 'cupom' | 'nenhum'; cupomCodigo: string | null; semJuros: boolean }`. `export function snapshotFromClientData(cd: Record<string, any>): PriceSnapshot | null` (devolve `null` se faltar `priceTableId`).
- Comportamento: usa a tabela quando (`origem !== 'wix'`) e (`isRcAdvogados`) e (`price_table_enabled === 'true'` **ou** há `snapshot`). Com `snapshot`: carrega a versão por id, usa o desconto e a promoção congelados, sem consultar cupom no Wix. Sem `snapshot`: `resolverDesconto` com o cupom lido do Wix (só o percentual e se existe), promoção por `getActivePromotion`. Qualquer falha de leitura → caminho antigo + `logger.error('pricing.table.unavailable')`. `price_table_shadow === 'true'` e `enabled` desligado → calcula os dois, loga `logger.warn('pricing.shadow.divergence', {...})` quando `valorTotal`/`valorParcela` diferem e devolve o legado. `PrecoRegraError` **não** é engolido pelo fallback.

- [ ] **Step 1: Testes (falhando)** em `tests/unit/pricing-table.test.ts`:
  - chave desligada, sem snapshot → resultado idêntico ao atual (reusar 3 casos de `pricing.test.ts`), `fonte: 'legado'`.
  - chave ligada, 300k, 40%, 6x, `origem` padrão → `valorTotal 771.24`, `valorParcela 128.54`, `qtdParcelas 6`, `fonte: 'tabela'`, `priceTableId` preenchido.
  - `origem: 'wix'` com chave ligada → legado.
  - chave ligada, 200k → `null`.
  - desconto 15 → lança `desconto_fora_das_faixas`; vendedor 10 + cupom → lança `cupom_com_desconto_vendedor`; 5x e 100k em 2x → lança `parcelamento_nao_permitido`.
  - **Review Focus 3:** snapshot com `semJuros: true`, promoção hoje inativa → 300k 40% 6x continua `120.00 × 6`.
  - **Review Focus 4:** snapshot da versão 1 com a versão 2 publicada (tabela mockada com preço diferente) → usa a versão 1.
  - leitor da tabela lança erro com chave ligada → devolve valor legado e chama `logger.error`.
  - modo paralelo: 300k 6x → devolve legado (200,00 × 6) e loga divergência uma vez; 300k à vista → não loga.
- [ ] **Step 2:** `npx vitest run tests/unit/pricing-table.test.ts` → FAIL.
- [ ] **Step 3: Implementar** em `pricing.ts`, extraindo o corpo atual para `calcularPrecoLegado(params)` sem mudá-lo, e a nova função como orquestradora. Cupom do Wix continua sendo lido por `getCupomDescontoValido` (só para o percentual).
- [ ] **Step 4:** `npx vitest run tests/unit/pricing-table.test.ts tests/unit/pricing.test.ts` → PASS.
- [ ] **Step 5: Commit** `feat(precos): calcularPrecoServidor lê a tabela publicada (chave, snapshot, modo paralelo)`.

### Task 4: Chamadores gravam snapshot e usam origem

**Files:** Modify `app/api/cotacoes/route.ts` (~489), `app/api/cotacoes/[id]/route.ts` (~380), `app/api/portal/cotacoes/[id]/gerar-contrato/route.ts` (~122), `src/lib/gotenberg-contract-generator.ts` (~453), `src/lib/pdf-contract-generator.ts` (~2605), `src/lib/asaas-service.ts` (~400), `src/lib/rc-service.ts` (~200 e ~661), `app/api/internal/rc/quotes/route.ts` (~87), `src/lib/mcp/services/sales-service.ts` (~668 e ~798), `app/api/v1/integracao/wix/cotacoes/route.ts` (~208); Test `tests/unit/pricing-callers.test.ts`.

**Interfaces:** Consumes `PriceSnapshot`, `snapshotFromClientData`, `PrecoRegraError`. Produces: `export function snapshotFields(p: PrecoCalculado, origem: 'duolife' | 'wix'): Record<string, unknown>` em `pricing.ts` (`priceTableId`, `priceTableVersion`, `descontoOrigem`, `cupomCodigo`, `semJuros`, `origemVenda`).

- [ ] **Step 1: Testes (falhando)** `tests/unit/pricing-callers.test.ts`: `snapshotFields` com resultado da tabela devolve os 6 campos; com resultado legado devolve só `origemVenda`. O POST de `app/api/cotacoes/route.ts` (mocks como em `tests/unit/cotacoes-partner-user-fallback.test.ts`) com desconto 15 → status 422 e `error` em pt-BR; com `publicToken` e `cupomCodigo` no corpo → o cupom é ignorado (status 201 e `descontoOrigem` do link); gravação do `client_data` inclui `priceTableId` quando a chave está ligada.
- [ ] **Step 2:** rodar → FAIL.
- [ ] **Step 3: Implementar.** Criação e edição de cotação (`cotacoes/route.ts`, `cotacoes/[id]/route.ts`, MCP, interna): calculam **sem** snapshot e gravam `snapshotFields` no `client_data`; capturam `PrecoRegraError` e respondem 422 com a mensagem. Emissão (`gerar-contrato`, `gotenberg`, `pdf`, `asaas-service`, `rc-service`): passam `snapshot: snapshotFromClientData(clientData)`. Integração Wix passa `origem: 'wix'`. Chamadores sem `flowKey` seguem a regra de RC Advogados existente.
- [ ] **Step 4:** `npx vitest run` (suíte toda) → PASS; `npx tsc --noEmit` limpo.
- [ ] **Step 5: Commit** `feat(precos): cotações gravam snapshot de preço; Wix segue no cálculo antigo`.

### Task 5: API de planos com grade e validação de cupom

**Files:** Modify `app/api/portal/planos/route.ts`, `app/api/portal/validar-cupom/route.ts`; Test `tests/unit/portal-planos-grid.test.ts`.

**Interfaces:** Consumes `loadPublishedPriceTable`, `buildPriceGrid`, `getActivePromotion`. Produces: cada plano de RC Advogados na resposta de `GET /api/portal/planos` ganha `precos` (formato de `buildPriceGrid` para o plano), e a raiz ganha `parcelasPermitidas: number[]`, `descontosDisponiveis: [0,10,20,30,40]`, `promocaoSemJuros: boolean`, `fontePreco: 'tabela' | 'legado'`. Os campos antigos (`parcela`, `parcela2X`…) continuam presentes.

- [ ] **Step 1: Testes (falhando):** com chave ligada e tabela mockada, a resposta traz `fontePreco: 'tabela'`, `precos['40']['6']` do 300k `{parcela: 128.54, total: 771.24}`, `promocaoSemJuros: false`; com promoção ativa o mesmo 300k 40% 6x vem `{parcela: 120, total: 720}` e `promocaoSemJuros: true`; chave desligada → `fontePreco: 'legado'` e sem `precos`. `validar-cupom`: cupom Wix de 5% → 400 `Desconto de 5% não está disponível...`; cupom de 20% → ok com `desconto: 20`; corpo com `descontoVendedor: 10` → 400 `Não é possível usar cupom junto com desconto do vendedor...`.
- [ ] **Step 2:** rodar → FAIL. **Step 3: Implementar.** **Step 4:** PASS + `tsc`.
- [ ] **Step 5: Commit** `feat(precos): /api/portal/planos entrega a grade da tabela; cupom só nas faixas`.

### Task 6: Formulário e edição de proposta usam a grade

**Files:** Modify `src/components/portal/DynamicCotacaoForm.tsx` (opções de parcelas ~1274, desconto/cupom ~439/1231/1504), `src/components/modals/EditarPropostaModal.tsx`, `src/components/portal/DescontoDrawer.tsx`; Test `tests/unit/cotacao-grade.test.ts` (função pura nova `opcoesDaGrade`).

**Interfaces:** Produces em `src/lib/plan-resolution.ts`: `export function opcoesDaGrade(precos: Record<string, Record<string, {parcela: number; total: number}>> | undefined, desconto: number, permitidas: number[]): { qtd: number; valor: number }[]` — `[]` se `precos` ausente (o chamador usa `calcularOpcoesParcelamentoForm` como antes quando `fontePreco === 'legado'`).

- [ ] **Step 1: Testes (falhando):** `opcoesDaGrade(grade300k, 40, [1,2,3,4,6])` → `[{1,720},{2,360},{3,240},{4,180},{6,128.54}]`; sem a chave `'5'`; desconto sem faixa → `[]`.
- [ ] **Step 2:** FAIL. **Step 3: Implementar** a função e ligar no formulário: se `fontePreco === 'tabela'` usa `opcoesDaGrade`; seletor do desconto do vendedor vira escolha entre 0/10/20/30/40; com cupom aplicado o seletor fica travado em 0 e, com desconto > 0, o campo de cupom é desabilitado; mensagens do servidor (422) são exibidas.
- [ ] **Step 4:** PASS + `tsc`. **Step 5: verificação no navegador** (`preview_start`, login do usuário): conferir 300k a 40% em 6x = `R$ 128,54`, que não aparece 5x e que o 100k só mostra à vista. **Step 6: Commit** `feat(precos): formulário e proposta exibem a grade do servidor`.

### Task 7: Promoções (API e tela de administração)

**Files:** Create `app/api/admin/produtos/[id]/promocoes/route.ts`; Modify `app/admin/produtos/[id]/tabela-de-precos/page.tsx`, `app/api/admin/produtos/planos/route.ts`; Test `tests/integration/price-promotions-api.test.ts` (mesmo molde de `price-table-api.test.ts`).

**Interfaces:** `GET` → `{ promocoes: [...], ativaAgora: boolean }`; `POST { name, startsAt?: string, endsAt?: string }` cria **inativa**; `PATCH { id, active?: boolean, name?, startsAt?, endsAt? }`. Só `isPlatformAdmin`. Toda mudança grava em `price_audit` (`entity 'price_promotion'`).

- [ ] **Step 1: Testes (falhando):** 403 para quem não é administrador de plataforma; POST cria inativa e a auditoria registra `create`; PATCH `active: true` torna `getActivePromotion` não-nulo; `endsAt` anterior a `startsAt` → 400; PATCH em promoção de outro produto → 404.
- [ ] **Step 2:** FAIL. **Step 3: Implementar** a rota e a seção "Promoções" na tela (lista, criar com nome e datas opcionais, ligar/desligar com confirmação "Todas as vendas passam a ser cobradas no 6x sem juros enquanto a promoção estiver ativa").
- [ ] **Step 4: Fim da edição de preço pelo Wix (spec 6.7).** Em `app/api/admin/produtos/planos/route.ts`, com `price_table_enabled === 'true'`, gravações de valores de plano do RC Advogados respondem 409 `Os valores do RC Advogados agora são alterados em Tabela de preços.` (cupons continuam editáveis). Teste: chave ligada → 409; chave desligada → comportamento atual.
- [ ] **Step 5:** PASS + `tsc`. **Step 6:** verificar a tela no navegador. **Step 7: Commit** `feat(precos): promoção 6x sem juros pelo administrador; valores só pela tabela nova`.

### Task 8: Verificação, roteiro de virada e revisão

- [ ] **Step 1:** Suíte completa com banco: `$env:TEST_DATABASE_URL=...; npm test` → tudo verde; `npx tsc --noEmit` limpo; `node scripts/migrate.mjs` num banco novo aplica 041.
- [ ] **Step 2:** Teste ponta a ponta local (cópia do banco, chave ligada): criar cotação 300k 40% 6x → `client_data` com snapshot; publicar nova versão com preço maior; gerar contrato → valor continua `771,24`; ligar promoção → nova cotação sai `120,00 × 6`, a antiga não muda.
- [ ] **Step 3:** Escrever `docs/superpowers/plans/2026-12-18-roteiro-de-virada.md` com: (a) ligar `price_table_shadow` e ler `pricing.shadow.divergence` por alguns dias (esperado: só 6x e cupom de 5%); (b) comunicar parceiros/corretores o 6x com juros (+7,1%) e checar textos de contrato; (c) trocar/apagar os 2 cupons de 5% no Wix; (d) ligar `price_table_enabled`; (e) volta: desligar a chave (cotações já gravadas não mudam).
- [ ] **Step 4:** Pedir revisão independente do diff (`superpowers:requesting-code-review`), verificar cada achado e corrigir.
- [ ] **Step 5:** **Parar e pedir ao usuário a decisão sobre merge/deploy** (041 roda no boot); só então `superpowers:finishing-a-development-branch`.
