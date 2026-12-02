# Cotação nova: perfil do cliente e renovação no passo Perfil — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Selecionar um cliente existente preenche UF do registro e todo o perfil (passos 2 e 3); renovação mostra "Seguro Anterior" no passo 3 e a data de início vira Vigência Anterior + 1 dia.

**Architecture:** Lógica nova em funções puras testáveis (`src/lib/format.ts` para datas, `src/lib/cliente-busca-profile.ts` para perfil/UF). A API `/api/clientes/busca` passa a devolver `oabUf` e um bloco `profile`; `DynamicCotacaoForm` aplica esse bloco na seleção e reorganiza os passos 3 e 4.

**Tech Stack:** Next.js (App Router), React client component, TypeScript, Vitest (`npm test`, ambiente `node`, sem testing-library).

**Spec:** `docs/superpowers/specs/2026-12-02-cotacao-prefill-perfil-renovacao-design.md`

## Global Constraints

- Trabalhar na branch `feat/cotacao-prefill-perfil-renovacao`, criada a partir de `main`.
- **Commits só com os arquivos desta mudança, via `git add <arquivo>` explícito.** Nunca `git add -A`/`git add .`/`commit -a`. Ficam de fora: `src/lib/triggers/dispatcher.ts`, `docs/superpowers/specs/2026-12-01-centralizacao-controle-gatilhos-design.md`, `app/api/cotacoes/route.ts`, `tests/unit/cotacoes-partner-user-fallback.test.ts`, `.claude/launch.json` e qualquer coisa da branch billing v2 (Entrada + Yx).
- Selecionar cliente **não** liga o modo renovação nem traz seguradora/limite/prêmio/vigência/retroatividade.
- Perfil só vem de cotação do **mesmo ramo**; sem ramo alvo → perfil vazio.
- Escopo de acesso da busca (admin / corretora / parceiro / vendedor subordinado) não muda.
- Datas em ISO `YYYY-MM-DD`, aritmética sem deslocamento de fuso (não usar `new Date('YYYY-MM-DD')` + `toISOString()`).
- Mensagens e textos da UI em português, no tom dos existentes.

## Review Focus

1. Faturamento salvo como número (`150000`) ou string BRL (`"R$ 150.000,00"`) → o formulário mostra `R$ 150.000,00` nos dois casos, nunca `R$ 1.500,00`. (Task 2)
2. Trocar de cliente ("Trocar / Limpar" e selecionar outro) → nada do perfil do cliente anterior sobra no passo 3. (Task 2 + Task 3)
3. Vigência anterior em virada de mês/ano/bissexto (`2026-12-31`, `2028-02-28`, `2027-02-28`) → `+1 dia` correto, sem cair um dia por fuso. (Task 1)
4. UF gravada em minúsculas, com espaços ou inválida (`'sc'`, `' SC '`, `'Santa Catarina'`) → `'SC'`, `'SC'`, `''` (vazio = mantém o que está no formulário). (Task 2)
5. Rascunho reaberto em modo renovação → payload envia início = vigência anterior + 1, mesmo que o estado salvo tenha outra data. (Task 1 resolve; Task 3 usa no payload)

---

### Task 0: Branch

- [ ] **Step 1:** `git switch -c feat/cotacao-prefill-perfil-renovacao` (a partir de `main`; as alterações locais não commitadas vêm junto no working tree e **não** devem ser commitadas).
- [ ] **Step 2:** `git status` — Expected: branch nova; os 5 arquivos alheios listados em Global Constraints aparecem como modificados/não rastreados e ficam assim até o fim.

### Task 1: Data de início efetiva da vigência

**Files:**
- Modify: `src/lib/format.ts` (ao lado de `calculatePolicyExpiryDate`, ~linha 319)
- Test: `tests/unit/cotacao-inicio-vigencia-renovacao.test.ts`

**Interfaces:**
- Produces:
  - `addDaysIso(iso: string | null | undefined, days: number): string | null` — `null` se a entrada não for `YYYY-MM-DD` válido.
  - `resolveDataInicioVigencia(input: { isRenovacao?: string | null; vigencia?: string | null; dataInicioVigencia?: string | null }, todayIso: string): string` — `isRenovacao === 'Sim'` e `vigencia` válida → `addDaysIso(vigencia, 1)`; senão `dataInicioVigencia || todayIso`.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it, expect } from 'vitest';
