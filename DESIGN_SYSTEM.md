# DuoLife Hub: Design System

**Versão 2 · 02/12/2026 · proposta, aguardando aprovação do Carlos.**
Documento único de interface do console (`/admin`, `/portal`) e do formulário de cotação. O site institucional fica fora.

> **Estado do código:** tokens, botões, status e menu já aplicados; listas de cotações, vendas e clientes (admin e portal), detalhes de cotação (admin e portal), fichas de cliente e menus. A seção 10 lista o que falta migrar.

---

## 1. Princípios

1. **Cada informação aparece uma vez.** Se dois elementos dizem a mesma coisa, um sai.
2. **Uma ação principal por tela ou cartão.** As demais são secundárias.
3. **A tela mostra o que decide.** Detalhe fica um nível abaixo.
4. **Componente repetido é o mesmo componente.** Não se monta botão, selo ou título à mão.
5. **Usa a largura.** Limite só em texto corrido (65 caracteres) e formulário (720 px).

## 2. Cores

Base tirada do logo: petróleo (`#003848`, no arquivo `#003D4C`) e verde-água `#7FA9AE`. Não existe manual da marca no projeto; se aparecer, ele vence esta tabela.

| Token | Valor | Uso | Contraste |
|---|---|---|---|
| `--primary` | `#003848` | Ação principal, títulos, menu lateral | 12,7:1 com branco |
| `--primary-dark` | `#00252F` | Hover e pressionado | 16,1:1 com branco |
| `--brand-sage` | `#7FA9AE` | Detalhe da marca e ícone ativo **sobre o petróleo** | 5,0:1 sobre petróleo |
| `--text` | `#0F2A30` | Texto principal | 15,1:1 no branco |
| `--text-secondary` | `#4A6368` | Rótulos e apoio | 6,4:1 no branco, 6,0:1 no fundo |
| `--bg` | `#F5F8F8` | Fundo da aplicação | |
| `--surface` | `#FFFFFF` | Cartões, tabelas, campos | |
| `--divider` | `#DDE7E7` | Linhas divisórias (decorativas) | |
| `--border-control` | `#7A9396` | Borda de campo e botão secundário | 3,3:1 no branco |
| `--focus` | `#2F6F73` | Anel de foco, 2 px com recuo de 2 px | 5,8:1 no branco |
| `--on-primary-muted` | `#D6E6E6` | Texto do menu lateral | 9,8:1 sobre petróleo |

Regras:
- O verde-água **não** é cor de texto sobre fundo claro (2,6:1).
- O ciano `#00D4E0` **sai** da aplicação: não está no logo e tem 1,8:1 no branco.
- Nenhum hexadecimal nas telas: só tokens.

### Cores de estado (texto sobre fundo)

| Estado | Texto | Fundo | Contraste |
|---|---|---|---|
| Sucesso | `#14603A` | `#E6F4EC` | 6,7:1 |
| Atenção | `#7A4A00` | `#FDF1D8` | 6,7:1 |
| Perigo | `#9B1C1C` | `#FDEAEA` | 7,0:1 |
| Informação | `#0B4F6C` | `#E2F0F6` | 7,7:1 |
| Neutro | `#3F5357` | `#EAF0F0` | 7,1:1 |

Estado nunca é indicado só pela cor: sempre com texto.

Tema escuro: **não existe** e está fora desta versão.

## 3. Texto

Uma família: **Plus Jakarta Sans**. Três pesos: **400** (texto), **500** (rótulo, botão, nome em lista), **700** (títulos e valores). Os pesos 600, 800 e 900 saem.

| Nível | Tamanho / linha | Uso |
|---|---|---|
| `title` | 22 / 28 px (20 no celular) | Título da página, um por tela |
| `section` | 16 / 24 px | Título de cartão |
| `body` | 14 / 20 px | Texto, tabela, botão, campo |
| `caption` | 12 / 16 px | Rótulo, apoio, selo. Mínimo absoluto |
| `figure` | 24 / 30 px | Valor em destaque (prêmio, indicador) |

- Frase com maiúscula só no início. Sem CAIXA ALTA e sem sobretítulo acima do título.
- Valores, datas e documentos com `tabular-nums`; números alinhados à direita nas tabelas.
- Exceção à escala: a pré-visualização do contrato A4, que simula papel.

## 4. Espaço, cantos e sombra

