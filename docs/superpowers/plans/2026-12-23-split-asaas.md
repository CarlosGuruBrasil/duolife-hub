# Split de pagamento no Asaas — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Na emissão de cada cobrança Asaas de cotação com tabela de preços, repartir automaticamente os valores entre as carteiras configuradas **por tabela de preços (cada produto e cada versão da sua tabela, de forma independente)**, gerenciável por tela e com liga/desliga que deixa o fluxo idêntico ao de hoje quando desligado.

**Architecture:** A tabela de preços diz quanto cada beneficiário recebe; uma configuração por tabela de preços (`split_party_routes`, chaveada por `price_table_id`) diz para onde vai cada um (conta emissora, carteira cadastrada, corretora da venda ou parceiro da venda). Um módulo puro calcula valores fixos por cobrança; um orquestrador resolve destinos e aplica as travas; os três pontos de criação de cobrança anexam o `split` e, se o Asaas recusar, reemitem sem split e registram para revisão. Tela `/admin/split` gerencia carteiras, rotas, prontidão, liga/desliga e simulador.

**Tech Stack:** Next.js 15, TypeScript, `postgres` (tag `sql`), vitest 5, migrações SQL em `db/migrations` (aplicadas por `scripts/migrate.mjs` no `npm start`).

**Spec:** `docs/superpowers/specs/2026-12-23-split-asaas-design.md` (base: `docs/superpowers/specs/2026-12-09-tabela-precos-por-produto-design.md`). Branch `feat/split-asaas`, worktree `../duolife-hub-split`, a partir da `origin/main`.

## Global Constraints

- Nenhum percentual novo: valores vêm de `priceFromTable(...).distributionPerInstallment` (`src/lib/price-table-runtime.ts`).
- Nenhum `party_code`, nome de seguradora ou carteira fixo no código: tudo vem de `split_party_routes`, `split_wallets`, cadastro de corretora/parceiro.
- Valores em reais com 2 casas, half-up, via `toCents`/`fromCents` de `src/lib/billing-v2/schedule.ts`. Split sempre em `fixedValue` (nunca `percentualValue`).
- Destino `issuer` NUNCA entra no array `split`; o walletId da própria conta emissora nunca entra. Carteira repetida no array é somada numa única entrada.
- A taxa do Asaas é arcada pela Duolife (confirmado): repasses em valor cheio; a taxa sai do que sobra na conta emissora.
- Beneficiário da tabela sem destino ⇒ split não aplicado, motivo registrado (nunca repartir só parte do dinheiro).
- Configuração de destinos e liga/desliga são **independentes por tabela de preços** (`price_table_id`): ligar, desligar ou editar a de um produto/versão não toca nenhuma outra. Uma tabela nova (nova versão) nasce desligada e sem rotas, com opção de copiar da versão anterior. A chave geral `split_enabled` é só o freio de emergência global.
- O split de uma cobrança usa a configuração da tabela congelada no snapshot da cotação (`snapshot.priceTableId`), não a vigente hoje.
- Chaves `system_settings` (lidas por `getSystemSetting`): `split_enabled`, `split_obrigatorio`, `split_fee_config`; todas nascem desligadas. Desligado ⇒ payload ao Asaas idêntico ao de hoje e nenhuma consulta nova.
- Split só em cotações com snapshot (`snapshotFromClientData(clientData) !== null`) e sem `customValues.valorTotal` manual.
- Falha de split nunca impede o cliente de pagar: reemite sem split uma vez e registra `pendente_revisao`.
- Carteira obrigatória para comercializar somente com `split_obrigatorio = 'true'` E a tabela de preços vigente do produto com split ligado cujo destino use `sale_corretora`/`sale_partner`.
- Migração nova: `db/migrations/042-asaas-split.sql`, aditiva e idempotente. Textos de UI e erros em português.
- Commits pequenos por tarefa; no fim, `npx vitest run` e `npx tsc --noEmit`.

## Review Focus

- Tabela com beneficiário sem destino configurado → sem split, motivo registrado (Tasks 2 e 4); a tabela não pode ser ligada nesse estado (Task 4).
- Nova versão de tabela publicada → nasce desligada e sem rotas; cotações já feitas na versão antiga continuam com a configuração da versão antiga (Tasks 4 e 5).
- Ligar, desligar ou editar a configuração de um produto não altera nenhum outro produto nem outra versão (Task 4).
- Distribuição maior que a parcela → sem split (Task 2).
- Mesma carteira em dois destinos (ex.: Net4Life como corretora e ADM) → uma entrada somada (Task 2).
- Entrada v2 com resíduo de centavos → proporção por valor da cobrança (Task 2).
- Corretora/parceiro sem carteira: com `split_obrigatorio` desligado a venda sai sem split; ligado, nova cotação e cobrança são recusadas com mensagem clara (Tasks 5 e 12).
- walletId de subconta da Duolife inexistente → "não encontrada" não bloqueia mas fica só `formato_ok`; encontrada → `subconta_verificada` (Task 3).
- walletId fora do formato, repetido em qualquer lugar, ou removido de carteira ainda usada por rota → recusado (Tasks 3 e 10).
- Asaas recusa o split (carteira inválida/fora da lista) → reemite sem split, cotação continua pagável (Task 6).
- Cobrança recriada (`forceRecreate`) remonta o split pelo preço do snapshot (Task 7).
- Venda transferida para outra corretora/parceiro com cobrança com split em aberto → transferência bloqueada com mensagem (Task 14).
- Valor da cobrança editado pelo admin com split aplicado → split recalculado junto; se não der, edição recusada e cobrança recriada (Task 14).
- Comissão da corretora paga pelo split não pode aparecer como "a pagar" (risco de pagar duas vezes); cancelamento por inadimplência NÃO estorna comissão `via_split`: o que foi repassado por parcela paga fica com quem recebeu (Task 14).
- Carteira trocada com cobranças em aberto → aviso de que elas seguem para a carteira anterior (Task 14).
- Carteiras de sandbox usadas em produção (ou o inverso) → sem split (Tasks 1 e 5).
- Reativação por cancelamento indevido: parcelas restantes com valor diferente da parcela original recebem repasse proporcional ao valor (Task 13).