import { addDaysIso, resolveDataInicioVigencia } from '@/lib/format';

describe('addDaysIso', () => {
  it('soma 1 dia simples', () => expect(addDaysIso('2027-11-30', 1)).toBe('2027-12-01'));
  it('vira o ano', () => expect(addDaysIso('2026-12-31', 1)).toBe('2027-01-01'));
  it('bissexto', () => expect(addDaysIso('2028-02-28', 1)).toBe('2028-02-29'));
  it('não bissexto', () => expect(addDaysIso('2027-02-28', 1)).toBe('2027-03-01'));
  it('aceita timestamp ISO usando só a data', () => expect(addDaysIso('2027-11-30T03:00:00.000Z', 1)).toBe('2027-12-01'));
  it('inválido → null', () => {
    expect(addDaysIso('', 1)).toBeNull();
    expect(addDaysIso('30/11/2027', 1)).toBeNull();
    expect(addDaysIso(null, 1)).toBeNull();
  });
});

describe('resolveDataInicioVigencia', () => {
  const today = '2026-12-02';
  it('renovação usa vigência anterior + 1', () =>
    expect(resolveDataInicioVigencia({ isRenovacao: 'Sim', vigencia: '2027-11-30', dataInicioVigencia: '2026-12-02' }, today)).toBe('2027-12-01'));
  it('renovação sem vigência cai na data escolhida', () =>
    expect(resolveDataInicioVigencia({ isRenovacao: 'Sim', vigencia: '', dataInicioVigencia: '2026-12-10' }, today)).toBe('2026-12-10'));
  it('novo seguro usa a data escolhida', () =>
    expect(resolveDataInicioVigencia({ isRenovacao: 'Não', vigencia: '2027-11-30', dataInicioVigencia: '2026-12-10' }, today)).toBe('2026-12-10'));
  it('novo seguro sem data usa hoje', () =>
    expect(resolveDataInicioVigencia({ isRenovacao: 'Não', dataInicioVigencia: '' }, today)).toBe(today));
});
```

- [ ] **Step 2:** `npx vitest run tests/unit/cotacao-inicio-vigencia-renovacao.test.ts` — Expected: FAIL (exports inexistentes).
- [ ] **Step 3:** Implementar as duas funções em `src/lib/format.ts`. Aritmética com `Date.UTC(y, m - 1, d + days)` e leitura por `getUTC*`, para não depender de fuso.
- [ ] **Step 4:** Rodar o mesmo comando + `npx vitest run tests/unit/policy-vigencia.test.ts` — Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add src/lib/format.ts tests/unit/cotacao-inicio-vigencia-renovacao.test.ts
git commit -m "feat(cotacoes): data de inicio da vigencia derivada da vigencia anterior na renovacao"
```

### Task 2: Perfil do cliente e UF do registro na busca

**Files:**
- Create: `src/lib/cliente-busca-profile.ts`
- Modify: `app/api/clientes/busca/route.ts` (bloco "Dados profissionais consolidados", ~linhas 470–480, e o objeto retornado, ~linhas 560–580)
- Modify: `src/components/portal/ClienteSearchSelector.tsx` (interface `ClienteBuscaResult`)
- Test: `tests/unit/cliente-busca-profile.test.ts`

**Interfaces:**
- Produces (em `src/lib/cliente-busca-profile.ts`):

