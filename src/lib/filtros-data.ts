/**
 * Todas as datas pelas quais vendas e cotações podem ser filtradas.
 * Cada uma diz de onde vem; o mesmo trecho filtra, ordena e preenche a coluna.
 * Os parâmetros na URL são `<id>De` e `<id>Ate` (aaaa-mm-dd).
 */
import { INICIO_VIGENCIA_COTACAO_SQL, lerVigencia, rotuloVigencia } from './vigencia';

export type Tela = 'vendas' | 'cotacoes';

/** Instante → dia em Brasília, como texto aaaa-mm-dd. */
const diaBr = (coluna: string) => `((${coluna}) AT TIME ZONE 'America/Sao_Paulo')::date::text`;

/** Data guardada como texto na proposta (aaaa-mm-dd, com ou sem hora, ou dd/mm/aaaa). */
const daProposta = (chave: string) => {
  const v = `c.client_data->>'${chave}'`;
  return `CASE WHEN ${v} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}.*(Z|[+-][0-9]{2}:?[0-9]{2})$' THEN ${diaBr(`(${v})::timestamptz`)} WHEN ${v} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN substr(${v}, 1, 10) WHEN ${v} ~ '^[0-9]{2}/[0-9]{2}/[0-9]{4}' THEN substr(${v}, 7, 4) || '-' || substr(${v}, 4, 2) || '-' || substr(${v}, 1, 2) END`;
};

const PARCELA_VALIDA = `pi.cotacao_id = c.id AND pi.admin_cancelled_at IS NULL AND LOWER(COALESCE(pi.status, '')) NOT IN ('cancelled', 'canceled', 'deleted', 'refunded')`;
const SEM_PARCELAS = `NOT EXISTS (SELECT 1 FROM payment_installments pi WHERE pi.cotacao_id = c.id)`;

export const CAMPOS_DATA = [
  { id: 'vigencia', rotulo: 'Início de vigência', cotacoes: `SELECT ${INICIO_VIGENCIA_COTACAO_SQL}`, vendas: 'SELECT s.issue_date::text' },
  { id: 'fim', rotulo: 'Fim de vigência', cotacoes: 'SELECT sv.expiry_date::text FROM sales sv WHERE sv.cotacao_id = c.id', vendas: 'SELECT s.expiry_date::text' },
  { id: 'retro', rotulo: 'Retroatividade', cotacoes: `SELECT ${daProposta('dataRetroativa')}` },
  {
    id: 'assinatura',
    rotulo: 'Assinatura do contrato',
    cotacoes: `SELECT ${diaBr('sd.signed_at')} FROM signature_documents sd WHERE sd.cotacao_id = c.id UNION ALL SELECT ${daProposta('assinadoEm')} UNION ALL SELECT ${daProposta('dataAssinatura')}`,
  },
  {
    id: 'vencimento',
    rotulo: 'Vencimento da parcela',
    cotacoes: `SELECT pi.due_date::text FROM payment_installments pi WHERE ${PARCELA_VALIDA} UNION ALL SELECT po.due_date::text FROM payment_orders po WHERE po.cotacao_id = c.id AND ${SEM_PARCELAS}`,
  },
  {
    id: 'pagamento',
    rotulo: 'Pagamento',
    cotacoes: `SELECT COALESCE(pi.effective_payment_date::text, ${diaBr('pi.paid_at')}) FROM payment_installments pi WHERE pi.cotacao_id = c.id UNION ALL SELECT COALESCE(${daProposta('pagoEm')}, ${daProposta('paidAt')}) WHERE ${SEM_PARCELAS}`,
  },
  {
    id: 'cancelada',
    rotulo: 'Cancelamento de parcela',
    cotacoes: `SELECT ${diaBr('COALESCE(pi.admin_cancelled_at, pi.bank_slip_cancelled_at)')} FROM payment_installments pi WHERE pi.cotacao_id = c.id`,
  },
  {
    id: 'comissao',
    rotulo: 'Pagamento da comissão',
    cotacoes: 'SELECT co.payment_date::text FROM commissions co JOIN sales sv ON sv.id = co.sale_id WHERE sv.cotacao_id = c.id',
    vendas: 'SELECT co.payment_date::text FROM commissions co WHERE co.sale_id = s.id',
  },
  { id: 'validade', rotulo: 'Validade da cotação', cotacoes: 'SELECT substr(c.valid_until::text, 1, 10)' },
  {
    id: 'nascimento',
    rotulo: 'Nascimento do segurado',
    cotacoes: `SELECT COALESCE(${daProposta('dataNascto')}, ${daProposta('dataNascimento')}, (SELECT ic.birth_date::text FROM insurance_clients ic WHERE ic.id = c.client_id))`,
  },
] as const satisfies ReadonlyArray<{ id: string; rotulo: string; cotacoes: string; vendas?: string }>;

export type IdData = (typeof CAMPOS_DATA)[number]['id'];

export const parametrosDeData = (id: IdData) => [`${id}De`, `${id}Ate`] as const;

export const chavesDeData = (): string[] => CAMPOS_DATA.flatMap((c) => parametrosDeData(c.id));

export interface FiltroDeData {
  id: IdData;
  rotulo: string;
  de: string | null;
  ate: string | null;
  selo: string;
  /** Nome da coluna extra no resultado da consulta. */
  coluna: `data_${string}`;
  /**
   * Primeira data do registro dentro do intervalo, ou NULL. Usa os apelidos `c` (cotação) e,
   * em vendas, `s`. As datas vêm validadas por `lerVigencia`, por isso vão no texto do SQL.
   */
  sql: (tela: Tela) => string;
}

export function filtrosDeData(obter: (chave: string) => unknown): FiltroDeData[] {
  return CAMPOS_DATA.flatMap((campo) => {
    const [chaveDe, chaveAte] = parametrosDeData(campo.id);
    const { de, ate } = lerVigencia(obter(chaveDe), obter(chaveAte));
    if (!de && !ate) return [];
    const limites = ['x.d IS NOT NULL', de && `x.d >= '${de}'`, ate && `x.d <= '${ate}'`].filter(Boolean).join(' AND ');
    return [{
      id: campo.id,
      rotulo: campo.rotulo,
      de,
      ate,
      selo: rotuloVigencia(de, ate, campo.rotulo),
      coluna: `data_${campo.id}` as const,
      sql: (tela: Tela) => {
        const fonte = tela === 'vendas' && 'vendas' in campo ? campo.vendas : campo.cotacoes;
        return `(SELECT MIN(x.d) FROM (${fonte}) AS x(d) WHERE ${limites})`;
      },
    }];
  });
}