---

### Task 1: Migração 042 e configuração global

**Files:**
- Create: `db/migrations/042-asaas-split.sql`, `src/lib/split/config.ts`
- Test: `tests/unit/split-config.test.ts`

**Interfaces — tabelas (042):**
- `split_wallets (id TEXT PK DEFAULT gen_random_uuid()::text, label TEXT NOT NULL, wallet_id TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'formato_ok' CHECK (status IN ('formato_ok','subconta_verificada','confirmada')), active BOOLEAN NOT NULL DEFAULT true, created_by TEXT, created_at TIMESTAMPTZ DEFAULT NOW())`
- `split_table_config (price_table_id TEXT PK REFERENCES price_tables(id), enabled BOOLEAN NOT NULL DEFAULT false, updated_by TEXT, updated_at TIMESTAMPTZ DEFAULT NOW())`
- `split_party_routes (price_table_id TEXT REFERENCES price_tables(id), party_code TEXT, destination_kind TEXT NOT NULL CHECK (destination_kind IN ('issuer','wallet','sale_corretora','sale_partner')), split_wallet_id TEXT REFERENCES split_wallets(id), PRIMARY KEY (price_table_id, party_code), CHECK ((destination_kind = 'wallet') = (split_wallet_id IS NOT NULL)))`
- `corretoras` e `partners` ganham `asaas_wallet_id TEXT`, `asaas_wallet_status TEXT CHECK (asaas_wallet_status IN ('formato_ok','subconta_verificada','confirmada'))` e índice único parcial em `asaas_wallet_id WHERE asaas_wallet_id IS NOT NULL`.
- `asaas_split_log (id BIGSERIAL PK, cotacao_id TEXT, asaas_payment_id TEXT, billing_role TEXT, status TEXT CHECK (status IN ('aplicado','sem_split','pendente_revisao')), reason TEXT, split JSONB, error TEXT, created_at TIMESTAMPTZ DEFAULT NOW())` + índice em `cotacao_id`.

**Interfaces — `config.ts`:**
- `isSplitEnabled(): Promise<boolean>`, `isSplitMandatory(): Promise<boolean>` — `'true'` (com `trim`/lowercase), erro de leitura ⇒ `false` (padrão de `isBillingV2Enabled` em `src/lib/billing-v2/support.ts`).
- `getSplitWalletsEnvironment(): Promise<'production' | 'sandbox' | null>` — chave `split_wallets_environment`; `setSplitWalletsEnvironmentIfEmpty(env: 'production' | 'sandbox'): Promise<void>` (gravado na primeira carteira cadastrada, a partir de `getAsaasConfig().isSandbox`). Carteiras do Asaas são diferentes em sandbox e produção; misturar ambientes é erro.
- `type SplitFeeConfig = Record<'BOLETO'|'PIX'|'CREDIT_CARD'|'UNDEFINED', { fixed: number; pct: number }>`; `getSplitFeeConfig(): Promise<SplitFeeConfig>` (chave `split_fee_config`, JSON; inválido ⇒ default provisório `BOLETO {3,0}`, `PIX {2,0}`, `CREDIT_CARD {0.49,0.0499}`, `UNDEFINED` = BOLETO).
- `estimateAsaasFee(cfg: SplitFeeConfig, billingType: string, amount: number): number` (`fixed + amount*pct`, 2 casas).

- [ ] **Step 1: Write the failing test** `tests/unit/split-config.test.ts` (mock de `system-settings`): `getSplitWalletsEnvironment` devolve `null` sem chave e o valor gravado; `setSplitWalletsEnvironmentIfEmpty` não sobrescreve; `isSplitEnabled` `false` sem chave e `true` para `' true '`; `isSplitMandatory` idem; `getSplitFeeConfig` com JSON inválido devolve o default; `estimateAsaasFee(default,'CREDIT_CARD',100)` = `5.48`.
- [ ] **Step 2: Run** `npx vitest run tests/unit/split-config.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `config.ts` e a migração.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "split: migração 042 e configuração global"`.

### Task 2: Cálculo puro do split

**Files:** Create `src/lib/split/calc.ts`; Test `tests/unit/split-calc.test.ts`

**Interfaces:**
- Consumes: `toCents`, `fromCents` (`src/lib/billing-v2/schedule.ts`).
- Produces:
```ts
export type DestinationKind = 'issuer' | 'wallet' | 'sale_corretora' | 'sale_partner';
export interface ResolvedDestination { kind: DestinationKind; walletId: string | null }
export interface SplitEntry { walletId: string; fixedValue: number }
export type SplitDecision =
  | { apply: true; split: SplitEntry[]; remainder: number }
  | { apply: false; reason: 'sem_carteira' | 'beneficiario_sem_destino' | 'distribuicao_excede_parcela' | 'nao_cobre_taxa' | 'sem_beneficiarios' };
export function computeSplit(i: {
  distributionPerInstallment: Record<string, number>;      // por party_code, do priceFromTable
  installmentValue: number;
  chargeAmount: number;                                     // valor desta cobrança no Asaas
  destinations: Record<string, ResolvedDestination>;        // por party_code
  estimatedFee: number;
}): SplitDecision
```
Regras: para cada `party_code` com valor > 0: sem entrada em `destinations` ⇒ `beneficiario_sem_destino`; `issuer` ⇒ ignora (fica na conta); demais com `walletId` nulo ⇒ `sem_carteira` (nada de split parcial). Valor = `round2(dist × chargeAmount ÷ installmentValue)` half-up em centavos; mesma carteira somada; `remainder = chargeAmount − soma`; `remainder < 0` ⇒ `distribuicao_excede_parcela`; `remainder < estimatedFee` ⇒ `nao_cobre_taxa`; nenhum repasse > 0 ⇒ `sem_beneficiarios`.