```ts
export interface ClienteProfile {
  atuacao: string[];
  faturamentoAntes: string;      // BRL formatado ("R$ 150.000,00") ou ''
  faturamentoDepois: string;
  ppeCargos: '' | 'Sim' | 'Não';
  ppeRepresenta: '' | 'Sim' | 'Não';
  ppeCargoSelect: string[];
  associadoEscritorio: '' | 'Sim' | 'Não';
  nomeEscritorio: string;
  titularidadeTipo: string;
  titularidadeOutro: string;
  website: string;
  rqe: string;
}
export const EMPTY_CLIENTE_PROFILE: ClienteProfile;
export function buildClienteProfile(clientData: Record<string, unknown> | null | undefined): ClienteProfile;
export function normalizeUf(value: unknown): string;                       // 'sc' → 'SC'; inválido → ''
export function resolveRegistroUf(
  metadata: Record<string, unknown>,
  ramoClientData: Record<string, unknown> | null,
  ufKey: string,
): string; // normalizeUf(metadata[ufKey]) || normalizeUf(ramoClientData?.[ufKey]) || normalizeUf(ramoClientData?.registroProfissionalUf) || ''

/** Campos do formulário que a seleção de cliente preenche a partir do perfil. Só inclui chaves com valor. */
export function buildProfilePrefill(profile: ClienteProfile | null | undefined): Record<string, string | string[]>;
/** Valores iniciais desses mesmos campos (para limpar ao trocar de cliente). */
export const PROFILE_PREFILL_DEFAULTS: Record<string, string | string[]>;
```

- `ClienteBuscaResult` ganha `oabUf?: string` e `profile?: ClienteProfile`.

Regras de `buildClienteProfile` (lê o `client_data` salvo pelo formulário):
- `atuacao`: `parseAtuacaoList(cd.atuacao)`; se vazio, `cd.especialidades` quando for array.
- Faturamentos: número ou string → `parseCurrencyToNumber(v, NaN)` → `toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })` (mesmo padrão do `formatCurrency` local da rota de busca); vazio/inválido → `''`.
- PPE: `'Sim'`/`true` → `'Sim'`, `'Não'`/`false` → `'Não'`, ausente → `''`. `ppeCargoSelect`: array, ou string separada por vírgula; `'0'` → `[]`.
- `associadoEscritorio`: `cd.associadoEscritorio ?? cd.associadoClinica`; `nomeEscritorio`: `cd.nomeEscritorio || cd.nomeClinica`.
- `titularidadeTipo`: `cd.titularidadeTipo || cd.titularidade`; `titularidadeOutro`: `cd.titularidadeOutro`.
- `null`/`undefined` → `EMPTY_CLIENTE_PROFILE`.

Regras de `buildProfilePrefill` → chaves do formulário: `especialidades` e `atuacao` (ambas = `profile.atuacao`), `faturamentoAntes`, `faturamentoDepois`, `ppeCargos`, `ppeRepresenta`, `ppeCargoSelect`, `associadoEscritorio`, `nomeEscritorio`, `titularidadeTipo`, `titularidade` (= `titularidadeTipo`), `titularidadeOutro`, `website`, `rqe`. Omite string vazia e array vazio.
`PROFILE_PREFILL_DEFAULTS` tem exatamente essas chaves, com os valores de `initialFormState` (`[]`, `''`, `'Não'`, `'Graduação'`).

- [ ] **Step 1: Write the failing test** — `tests/unit/cliente-busca-profile.test.ts`:
  - `buildClienteProfile(null)` igual a `EMPTY_CLIENTE_PROFILE`.
  - `faturamentoAntes: 150000` → `'R$ 150.000,00'`; `faturamentoDepois: 'R$ 150.000,00'` → `'R$ 150.000,00'` (Review Focus 1; comparar normalizando o espaço não separável do `Intl`).
  - `atuacao: 'Civil:Trabalhista'` → `['Civil','Trabalhista']`; sem `atuacao` e `especialidades: ['Civil']` → `['Civil']`.
  - `ppeCargoSelect: 'a,b'` → `['a','b']`; `'0'` → `[]`; `ppeCargos: true` → `'Sim'`; ausente → `''`.
  - `associadoClinica: 'Sim', nomeClinica: 'X'` → `associadoEscritorio 'Sim'`, `nomeEscritorio 'X'`.
  - `normalizeUf`: `'sc'`→`'SC'`, `' SC '`→`'SC'`, `'Santa Catarina'`→`''`, `null`→`''` (Review Focus 4).
  - `resolveRegistroUf({ oabUf: 'rs' }, { oabUf: 'SC' }, 'oabUf')` → `'RS'`; `({}, { registroProfissionalUf: 'SC' }, 'oabUf')` → `'SC'`; `({}, null, 'oabUf')` → `''`.
  - `buildProfilePrefill` com perfil vazio → `{}`; com `atuacao: ['Civil']` → `especialidades` e `atuacao` iguais a `['Civil']`; com `titularidadeTipo: 'Mestrado'` → `titularidade: 'Mestrado'`.
  - Toda chave que `buildProfilePrefill` de um perfil completo devolve existe em `PROFILE_PREFILL_DEFAULTS` (Review Focus 2).