- Escala: **4, 8, 12, 16, 24, 32 px**.
- Dentro de um grupo 8; entre grupos 16; entre cartões 24; margem da página 24 (16 no celular).
- Cantos: **todo controle de uma linha (botão, campo, select, selo) em pílula; cartões, tabelas e áreas de texto com 14 px.** A regra está na raiz (`app/globals.css`), então vale mesmo que a tela escreva outra classe.
- Cartão tem borda `--divider` **ou** sombra, nunca os dois. Padrão: borda.
- Sem cartão dentro de cartão: separar com título e divisor.
- Cartão só se move no hover quando o cartão inteiro é clicável.

## 5. Botões

Um sistema só: classe base `act` + variante + tamanho. `btn-primary`, `btn-outline` e classes montadas à mão deixam de ser usadas no console.

| Tamanho | Altura | Quando |
|---|---|---|
| `act-sm` | 32 px | Linha de tabela, cabeçalho de cartão |
| `act` (padrão) | 40 px | Quase tudo |
| `act-lg` | 48 px | Avançar ou concluir no formulário |

Em tela de toque, a altura mínima é 44 px em todos.
Botões lado a lado têm sempre a mesma altura. A raiz (`app/globals.css`) força 40 px (32 em tabela) mesmo nos botões ainda montados à mão.

| Variante | Aparência | Uso |
|---|---|---|
| `act-primary` | Petróleo cheio | A ação principal. Uma por tela ou cartão |
| `act-secondary` | Preenchimento suave `#E2EEF0`, texto petróleo, sem borda | Demais ações |
| `act-link` | Só texto, realce suave no hover | Editar, ver mais, sincronizar em cabeçalho de cartão |
| `act-danger` | Preenchimento rosado, texto vermelho | Excluir, cancelar contrato |
| `act-warn` | Âmbar | Só quando a ação resolve um problema aberto (regerar minuta vencida) |

- Texto começa pelo verbo, de 1 a 3 palavras.
- Ícone à esquerda, 16 px, biblioteca `lucide-react`. Sem emoji.
- Botões lado a lado têm a mesma altura **e a mesma forma** (nunca texto solto ao lado de botão), com 8 px entre eles.
- Branco com borda não é botão: branco é campo de digitar.
- Ação destrutiva fica separada das outras (fim da linha ou menu "mais").
- Marcador de desenvolvedor (`DEV`) não aparece dentro do rótulo.

## 6. Status

**Um status por registro**, mais no máximo uma linha de apoio com informação nova. A matriz de três eixos (`src/lib/status-matrix.ts`) continua calculando; a tela mostra o resultado abaixo.

| Combinação na matriz | Selo | Cor | Próximo passo |
|---|---|---|---|
| Vigente, em dia | Vigente | Sucesso | Ver contrato |
| Vigente, atraso até 50 dias | Pagamento em atraso | Atenção | Abrir fatura |
| Negociação, falta assinatura | Falta assinatura | Atenção | Copiar link |
| Negociação, falta pagamento | Falta pagamento | Informação | Abrir fatura |
| Cadastrado | Rascunho | Neutro | Continuar |
| Expirado | Expirado | Neutro | Renovar |
| Cancelado antes de assinar | Cancelado | Neutro | Ver |
| Cancelado antes de pagar | Cancelado | Neutro | Ver |
| Cancelado por inadimplência acima de 50 dias | Cancelado por falta de pagamento | Perigo | Ver |

Assinatura parcial com dois signatários vira a linha de apoio: "1 de 2 assinou". Com um signatário, "0/1" não é mostrado.

## 7. Componentes de navegação

### Menu lateral
- 240 px aberto, 72 px recolhido. Fundo `--primary`, texto `--on-primary-muted`.
- Título de seção em 12 px peso 700, cor `--brand-sage`.
- Item de 40 px em pílula; item ativo com fundo mais claro e ícone `--brand-sage`.
- No máximo **um nível de submenu**. Um grupo aberto por vez; o da página atual vem aberto. Recolhido, nada abre ao passar o mouse: o clique no grupo expande o menu já nele.
- Estrutura (admin): Visão geral (Painel, Relatórios, Ranking) · Cotações · Vendas · Pendências (Inadimplência, Cancelamentos indevidos) · Clientes ‖ Rede (Corretoras, Parceiros) · Catálogo (Produtos, Contratos e minutas) · Automação (E-mails, Gatilhos) ‖ rodapé: Sistema (Usuários, Configurações, Auditoria, Migração).
- Telas irmãs (auditorias, migração) viram abas no topo do conteúdo, nunca um terceiro nível.
- **Recolher:** botão redondo na borda do menu; a escolha é guardada no navegador.
- Rolagem fina e escura, visível só com o mouse sobre o menu.
- "Sair" fica só no menu do usuário. "Usuários" fica só em Sistema.
- Rótulo não pode ser cortado.
- Abaixo de 1024 px vira gaveta.