- [ ] **Step 1: Write failing tests** (parcela 1200,00; `dist = {kev:496.68, broker:368.76, estipulante:156.48, adm:178.08}`; destinos `kev→wallet W-KEV`, `broker→sale_corretora W-COR`, `adm→wallet W-ADM`, `estipulante→issuer`): (a) cobrança = parcela, taxa 3.00 ⇒ split `[W-KEV 496.68, W-COR 368.76, W-ADM 178.08]`, `remainder 156.48`; (b) entrada de 1200,02 ⇒ proporcional e `remainder` fecha em centavos; (c) `W-COR == W-ADM` ⇒ uma entrada com a soma; (d) `broker` com `walletId:null` ⇒ `sem_carteira`; (e) taxa 200 ⇒ `nao_cobre_taxa`; (f) soma maior que a parcela ⇒ `distribuicao_excede_parcela`; (g) tudo `issuer` ⇒ `sem_beneficiarios`; (h) `dist` com `parceiro_x: 50` sem destino ⇒ `beneficiario_sem_destino`.
- [ ] **Step 2: Run** `npx vitest run tests/unit/split-calc.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `computeSplit` em centavos inteiros.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "split: cálculo puro dos repasses"`.

### Task 3: Cadastro de carteiras e validação

**Files:** Create `src/lib/split/wallets.ts`; Test `tests/unit/split-wallets.test.ts`

**Interfaces:**
- `type WalletOwner = { kind: 'split_wallet' | 'corretora' | 'partner'; id: string | null }`
- `validateWalletId(walletId: string, owner: WalletOwner): Promise<{ ok: true } | { ok: false; error: string }>` — UUID (`/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i`); não pode existir em `split_wallets.wallet_id`, `corretoras.asaas_wallet_id` nem `partners.asaas_wallet_id` de OUTRO dono (a mensagem diz onde: "já usada por <rótulo>"); mesmo dono mantendo o valor ⇒ ok.
- `createSplitWallet(i: { label: string; walletId: string; createdBy: string }): Promise<{ ok: true; id: string } | { ok: false; error: string }>` (chama `setSplitWalletsEnvironmentIfEmpty`); `updateSplitWallet(id, { label?, active? })` (walletId não muda: criar outra); `listSplitWallets(): Promise<SplitWalletRow[]>`; `deactivateSplitWallet(id)` recusa (`{ok:false,error}`) se alguma rota ainda a usa.
- `verifySubaccountWallet(walletId: string): Promise<{ found: true; name: string; status: string | null } | { found: false } | { error: string }>` — `GET /v3/accounts?walletId=<id>` (permissão `SUB_ACCOUNT:READ`; lista as subcontas da conta autenticada filtradas pelo `walletId`) usando `asaasRequest` de `src/lib/asaas-client.ts`. Só serve para subcontas da Duolife (a KEV; a subconta ADM é filha da Net4Life, não da Duolife, então não é encontrada); carteira de conta externa ⇒ `found:false`, o que NÃO invalida (apenas não verifica).
- `validateAndMarkWallet(walletId, owner): Promise<{ ok: true; status: 'formato_ok' | 'subconta_verificada'; note?: string } | { ok: false; error: string }>` — `validateWalletId` + `verifySubaccountWallet`; se achou, status `subconta_verificada` com o nome da subconta na `note`; se não achou ou a consulta falhou, `formato_ok` com `note` "Não foi possível verificar junto ao Asaas (conta externa): será confirmada na primeira cobrança aceita".
- `markWalletsConfirmed(walletIds: string[]): Promise<void>` — passa `formato_ok` e `subconta_verificada` para `confirmada` nas três tabelas.

- [ ] **Step 1: Write failing tests** (sql em memória; `asaasRequest` mockado): `verifySubaccountWallet` devolve `found:true` quando `data` traz a subconta e `found:false` com `data: []`; `validateAndMarkWallet` de carteira de subconta ⇒ `subconta_verificada` com o nome; de carteira externa ⇒ `formato_ok` com a nota; erro de rede na verificação ⇒ `formato_ok` (nunca bloqueia o cadastro); formato inválido ⇒ erro; repetida entre corretoras ⇒ erro citando a corretora; igual a carteira em `split_wallets` ⇒ erro; `deactivate` com rota ativa ⇒ erro; `markWalletsConfirmed` altera `formato_ok` e `subconta_verificada` e não toca em `confirmada`.
- [ ] **Step 2: Run** `npx vitest run tests/unit/split-wallets.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "split: cadastro e validação de carteiras"`.

### Task 4: Rotas por tabela de preços, prontidão e liga/desliga

**Files:** Create `src/lib/split/routes.ts`; Test `tests/unit/split-routes.test.ts`

