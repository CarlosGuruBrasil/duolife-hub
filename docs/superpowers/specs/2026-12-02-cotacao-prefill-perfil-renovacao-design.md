# Cotação nova: perfil do cliente e renovação no passo Perfil — design curto

Data: 2026-12-02 · Tamanho: mudança pequena (formulário + API de busca de clientes)

## Intenção

Ao cotar para um cliente já cadastrado, o vendedor não deve redigitar o que o sistema já sabe. Na renovação, o
fluxo deve pedir os dados do seguro anterior no mesmo passo em que se marca "renovação", e a nova vigência deve
nascer da anterior, sem a data ser digitada à mão.

Vale para todos os pontos que usam o formulário (`DynamicCotacaoForm` via `CotacaoFormRC`):
`/admin/cotacoes/nova`, `/portal/cotacoes/nova` e o link público `/contratar/[token]`. O link público não tem busca
de cliente, então nele só os itens 2 e 3 mudam algo.

## Objetivos

1. **Selecionar cliente existente (passo 2) preenche tudo o que estiver cadastrado**, sem precisar clicar em
   "Sim, carregar como Renovação":
   - Passo 2: dados atuais + **UF do registro profissional** (OAB, e equivalentes dos outros ramos), `website`, `rqe`.
   - Passo 3: áreas de atuação/especialidades, faturamento antes/depois, PPE (cargos, representa, cargos marcados),
     escritório associado (sim/não + nome), titularidade (tipo + outro).
2. **Renovação = "Sim" no passo 3**: some o campo "Data de Início da Vigência" e aparece ali a seção
   "Seguro Anterior (Últimos 2 anos)" (seguradora, vigência anterior, limite, retroatividade). A seção sai do passo 4.
3. **Data de início na renovação = Vigência Anterior + 1 dia**, sempre recalculada.

## Fora do escopo

- Gravar o perfil no cadastro do cliente (`insurance_clients.metadata`) ou migrar dados antigos.
- Dados da empresa tomadora (D&O: razão social, CNPJ, ativo, faturamento anual): não são perfil do segurado
  pessoa física. *(Decisão minha.)*
- Commits de gatilhos (`src/lib/triggers/dispatcher.ts`, spec de centralização), a regra Entrada + Yx (branch
  billing v2) e a alteração pendente de `partner_user_id` em `app/api/cotacoes/route.ts` + seu teste: nada disso
  entra nesta mudança.

## Anti-objetivos

- Selecionar um cliente **não** pode ligar o modo renovação sozinho, nem trazer dados da apólice anterior
  (seguradora, limite, prêmio, vigência, retroatividade). Isso continua só pelo botão "carregar como Renovação" ou
  pela escolha "Sim" no passo 3.
- Perfil de **outro ramo** nunca preenche o formulário (o isolamento por ramo que a busca já faz se mantém).
- Nenhum dado de outro parceiro/corretora pode vazar: o escopo de acesso atual da busca continua valendo.

## Abordagens consideradas

| | Como | Troca |
|---|---|---|
| A | Só no formulário: aplicar ao selecionar o que já vem em `renewalData` | Pouco código, mas escritório e titularidade continuam vazios e o perfil segue "preso" à renovação |
| **B (escolhida)** | A busca devolve um bloco `profile` separado de `renewalData`; o formulário aplica `profile` em toda seleção | Mexe em API e formulário; cobre todos os campos e separa dado do cliente de dado da apólice |
| C | Gravar o perfil no cadastro do cliente e ler dali | Precisa de migração e mexe na gravação de cotações; grande demais para o pedido |

O usuário escolheu **B**.

## Como (decidido)

### API `app/api/clientes/busca/route.ts`
- Devolver `oabUf` (do `metadata.oabUf`, ou da última cotação do ramo advogados: `oabUf` / `registroProfissionalUf`),
  no mesmo padrão de `crmUf`, `croUf`, etc. Aplicar o mesmo fallback por `registroProfissionalUf` aos demais ramos.
- Novo objeto `profile` em cada cliente, montado a partir do `client_data` da **última cotação do mesmo ramo**
  (`latestClientData`, já calculado), independente do status/apólice:
  `atuacao` (normalizado com `parseAtuacaoList`), `faturamentoAntes`, `faturamentoDepois`, `ppeCargos`,
  `ppeRepresenta`, `ppeCargoSelect`, `associadoEscritorio`, `nomeEscritorio`, `escritorioAssociado`,
  `titularidade`, `titularidadeTipo`, `titularidadeOutro`, `website`, `rqe`.
  Campos ausentes vêm vazios; sem cotação do ramo → `profile` vazio.
- `renewalData` mantém os campos atuais (compatibilidade com o auto-preenchimento por CPF da régua de renovação).

### Formulário `src/components/portal/DynamicCotacaoForm.tsx`
- `ClienteBuscaResult` ganha `oabUf` e `profile` (`ClienteSearchSelector.tsx`).
- `handleSelectCliente`:
  - preenche **também `registroProfissionalUf`** com a UF do ramo (o `<select>` de UF lê `registroProfissionalUf`
    primeiro, que começa em `'SP'`; sem isso a UF certa nunca aparece);
  - aplica `profile` nos campos dos passos 2 e 3, só sobrescrevendo quando o valor do perfil não for vazio.
- Passo 3, bloco "Vigência e Renovação":
  - `isRenovacao === 'Sim'` → esconde "Data de Início da Vigência" e mostra a seção "Seguro Anterior" logo abaixo
    do select; embaixo de "Vigência Anterior", texto: "Nova vigência: de {anterior+1} até {fim}".
  - `isRenovacao === 'Não'` → como hoje.
- Data de início: uma função única (ex.: `getEffectiveDataInicioVigencia(form)`) — renovação com `vigencia`
  preenchida → `vigencia + 1 dia`; senão `form.dataInicioVigencia || hoje`. Usada na tela, na validação e no
  payload (`dataInicioVigencia` e `fimVigencia`). O estado `dataInicioVigencia` também é atualizado quando
  `vigencia` muda em modo renovação, para o rascunho salvar o valor coerente.
- Voltar para "Não (Novo Seguro)" → data de início volta para hoje; os valores digitados do seguro anterior ficam
  guardados no estado (não são enviados, pois o payload já os zera quando não é renovação). *(Decisão minha.)*
- Validação: a checagem "preencha todas as informações do seguro anterior" sai do passo 4 e vai para o passo 3.
  O passo 4 fica só com o questionário.
- Plano 100k (perfil simplificado no passo 3): a seção Seguro Anterior aparece do mesmo jeito em renovação.

## Testes esperados

- Unitário da função de data: renovação + vigência → +1 dia (incl. virada de mês/ano e 29/02); não renovação →
  data escolhida/hoje.
- Unitário/rota da busca: `oabUf` e `profile` preenchidos a partir da última cotação do ramo; perfil de outro ramo
  não aparece; cliente sem cotação → `profile` vazio.
- Verificação no navegador: selecionar cliente com OAB/SC preenche UF SC e o perfil; renovação no passo 3 mostra a
  seção e calcula a vigência; passo 4 sem a seção.

## Deixado para quem implementar

- Nome exato da função de data e onde ela mora (o formulário ou `src/lib/format`, ao lado de
  `calculatePolicyExpiryDate`).
- Formatação monetária dos faturamentos ao aplicar o perfil (reusar `formatMoneyInput`, como já faz a renovação).