- [ ] **Step 2:** `npx vitest run tests/unit/cliente-busca-profile.test.ts` — Expected: FAIL (módulo inexistente).
- [ ] **Step 3:** Implementar `src/lib/cliente-busca-profile.ts` com as regras acima (reusar `parseAtuacaoList` de `@/lib/atuacao` e `parseCurrencyToNumber` de `@/lib/format`; não importar de `src/components`).
- [ ] **Step 4:** Rodar o teste — Expected: PASS.
- [ ] **Step 5:** Na rota de busca:
  - `const ramoClientData = targetRamoId ? latestClientData : null;`
  - `oabUf = resolveRegistroUf(metadata, targetRamoId === 'rc-advogados' ? latestClientData : null, 'oabUf')`; trocar `crmUf`/`croUf`/`creaUf`/`crcUf` pelo mesmo `resolveRegistroUf` com o ramo correspondente (mantém o gate por ramo de hoje e ganha o fallback `registroProfissionalUf`).
  - `profile: buildClienteProfile(ramoClientData)` no objeto retornado, ao lado de `renewalData` (que não muda).
  - Em `ClienteSearchSelector.tsx`, adicionar `oabUf` e `profile` em `ClienteBuscaResult` (import de tipo de `@/lib/cliente-busca-profile`) e exibir `OAB: {oab}{oabUf ? '/' + oabUf : ''}` no card e no dropdown, como já é feito para CRM.
- [ ] **Step 6:** `npx tsc --noEmit` e `npm test` — Expected: 0 erros de tipo; suíte toda verde.
- [ ] **Step 7: Commit**

```bash
git add src/lib/cliente-busca-profile.ts tests/unit/cliente-busca-profile.test.ts app/api/clientes/busca/route.ts src/components/portal/ClienteSearchSelector.tsx
git commit -m "feat(clientes): busca devolve UF do registro e perfil profissional do mesmo ramo"
```

### Task 3: Formulário — prefill na seleção e renovação no passo 3

**Files:**
- Modify: `src/components/portal/DynamicCotacaoForm.tsx`
  - `handleSelectCliente` (~956), `handleApplyRenewal` (~994), `handleClearClienteSelection` (~1020)
  - validação dos passos 3 e 4 (~1259–1310)
  - payload `dataInicioVigencia`/`fimVigencia` (~1409–1410)
  - JSX do passo 3, bloco "Vigência e Renovação" (~2536–2576), e do passo 4, seção "Seguro Anterior" (~2897–2948)

**Interfaces:**
- Consumes: `resolveDataInicioVigencia`, `addDaysIso`, `calculatePolicyExpiryDate` (Task 1); `buildProfilePrefill`, `PROFILE_PREFILL_DEFAULTS`, `ClienteBuscaResult.oabUf/profile` (Task 2).

- [ ] **Step 1: Seleção de cliente**
  - `regUfVal` = `cliente[regUfKey]` (agora inclui `oabUf`); quando houver, setar **também** `registroProfissionalUf: regUfVal` (o `<select>` de UF lê esse campo primeiro e ele nasce `'SP'`).
  - Depois do mapeamento atual, espalhar `...buildProfilePrefill(cliente.profile)` (faturamentos já chegam formatados; não passar por `formatMoneyInput`).
  - Não mexer em `isRenovacao` nem nos campos do seguro anterior.