### Topo
- Logo, caminho e menu do usuário (Meu perfil, Usuários para quem pode, Sair).
- O caminho aparece **só em telas de detalhe ou criação**, e é o botão de voltar: `Cotações / Maria Souza`. Não existe um segundo "Voltar" no conteúdo.
- Em lista de primeiro nível não há caminho: o menu e o título já dizem onde se está.
- Nunca mostrar código interno (UUID) nem texto sem acento.

### Cabeçalho de página
- Título à esquerda, ações à direita (abaixo do título no celular).
- Descrição só se disser algo que a tela não mostra.
- Em detalhe: nome, status, dados de contato em uma linha, valor em destaque e ações na mesma faixa.

## 8. Dados

### Tabelas
- Cabeçalho de uma palavra ("Cliente", não "Cliente / CPF"), 12 px, peso 500, sem caixa alta.
- Identificação em duas linhas: nome; abaixo, documento e contexto.
- Segunda linha de parceiro só quando o vendedor for outra pessoa.
- Cobertura abreviada e única: "R$ 500 mil", "R$ 1 milhão".
- Célula sem dado fica vazia ou com "—", nunca um botão apagado.
- Última coluna: **um** botão com o próximo passo.
- Em 1440 px não há rolagem lateral. Se não couber, a coluna menos usada desce para a linha de apoio ou vai para o detalhe.
- Abaixo de 1200 px, cada linha vira cartão (`table.table-cards` com `data-label`).
- Lista abre paginada, com filtro e busca.

### Campos
- `form-input`, 40 px (44 no toque), rótulo acima em 12 px peso 500.
- Select com seta própria à direita; select que já desenha a sua usa `appearance-none`.
- Escolha única entre poucas opções é rádio, não checkbox.
- Erro diz o problema e o que fazer, junto do campo.

## 9. Estados e acessibilidade

- Toda tela tem vazio, carregando e erro, com a próxima ação.
- Foco visível em tudo que é interativo.
- Alvo de toque mínimo de 44 px.
- Respeitar `prefers-reduced-motion`; movimento abaixo de 300 ms.
- Testar com nome longo, e-mail sem quebra, zero e muitos itens, valor grande.
- Entrega de tela: capturas em 375, 768 e 1920 px.

## 10. O que falta migrar

Desde 02/12/2026 o console aplica o padrão **na raiz** (`app/globals.css`, blocos `.console`): as escalas de cinza e de estado,
os pesos, os cantos, o título de página e o ciano do Tailwind apontam para os tokens desta página, em qualquer tela.
Tela nova não precisa repetir nada disso. Detalhe em duas colunas usa a classe `caixas` (linhas com mesmo topo e base);
grades lado a lado usam colunas iguais.

| Item | Situação em 02/12/2026 |
|---|---|
| Classes antigas no código | `text-gray-*`, `font-semibold`, `rounded-2xl` e `uppercase` continuam escritas, mas já são desenhadas no padrão; trocar quando a tela for revisada |
| Botões | Alturas fora de 32/40/48 px em telas não revisadas; `btn-primary`/`btn-outline` ainda em uso |
| Botão "Voltar" no conteúdo | Ainda existe em telas de detalhe, repetindo o caminho do topo |
| Tabelas da rede | Viram cartões no celular; estrutura de colunas ainda a antiga |
| Modais | Ação com mais de um campo deve migrar para página própria quando a tela for revisada |
| Tema escuro | Inexistente |

## 11. Movimento

Regras na raiz (`app/globals.css`); a tela não declara animação própria.

| O quê | Movimento |
|---|---|
| Troca de tela | conteúdo surge 8 px de baixo, 220 ms |
| Menu "…" | cresce do botão (0,95 → 1), 160 ms |
| Bloco que abre | surge, 180 ms |
| Janela | fundo esmaece 180 ms; painel cresce, 220 ms |
| Botão pressionado | 0,97, 120 ms |
| Hover e linha de tabela | só cor, 150 ms |

Curva `--ease-out`. Só `opacity` e `transform`. Sem escalonar itens de lista. Com "reduzir movimento", sobra o esmaecimento.

## 12. Textos de botão

- Uma ou duas palavras, com ícone à esquerda: "Editar", "Cliente", "Baixar", "Ver", "Atualizar", "Enviar", "Excluir".
- O contexto vem do cartão; a frase completa vai no `title`.