**Interfaces:**
- Consumes: `sql` e as tabelas `price_tables`/`price_parties` (migração 039).
- Produces:
```ts
export interface PartyRoute { partyCode: string; kind: DestinationKind; splitWalletId: string | null }
export async function getTableSplitConfig(priceTableId: string): Promise<{ enabled: boolean; routes: PartyRoute[] }>
export async function saveTableSplitRoutes(priceTableId: string, routes: PartyRoute[], updatedBy: string): Promise<{ ok: true } | { ok: false; error: string }>  // tabela arquivada: recusa; valida kind/walletId; se a tabela está ligada, só salva se continuar pronta
export async function checkSplitReadiness(priceTableId: string): Promise<{ ready: boolean; issues: string[]; parties: { code: string; label: string; method: string }[] }>
export async function setTableSplitEnabled(priceTableId: string, enabled: boolean, updatedBy: string): Promise<{ ok: true } | { ok: false; error: string }>  // ligar exige ready; desligar sempre permitido
export async function copySplitConfig(fromTableId: string, toTableId: string, updatedBy: string): Promise<{ ok: true; copied: number } | { ok: false; error: string }>  // só copia rotas (nunca o "ligado"); recusa se ambas não forem do mesmo produto
export async function listProductsWithTables(): Promise<{ productId: string; productName: string; tables: { priceTableId: string; version: number; status: 'draft'|'published'|'archived'; enabled: boolean; ready: boolean }[] }[]>
```
`checkSplitReadiness` (issues em português): tabela inexistente ou arquivada sem rotas; beneficiário (de `price_parties` **desta** tabela, com `label`) sem rota; rota `wallet` com carteira inativa/inexistente. Rotas são editáveis em tabela `draft` ou `published` (pode-se preparar a configuração antes de publicar); em `archived` só se pode desligar. `parties` lista os beneficiários para a tela.

- [ ] **Step 1: Write failing tests**: beneficiário sem rota ⇒ `ready:false` com issue citando o rótulo; `setTableSplitEnabled(true)` com issue ⇒ `{ok:false}`; tabela pronta liga; `saveTableSplitRoutes` removendo rota de tabela ligada ⇒ erro; rota `wallet` sem `splitWalletId` ⇒ erro; **independência**: ligar a tabela A (produto 1) não muda `enabled` da tabela B (produto 2) nem de outra versão do produto 1; `copySplitConfig` copia rotas sem ligar; tabela arquivada recusa edição de rotas mas aceita desligar.
- [ ] **Step 2: Run** `npx vitest run tests/unit/split-routes.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "split: rotas por tabela de preços, prontidão e liga/desliga"`.

### Task 5: Orquestrador e prévia

**Files:** Create `src/lib/split/builder.ts`; Test `tests/unit/split-builder.test.ts`

**Interfaces:**
- Consumes: Tasks 1, 2, 4; `snapshotFromClientData`, `semJurosDoSnapshot` (exportar de `src/lib/pricing.ts` se hoje for privada), `loadPriceTableById`, `priceFromTable`, `sql`.
- Produces:
```ts
export interface BuildSplitInput {
  cotacao: { id: string; product_id: string; corretora_id?: string | null; partner_id?: string | null };
  clientData: Record<string, any>;
  planCode: string | null;
  installments: number;
  chargeAmount: number;
  billingType: string;
  manualValue?: boolean;
}
export type BuildSplitResult = { apply: true; split: SplitEntry[]; remainder: number } | { apply: false; reason: string };
export function buildSplitForCharge(i: BuildSplitInput): Promise<BuildSplitResult>
export function previewSplit(i: { priceTableId: string; planCode: string; discountPct: number; installments: number; semJuros: boolean; billingType: string; chargeAmount?: number }):
  Promise<{ decision: SplitDecision; lines: { partyCode: string; label: string; destination: string; amount: number }[] }>
```
Ordem em `buildSplitForCharge`: chave geral ⇒ `desligado`; ambiente do Asaas em uso diferente de `getSplitWalletsEnvironment()` (quando definido) ⇒ `ambiente_diferente` (nunca usar carteira de um ambiente no outro); `manualValue` ⇒ `valor_manual`; sem snapshot ⇒ `sem_snapshot`; tabela do snapshot (`snapshot.priceTableId`) sem split ligado ⇒ `tabela_sem_split`; tabela/preço (`tabela_indisponivel`); resolve destinos: `wallet` → carteira ativa da rota; `sale_corretora` → `asaas_wallet_id` de `cotacoes.corretora_id` senão `partners.corretora_id` (sem fallback para "primeira corretora ativa"); `sale_partner` → `partners.asaas_wallet_id` de `partner_id`; carteira ausente ⇒ `walletId:null` (vira `sem_carteira`); `computeSplit` com taxa de `estimateAsaasFee`. Nunca lança: erro interno ⇒ `{apply:false, reason:'erro_interno'}` + `logger.warn`. `previewSplit` usa destinos `sale_*` com rótulo "(da venda)" e não consulta cotação.

- [ ] **Step 1: Write failing tests** (mocks de `pg`, `system-settings`, `price-table-runtime`): desligado ⇒ `desligado` sem chamar `sql`; carteiras de produção com Asaas em sandbox ⇒ `ambiente_diferente`; tabela do snapshot não ligada ⇒ `tabela_sem_split` (ainda que outra versão do mesmo produto esteja ligada); `manualValue` ⇒ `valor_manual`; sem snapshot ⇒ `sem_snapshot`; feliz com rotas `kev→wallet`, `broker→sale_corretora`, `adm→wallet`, `estipulante→issuer` ⇒ 3 entradas; corretora sem carteira ⇒ `sem_carteira`; `priceFromTable` lançando ⇒ `tabela_indisponivel`; `previewSplit` devolve linhas por beneficiário somando o preço.
- [ ] **Step 2: Run** `npx vitest run tests/unit/split-builder.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "split: orquestrador e prévia"`.

