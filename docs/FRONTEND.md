# Arquitetura Frontend & UI/UX — DuoLife Hub

> **Status da Análise:** Fato Confirmado pelo Código-Fonte  
> **Classificação de Certeza:** Implementação real em Next.js 16, React 19 e Tailwind CSS 4.

---

## 1. Tecnologias da Camada de Interface

- **Framework:** Next.js `16.3.4` (App Router com Turbopack).
- **Biblioteca de UI:** React `19.2.4` com Server Components e Client Components (`'use client'`).
- **Estilização:** Tailwind CSS v4 (`@tailwindcss/postcss ^4`).
- **Ícones:** Lucide React (`lucide-react ^1.21.0`).
- **Animações:** Framer Motion (`framer-motion ^12.40.0`).

---

## 2. Padrão de Estilo Visual (Design System Light Mode)

O DuoLife Hub adota obrigatoriamente uma identidade visual corporativa em **Light Mode Estrito**, definida em `globals.css`:

Tokens reais (conferidos em `app/globals.css`, bloco `:root`; esta lista é um resumo, a fonte é o arquivo):

```css
:root {
  color-scheme: light;
  --primary: #003848;       --primary-dark: #00252f;  --primary-light: #175466;
  --secondary: #7fa8b2;
  --accent: #00d4e0;        /* no admin (.console) vira --brand-sage: #7fa9ae */
  --surface: #f5f8f8;       --bg-card: #ffffff;
  --text: #0f2a30;          --text-secondary: #4a6368;
  --border: #dde7e7;        --border-control: #7a9396;
  --focus: #2f6f73;         --ring: rgba(47, 111, 115, 0.22);
}
```

> Correção: versões anteriores deste documento listavam `--primary: #0e4a5a`, `--text-main`, `--text-muted` e `--border-subtle`, que **não existem** no CSS.

### 2.1 Regras Rígidas de UI
- **Fundos de Tela e Cards:** Devem utilizar exclusivamente `bg-white` ou `bg-gray-50`. **É terminantemente proibido** utilizar classes escuras como `bg-slate-900`, `bg-slate-950` ou `zinc-900` em contêineres e cartões.
- **Bordas:** Padronizadas em `border-gray-200` ou `border-gray-300`.
- **Textos:** Títulos em `text-gray-900` ou `text-primary` (`#003848`); textos de apoio em `text-gray-600` ou `text-gray-500`.
- **Alertas e Destaques:** Devem seguir a fórmula de contraste claro: `bg-[cor]-50` + `border-[cor]-200` + `text-[cor]-800`.
- **Áreas de Toque:** Botões e elementos interativos possuem área de clique mínima de 44x44px.

### 2.2 Precedência do CSS global (leia antes de estilizar um controle)

`app/globals.css` mistura regras **dentro** de `@layer base` com regras **fora de qualquer camada**. No CSS, regra fora de camada **vence** qualquer utilitário Tailwind (`rounded-xl`, `focus:outline-none`, `uppercase`…), mesmo com menos especificidade. Consequências já vividas:

| Regra global (fora de camada) | Efeito | Como contornar |
|---|---|---|
| ~~`select:focus-visible` fora de camada~~ **corrigido em 2026-12-09**: agora está em `@layer base` junto com `button`, `a`, `input` e `textarea`, usa `--focus` (#2f6f73, ~5,8:1 sobre branco) e `box-shadow: var(--ring)` | Utilitários passam a funcionar no `select`. Select dentro de pílula/borda própria: `focus-visible:outline-none focus-visible:shadow-none` no `select` e `focus-within:ring-*` no contêiner | — |
| `.console select, .console input, .console .form-input { border-radius: 1.5rem }` | No admin, `rounded-*` em campo é ignorado (todo campo vira pílula) | `!rounded-*` apenas se for realmente necessário; o padrão do admin é a pílula |
| `.console .uppercase:not(input):not(textarea) { text-transform: none }` | `uppercase` não funciona no admin | Não usar `uppercase` em tela do admin |
| `.console button[class*='px-'][class*='py-']…` (min-height por nome de classe) | Botão cresce conforme as classes que tem; renomear/reordenar classe muda o tamanho | Usar `.act` / `.btn-*` em vez de botão com `px-`/`py-` soltos |
| `.console { --accent: var(--brand-sage) }` | O accent do admin é verde-acinzentado, não o ciano `#00d4e0` | Usar `var(--accent)` e nunca copiar o hex |

Dentro de `@layer base` estão o reset de `a`, `button`, `input`, `textarea` e o foco desses quatro mais o `select`: todos **perdem** para utilitários.

**Regra para código novo:** não adicionar regra de elemento (`select`, `input`, `button`) fora de `@layer`. Se for global, colocar em `@layer base`; se for do admin, usar classe com nome próprio, não seletor por pedaço de nome de classe.

### 2.3 Dívidas conhecidas do `globals.css` (auditoria de 2026-12-09)

- **Blocos repetidos sem conflito:** `.btn-white`, `.grid-4` e `.console` aparecem em mais de um lugar, mas cada bloco define propriedades diferentes (base × cor/colunas × variáveis). Verificado: nada se sobrescreve; só dificulta a leitura. Não é bug.
- **27 `!important`**, quase todos em `table.table-cards` (~1612–1638).
- **Breakpoints sem padrão:** 639, 640, 768, 960, 980, 1024, 1199 e 1280 px. O padrão de referência (saas-ui) é 375·560·760·960·1240·1700.
- **Cor do foco fora do admin:** `--accent` ciano `#00d4e0` sobre branco dá ~1,8:1, abaixo dos 3:1 do WCAG 1.4.11. Existe `--focus: #2f6f73`, mas o `select` não o usa.
- **Sem tema escuro** (`color-scheme: light` apenas). Decisão atual do projeto; não é erro, mas diverge da regra global de verificar claro e escuro.

---

## 3. O Formulário Dinâmico de Cotação (`DynamicCotacaoForm.tsx`)

O componente `DynamicCotacaoForm.tsx` gerencia a esteira de conversão em **6 etapas**:

```
[Etapa 1: Cobertura] ➔ [Etapa 2: Proponente] ➔ [Etapa 3: Perfil Profissional] ➔ [Etapa 4: Underwriting] ➔ [Etapa 5: Condições de Pagamento] ➔ [Etapa 6: Assinatura & Cobrança]
```

### 3.1 Detalhamento das Etapas
1. **Etapa 1 — Cobertura (`step === 1`):**
   - Carrega as faixas atuariais do produto (100k, 300k, 500k, 1mi).
   - Renderiza cards interativos com limites de indenização, franquias e valores anuais.
2. **Etapa 2 — Identificação do Proponente (`step === 2`):**
   - Coleta Nome, CPF/CNPJ, E-mail, Celular e Início de Atividade Profissional.
   - Preenchimento inteligente de endereço via integração instantânea com a API de CEP.
   - Componente `ClienteSearchSelector` para autocompletar clientes previamente cadastrados.
3. **Etapa 3 — Perfil Profissional & Atuação (`step === 3`):**
   - Registro de classe dinâmico por profissão (OAB para Advogados, CRM para Médicos, etc.).
   - Pergunta condicional de Associação a Escritório (Sim/Não com abertura de nome do escritório).
   - Titularidade profissional (Graduação, Especialização, Mestrado, Doutorado, Outro).
   - Grid de especialidades e faixas de faturamento anual.
4. **Etapa 4 — Declarações de Risco & PPE (`step === 4`):**
   - Questionário de sinistralidade, investigações e processos disciplinares anteriores.
   - Mapeamento de cargos públicos (Pessoa Politicamente Exposta — Circular SUSEP 612/20).
   - Regime de Renovação com campos de apólice anterior caso selecionado "Sim".
5. **Etapa 5 — Pagamento & Resumo (`step === 5`):**
   - Seleção de parcelamento (1x à vista ou até 6x para planos > 100k).
   - Seleção do método Asaas (Fatura por E-mail, Boleto/PIX, PIX Direto ou Cartão).
   - Gaveta lateral de descontos (`DescontoDrawer`) com trava de margem máxima de 40%.
   - Botão **"Ir para Assinatura"**: Salva a cotação no PostgreSQL e envia o documento para o ZapSign.
6. **Etapa 6 — Assinatura Digital & Cobrança (`step === 6`):**
   - Exibe o quadro interativo e o link de assinatura eletrônica do ZapSign.
   - Botão de verificação de status.
   - Após assinado, emite e exibe as faturas e o código PIX Copia e Cola.

---

## 4. Responsividade e Navegação Adaptativa

| Breakpoint | Largura | Comportamento da Interface |
|---|---|---|
| **Mobile** | 375px | Topbar compacta (64px). O menu lateral transforma-se em um Drawer overlay com trava de rolagem de fundo (`useBodyScrollLock`). Tabelas do admin marcadas com `table-cards` viram **cartões** (rótulo `data-label` ao lado do valor); as demais recebem scroll horizontal isolado em `TableScrollContainer`. Clientes chaveiam para o card mobile nativo (`ClientesCardMobile`). |
| **Tablet / cartões** | 768px (cartões até **1199px**) | **Abaixo de 1200px** toda tabela `table-cards` é cartão (o ponto de quebra é 1200, não 768; em Tailwind use `min-[1200px]:`). Header com logo e breadcrumbs parciais. Botões de ação expandem para ícone + texto. Drawer lateral opera em modal deslizante. |
| **Desktop** | 1440px | Sidebar lateral persistente (256px) com botão de colapso rápido para modo compacto de 80px. Tabelas e cards ocupam o viewport completo. |

### 4.1 Componente `TableScrollContainer`
Para evitar que tabelas com muitas colunas quebrem o layout ou façam a página inteira rolar horizontalmente, o sistema utiliza o contêiner `TableScrollContainer`:
- Scroll horizontal isolado a 120fps via aceleração por hardware (GPU).
- Cabeçalhos de coluna fixos no topo (`sticky top-0`).
- Primeira coluna congelada na horizontal (`table-sticky-col-head`) para manter a identificação do cliente sempre visível durante o scroll.

---

## 5. Lacunas de Interface e UX Identificadas

1. **Ausência de Rascunho Intermediário nas Etapas 1 a 4:**
   - A cotação só é enviada ao banco de dados na Etapa 5. Se o corretor preencher os dados do cliente e as especialidades na Etapa 3 e recarregar a página, todos os dados são perdidos.
2. **Cotações e Vendas sem Visualização Mobile Nativa:**
   - A carteira de *Clientes* possui o componente `ClientesCardMobile`, mas as listagens de *Cotações* e *Vendas* exibem tabelas largas com necessidade de rolagem lateral em telas pequenas.
3. **Módulo de Comissões Ocultado no Menu:**
   - Os links de navegação para `/portal/comissoes` e `/admin/comissoes` estão comentados no código dos shells de layout, impedindo o acesso direto pelo menu lateral.