- [ ] **Step 2: Limpar seleção** — `handleClearClienteSelection` faz `setForm(prev => ({ ...prev, ...PROFILE_PREFILL_DEFAULTS }))` além do que já faz (dados pessoais continuam como hoje).
- [ ] **Step 3: Renovação no passo 3**
  - Select "É uma renovação…": ao mudar para `'Sim'`, `dataInicioVigencia = resolveDataInicioVigencia({ ...form, isRenovacao: 'Sim' }, getTodayIsoDate())`; ao mudar para `'Não'`, `dataInicioVigencia = getTodayIsoDate()`. Valores do seguro anterior ficam no estado.
  - `isRenovacao === 'Sim'`: esconder o `<label>` "Data de Início da Vigência" e renderizar, logo abaixo do bloco do select (ainda no passo 3, antes do card do plano 100k e do perfil), a seção "Seguro Anterior (Últimos 2 anos)" movida do passo 4 sem mudar campos/labels. O grid do bloco do select pode ficar com uma coluna nesse modo.
  - Input "Vigência Anterior": no `onChange`, atualizar `vigencia` e `dataInicioVigencia = addDaysIso(valor, 1) || prev.dataInicioVigencia` num único `setForm`.
  - Abaixo de "Vigência Anterior", quando houver vigência: `Nova vigência: de {formatDate(inicio)} até {formatDate(calculatePolicyExpiryDate(inicio))}.` com `inicio = resolveDataInicioVigencia(form, hoje)`, no mesmo estilo do texto atual (`text-[11px] text-gray-500`).
  - Remover a seção do passo 4.
- [ ] **Step 4: `handleApplyRenewal`** — `dataInicioVigencia: addDaysIso(renewal.vigenciaAnterior, 1) || renewal.dataInicioVigenciaSugerida || prev.dataInicioVigencia`.
- [ ] **Step 5: Validação** — mover para o passo 3, **fora** do `if (!isPlano100k)`: se `isRenovacao === 'Sim'` e faltar `seguradora`, `vigencia`, `limite` ou `dataRetroativa`, `setError('Preencha todas as informações do seguro anterior para a renovação.')` e `return`. Remover a mesma checagem do passo 4.
- [ ] **Step 6: Payload** — `const inicioVigencia = resolveDataInicioVigencia(form, getTodayIsoDate());` e usar em `dataInicioVigencia: formatDateForIso(inicioVigencia)` e `fimVigencia: calculatePolicyExpiryDate(inicioVigencia)` (Review Focus 5).
- [ ] **Step 7:** `npx tsc --noEmit` e `npm test` — Expected: sem erros; suíte verde. (Não há script `lint` no `package.json`.)
- [ ] **Step 8: Verificação no navegador** (dev server via `preview_start`, usuário de teste local)
  - `/portal/cotacoes/nova` (RC Advogados): passo 2, buscar cliente com OAB de UF ≠ SP e cotação anterior → UF correta, website preenchido; passo 3 com áreas, faturamentos, PPE, escritório e titularidade preenchidos; modo renovação **não** ativado.
  - "Trocar / Limpar" e selecionar outro cliente sem cotação → perfil do passo 3 volta aos padrões.
  - Passo 3, "Sim": data de início some, "Seguro Anterior" aparece; digitar Vigência Anterior `30/11/2027` → "Nova vigência: de 01/12/2027 até 30/11/2028"; avançar sem preencher a seção → erro no passo 3; passo 4 sem a seção.
  - Voltar para "Não": data de início reaparece com hoje.
  - Botão "Sim, carregar como Renovação" → seção do passo 3 preenchida e início = vigência anterior + 1.
  - Link público `/contratar/[token]`: passo 3 com o mesmo comportamento de renovação.
  - Gerar uma cotação de renovação até salvar e conferir no detalhe que `dataInicioVigencia`/`fimVigencia` batem.
- [ ] **Step 9: Commit**

```bash
git add src/components/portal/DynamicCotacaoForm.tsx
git commit -m "feat(cotacoes): prefill do perfil ao selecionar cliente e seguro anterior no passo Perfil"
```

### Task 4: Fechamento

- [ ] **Step 1:** `git log --stat main..HEAD` — Expected: só os arquivos das Tasks 1–3 (+ spec e plano, se o usuário pedir para commitá-los).
- [ ] **Step 2:** `git status` — Expected: os 5 arquivos alheios continuam não commitados e intactos.