### Task 6: Registro, reemissão sem split e confirmação de carteira

**Files:** Create `src/lib/split/log.ts`, `src/lib/split/create-with-split.ts`; Test `tests/unit/split-create-with-split.test.ts`

**Interfaces:**
- `recordSplitLog(e: { cotacaoId: string; asaasPaymentId?: string|null; billingRole: 'single'|'entry'|'balance'|'installment'; status: 'aplicado'|'sem_split'|'pendente_revisao'; reason?: string; split?: SplitEntry[]; error?: string }): Promise<void>` (nunca lança).
- `createPaymentWithSplit(payload: Record<string, unknown>, decision: BuildSplitResult, ctx: { cotacaoId: string; billingRole: 'single'|'entry'|'balance'|'installment' }): Promise<AsaasCreateResult>` — `apply:false`: cria o payload como está; registra `sem_split` com o `reason` exceto `desligado`, `tabela_sem_split` e `sem_snapshot` (ruído de cotações antigas). `apply:true`: envia `{...payload, split}`; `created` ⇒ `aplicado` e `markWalletsConfirmed` das carteiras do split; `rejected` cujo erro cite split/wallet ⇒ reenvia SEM split uma vez e registra `pendente_revisao` com o erro; outro `rejected` ⇒ não reenvia; `unknown` ⇒ uma única chamada (a conciliação existente cuida) e, se havia split no payload, registra `pendente_revisao` com `reason: 'resultado_incerto'` (a cobrança adotada na conciliação pode ou não ter o split).

- [ ] **Step 1: Write failing tests**: `desligado` não grava log; `created` com split ⇒ payload tem `split`, log `aplicado`, carteiras confirmadas; `rejected` por wallet ⇒ segunda chamada sem `split`, resultado `created`, log `pendente_revisao`; `rejected` por cliente inválido ⇒ sem reenvio; `unknown` com split ⇒ uma chamada e log `pendente_revisao` `resultado_incerto`.
- [ ] **Step 2: Run** `npx vitest run tests/unit/split-create-with-split.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** (`fetchImpl` injetável como em `createAsaasPayment`).
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "split: criação com split, reemissão e confirmação de carteira"`.

### Task 7: Ligar no fluxo legado, à vista e no fluxo RC/WhatsApp

**Files:** Modify `src/lib/asaas-service.ts` (bloco "6. Cria a cobrança ou parcelamento", hoje `fetch(`${baseUrl}/payments`...)`) e `src/lib/rc-service.ts` (criação da cobrança do fluxo RC/WhatsApp, hoje `createPayment(chargePayload)` ~linha 718); Test `tests/unit/split-asaas-service.test.ts`

**Interfaces:** antes do POST, `buildSplitForCharge({ cotacao, clientData, planCode: tipoDePlano, installments: qtdParcelas, chargeAmount: qtdParcelas>1 ? valorParcela : valorTotal, billingType, manualValue: Boolean(options?.customValues?.valorTotal) })`; trocar o `fetch` por `createPaymentWithSplit` mantendo mensagens de erro e o parse de `paymentJson`. Parcelamento legado usa `fixedValue` por parcela. No `rc-service.ts`: mesmo `buildSplitForCharge` (com `installments`/`chargeAmount` da cobrança do RC); `createPayment` é trocado por `createPaymentWithSplit` e o resultado é adaptado ao que o código já espera (`created` ⇒ `body`; `rejected`/`unknown` ⇒ `throw new AsaasApiError(error, status, JSON.stringify(body ?? {}))`, como hoje). Cotação do WhatsApp sem snapshot ⇒ `sem_snapshot`, sem split.

- [ ] **Step 1: Write failing test** (padrão de `tests/unit/asaas-recriar-precifica-antes.test.ts`): (a) chave geral desligada ⇒ payload sem `split` e igual ao de referência; (b) ligado, produto pronto ⇒ `split` com as entradas esperadas; (c) `forceRecreate: true` também leva `split` recalculado; (d) no `rc-service`, com a chave geral desligada o `chargePayload` enviado é idêntico ao atual e, ligada com snapshot, leva `split`.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** só a troca descrita.
- [ ] **Step 4: Run** `npx vitest run tests/unit/split-asaas-service.test.ts tests/unit/asaas-recriar-precifica-antes.test.ts` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "split: anexar split nas cobranças legadas e à vista"`.

### Task 8: Ligar no v2 entrada + saldo

**Files:** Modify `src/lib/billing-v2/entry-balance.ts` (payload da entrada ~linha 250; do saldo ~593), `src/lib/asaas-service.ts` (passar contexto); Test `tests/unit/split-billing-v2.test.ts`

**Interfaces:** `CreateEntryParams` ganha `splitContext?: { planCode: string | null; installments: number; installmentValue: number }`. Entrada: `chargeAmount = entry.amount`, `billingRole 'entry'`. Saldo: carregar cotação e `client_data` pela ordem; `chargeAmount = Number(first.amount)`, `billingRole 'balance'`. Ambos via `createPaymentWithSplit`.

- [ ] **Step 1: Write failing tests** (harness de `tests/unit/billing-v2-entry-balance.test.ts`): desligado ⇒ payloads de entrada e saldo idênticos aos atuais; ligado, entrada de 1200,02 ⇒ `split` proporcional e saldo de 1200,00 ⇒ `split` da parcela; log `aplicado` com `billing_role`.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run tests/unit/split-billing-v2.test.ts tests/unit/billing-v2-entry-balance.test.ts` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "split: anexar split na entrada e no saldo do v2"`.

### Task 9: Webhook registra eventos de split

**Files:** Create `src/lib/split/webhook.ts`; Modify `app/api/webhook/asaas/route.ts`; Test `tests/unit/split-webhook.test.ts`

**Interfaces:** `handleSplitEvent(event: string, payment: Record<string, any>, additionalInfo?: Record<string, any>): Promise<boolean>` — qualquer evento que comece com `PAYMENT_SPLIT_` grava em `asaas_split_log` (`aplicado` para `PAYMENT_SPLIT_DONE`; `pendente_revisao` para todos os demais, como divergência, bloqueio, cancelado ou recusado; `splitId` e evento em `reason`) e devolvem `true`; demais devolvem `false`. Nunca altera status de fatura, cotação ou venda. `route.ts` chama no início e responde 200 se `true`.

- [ ] **Step 1: Write failing tests**: DONE grava com `splitId`; DIVERGENCE_BLOCK e um evento `PAYMENT_SPLIT_CANCELLED` qualquer ⇒ `pendente_revisao`; `PAYMENT_RECEIVED` ⇒ `false`, sem gravar.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** e inserir a chamada sem tocar nos demais ramos.
- [ ] **Step 4: Run** `npx vitest run tests/unit/split-webhook.test.ts tests/unit/asaas-webhook-auth.test.ts` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "split: registrar eventos de split no webhook"`.

### Task 10: APIs de administração

**Files:** Create `app/api/admin/split/` rotas: `wallets/route.ts` (GET lista, POST cria), `wallets/[id]/route.ts` (PATCH rótulo/ativo), `produtos/route.ts` (GET `listProductsWithTables`: produtos, suas tabelas/versões, ligado e pronto), `tabelas/[id]/route.ts` (GET config e prontidão, PUT rotas, POST `{enabled}` liga/desliga, POST `{copyFrom}` copia rotas de outra versão do mesmo produto), `config/route.ts` (GET/PUT `split_enabled`, `split_obrigatorio`, `split_fee_config`), `simular/route.ts` (POST `{ priceTableId, planCode, discountPct, installments, semJuros, billingType }` ⇒ `previewSplit`), `revisao/route.ts` (GET linhas `pendente_revisao`), `sem-carteira/route.ts` (GET corretoras/parceiros ativos sem carteira que alguma tabela ligada exige). Modify `app/api/admin/corretoras/[id]/route.ts` e `app/api/admin/parceiros/[id]/route.ts` para aceitar `asaas_wallet_id` (valida com `validateAndMarkWallet` e grava o status devolvido; vazio limpa).
- Test: `tests/unit/split-admin-api.test.ts`

**Interfaces:** todas sob `verifyAdminAuth`/`unauthorized` como as demais; erros de validação ⇒ 400 com `{ error }` em português; `config` só aceita `'true'|'false'` nos flags e JSON válido na taxa.

- [ ] **Step 1: Write failing tests**: sem admin ⇒ 401 em todas; carteira inválida/repetida ⇒ 400; carteira de subconta devolve selo `subconta_verificada`; ligar tabela com pendência ⇒ 400 com a lista; ligar a tabela A não altera a B; PATCH corretora com `asaas_wallet_id` repetido ⇒ 400; válido grava `formato_ok`; `simular` devolve linhas somando o preço.
- [ ] **Step 2: Run** `npx vitest run tests/unit/split-admin-api.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "split: APIs de administração"`.

### Task 11: Tela /admin/split

**Files:** Create `app/admin/split/page.tsx` (+ `_client.tsx`); Modify `app/admin/_components/AdminShell.tsx` (item de menu "Split"), telas de corretora (`app/admin/corretoras/[id]/page.tsx`) e parceiro (`app/admin/parceiros/[id]/page.tsx`) com campo "Carteira Asaas (walletId)" e selo por status ("Formato válido", "Subconta verificada no Asaas: <nome>", "Confirmada")
- Test: `tests/unit/split-page.test.ts` (lógica de montagem de rótulos/avisos extraída para `src/lib/split/ui-helpers.ts`)

**Interfaces:** seções: (1) Chave geral e "Exigir carteira para vender", taxa estimada; (2) Carteiras (lista, adicionar, ativar/desativar); (3) Produtos e tabelas — cada produto lista suas versões de tabela (rascunho/publicada/arquivada) com selo de ligado/desligado; ao abrir uma versão: para cada beneficiário **dela**, seletor de destino (conta Duolife / carteira cadastrada / corretora da venda / parceiro da venda), botão "Copiar da versão anterior", checklist de prontidão com os `issues`, botão Ligar/Desligar (desabilitado enquanto houver pendência); (4) Simulador (produto e versão da tabela, plano, desconto, parcelas, forma de pagamento ⇒ tabela "beneficiário → destino → R$"); (5) Revisão (`pendente_revisao`) e "Sem carteira". Seguir o estilo de `app/admin/revisao-sync-asaas`.

- [ ] **Step 1: Write failing test** de `ui-helpers.ts`: rótulo de destino por `kind`; mensagem de prontidão; selo conforme status.
- [ ] **Step 2: Run** `npx vitest run tests/unit/split-page.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** helpers e telas consumindo as APIs da Task 10.
- [ ] **Step 4: Run** o teste e `npx tsc --noEmit` — Expected: PASS, sem erros de tipo.
- [ ] **Step 5: Commit** `git commit -m "split: tela de gestão no admin"`.

### Task 12: Bloqueio de venda sem carteira

**Files:** Create `src/lib/split/gate.ts`; Modify `app/api/cotacoes/route.ts` (criação de cotação), início de `executeGenerateAsaasPayment` em `src/lib/asaas-service.ts`, demais criadores de cotação (`grep -rn "INSERT INTO cotacoes" app src`); Test `tests/unit/split-gate.test.ts`

**Interfaces:** `assertVendaApta(i: { productId: string; corretoraId: string | null; partnerId: string | null }): Promise<{ ok: true } | { ok: false; error: string }>` — `ok` sem consultar o banco se `split_obrigatorio` desligado; `ok` se a tabela vigente do produto (`loadPublishedPriceTable(productId)`) não tem split ligado ou nenhuma rota `sale_corretora`/`sale_partner`; senão exige carteira da corretora (mensagem: "Esta corretora ainda não tem a carteira Asaas cadastrada e não pode comercializar. Cadastre o walletId no cadastro da corretora.") e/ou do parceiro (mensagem análoga). Corretora resolvida como na Task 5; sem corretora ⇒ `ok`.

- [ ] **Step 1: Write failing tests**: obrigatório desligado ⇒ `ok` e `sql` não chamado; ligado + tabela do produto sem split ⇒ `ok`; ligado + tabela com `sale_corretora` + corretora sem carteira ⇒ erro (e outro produto sem split segue `ok` com a mesma corretora); com carteira ⇒ `ok`; criação de cotação devolve 409 com a mensagem; `executeGenerateAsaasPayment` devolve `{ ok:false, error }` sem chamar o Asaas.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** e chamar nos dois pontos.
- [ ] **Step 4: Run** `npx vitest run tests/unit/split-gate.test.ts` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "split: bloquear venda sem carteira quando obrigatório"`.

### Task 13: Split nas cobranças de reativação (cancelamento indevido)

**Files:** Modify `src/lib/cancelamentos-indevidos-service.ts` (criação da cobrança das faturas restantes, hoje `fetch(`${baseUrl}/payments`...)` ~linha 552); Test `tests/unit/split-reativacao.test.ts`

**Interfaces:**
- Consumes: `buildSplitForCharge`, `createPaymentWithSplit`.
- Mudança: antes do POST, `buildSplitForCharge({ cotacao: { id: cleanId, product_id, corretora_id, partner_id } (da cotação já carregada), clientData, planCode: tipo do plano do `clientData` (mesma chave usada em `precificarCobranca`), installments: totalParcelasContratadas, chargeAmount: qtdParcelasRestantes > 1 ? valorParcela : saldoFaltante, billingType: 'UNDEFINED' })`. `installments` é o total ORIGINAL de parcelas do contrato (a distribuição da tabela depende dele); como `valorParcela` restante pode diferir da parcela original, o repasse é proporcional ao valor da cobrança (regra de `computeSplit`). Trocar o `fetch` por `createPaymentWithSplit` (`billingRole: 'installment'`) e adaptar o resultado: `created` ⇒ segue como hoje com `body`; `rejected`/`unknown` ⇒ mesmo ramo de falha atual (`logger.error`, sem `checkoutId`). Sem snapshot ⇒ `sem_snapshot` e a cobrança sai como hoje.

- [ ] **Step 1: Write failing tests**: (a) chave geral desligada ⇒ `paymentPayload` idêntico ao atual; (b) ligado, cotação com snapshot de 4 parcelas e 3 restantes de valor diferente da parcela original ⇒ `split` com repasses = `round2(dist × valorParcela ÷ parcelaOriginal)`; (c) saldo em parcela única ⇒ `split` proporcional ao `saldoFaltante`; (d) cotação sem snapshot ⇒ sem `split`; (e) Asaas recusa o split ⇒ reemite sem `split` e a reativação segue normalmente.
- [ ] **Step 2: Run** `npx vitest run tests/unit/split-reativacao.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** a troca descrita sem alterar a transação de reativação do banco.
- [ ] **Step 4: Run** `npx vitest run tests/unit/split-reativacao.test.ts tests/unit/cancelamentos-indevidos*.test.ts` — Expected: PASS (testes existentes inalterados; se não houver arquivo com esse padrão, rodar o conjunto que importa o serviço: `grep -rln "cancelamentos-indevidos-service" tests`).
- [ ] **Step 5: Commit** `git commit -m "split: anexar split nas cobranças de reativação por cancelamento indevido"`.

### Task 14: Convivência com fluxos existentes (transferência, edição de valor, comissões, troca de carteira)

**Files:** Create `src/lib/split/guards.ts`; Modify `app/api/admin/cotacoes/[id]/transferir-parceiro/route.ts`, `app/api/admin/clientes/[id]/transferir-parceiro/route.ts`, `app/api/admin/cotacoes/[id]/cobranca/route.ts`, `src/lib/asaas-charges.ts` (`updateAsaasPayment`/`UpdateAsaasPaymentParams`), `src/lib/insurance-ops.ts` (criação da comissão ~linha 523 e os dois `UPDATE commissions SET status = 'estornada'` ~linhas 600 e 834), `src/lib/billing-v2/support.ts` (`OccurrenceType`), `app/api/admin/corretoras/[id]/route.ts` e `app/api/admin/parceiros/[id]/route.ts` (troca de carteira), tela de comissões em `app/admin/comissoes`; migração `db/migrations/043-commissions-split-status.sql`; Test `tests/unit/split-guards.test.ts`

**Interfaces:**
- `hasOpenAppliedSplit(cotacaoId: string): Promise<boolean>` — existe linha `aplicado` em `asaas_split_log` da cotação e alguma parcela da cotação (`payment_installments`) fora de `PAID_STATUSES` (`src/lib/billing-v2/rules.ts`).
- `countOpenChargesWithWallet(walletId: string): Promise<number>` — cobranças em aberto cujo `split` gravado no log contém essa carteira.
- Migração 043: `commissions.split_status TEXT NOT NULL DEFAULT 'nenhum' CHECK (split_status IN ('nenhum','via_split'))`.
- `UpdateAsaasPaymentParams` ganha `split?: SplitEntry[]` (enviado no mesmo `POST /payments/{id}`).

Regras:
1. **Transferência de parceiro/corretora:** as duas rotas `transferir-parceiro` respondem 409 `"Esta venda tem cobranças com split em aberto para a corretora atual. Cancele e gere a cobrança novamente antes de transferir."` quando `hasOpenAppliedSplit` (no caso de cliente, para qualquer cotação dele que seja transferida).
2. **Edição de valor** (`cobranca/route.ts`): se há split aplicado para o `external_payment_id`, recalcula com `buildSplitForCharge` (novo `chargeAmount`) e envia `split` junto do `value`; se `apply:false`, responde o caminho já existente `requiresRecreate: true` sem alterar o Asaas.
3. **Comissões:** ao inserir a comissão em `insurance-ops.ts`, `split_status = 'via_split'` quando a cotação tem log `aplicado` cujo split inclui carteira de destino `sale_corretora` ou `sale_partner` daquela venda; a tela de comissões mostra o selo "Pago via split" e exclui essas linhas do total "a pagar". Nos dois pontos de `insurance-ops.ts` que estornam comissão por inadimplência/cancelamento (~linhas 600 e 834), o `UPDATE ... SET status = 'estornada'` passa a ignorar linhas com `split_status = 'via_split'` (o repasse já ocorreu por parcela paga; não há devolução). Estorno/reembolso da própria cobrança no Asaas já reverte o split automaticamente, sem ação nossa.
4. **Troca de carteira** (corretora/parceiro): a resposta do PATCH inclui `warning` quando `countOpenChargesWithWallet(carteiraAnterior) > 0` ("N cobranças em aberto continuarão repassando para a carteira anterior"); a tela exibe o aviso.

- [ ] **Step 1: Write failing tests**: `hasOpenAppliedSplit` ⇒ `true` com log `aplicado` e parcela aberta, `false` se todas pagas ou sem split; transferência de cotação com split em aberto ⇒ 409 e nada alterado; edição de valor com split ⇒ `updateAsaasPayment` recebe `value` e `split` recalculado, e com `apply:false` ⇒ `requiresRecreate` sem chamar o Asaas; comissão de venda com split ⇒ `split_status='via_split'`; cancelamento por inadimplência com comissão `via_split` ⇒ continua `via_split`, não vira `estornada`, e comissão sem split segue sendo estornada como hoje; PATCH de carteira com cobranças em aberto ⇒ `warning`.
- [ ] **Step 2: Run** `npx vitest run tests/unit/split-guards.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** conforme as regras; sem alterar o comportamento quando não há log de split.
- [ ] **Step 4: Run** `npx vitest run tests/unit/split-guards.test.ts tests/unit/asaas-refund-commission.test.ts` — Expected: PASS (testes de comissão existentes inalterados).
- [ ] **Step 5: Commit** `git commit -m "split: convivência com transferência, edição de valor, comissões e troca de carteira"`.

### Task 15: Roteiro de sandbox e verificação final

**Files:** Create `docs/superpowers/runbooks/2026-12-23-split-asaas-sandbox.md`

- [ ] **Step 1:** Escrever o roteiro: habilitar split na conta sandbox; criar subconta KEV, conta de corretora e conta Net4Life com subconta ADM no sandbox; cadastrar carteiras em `/admin/split`; configurar rotas do RC Advogados (tabela publicada) e conferir que outro produto/versão continua desligado; usar o simulador; emitir boleto à vista, 4x (entrada + saldo) e cartão; conferir `GET /v3/payments/{id}` com `split`; pagar e ver `PAYMENT_SPLIT_DONE`; carteira repetida (Net4Life ADM = corretora); carteira inválida (reemite sem split e cai na revisão); transferir uma venda com split em aberto (deve bloquear); editar o valor de uma cobrança com split; ver a comissão marcada "Pago via split"; trocar a carteira de uma corretora com cobrança em aberto (aviso); reativar um contrato por cancelamento indevido e ver o split nas parcelas restantes; desligar a tabela e a chave geral e emitir (payload sem split); confirmar no sandbox se o Asaas rejeita walletId inexistente na criação.
- [ ] **Step 2: Run** `npx vitest run && npx tsc --noEmit` — Expected: tudo verde.
- [ ] **Step 3: Commit** `git commit -m "split: roteiro de sandbox"`.

## Fora do escopo desta versão

- Cobranças emitidas **antes** de ligar o split não recebem split (repasse manual, como hoje). Aplicar split em cobranças pendentes via `PUT` fica para uma tarefa futura.
- Juros e multa de atraso pagos pelo cliente ficam na conta da Duolife (os repasses são valores fixos). Antecipar recebíveis de cobranças com split reduz o líquido e pode causar bloqueio por divergência: não antecipar sem avaliar.

- Produtos sem tabela de preços publicada e cotações sem snapshot nunca recebem split (inclusive nas cobranças de reativação).

## Fora deste plano (dependem do Asaas/Carlos)

Habilitar split na conta principal, criar a subconta da KEV (sob a Duolife) e a subconta ADM (sob a conta principal da Net4Life, que recebe a corretagem), lista de carteiras autorizadas para contas fora do arranjo, taxas reais do contrato (substituem os defaults de `split_fee_config`) e a execução do roteiro de sandbox.
