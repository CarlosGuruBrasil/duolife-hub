/** Filtro por data de início de vigência: parâmetros `vigenciaDe` e `vigenciaAte` na URL (aaaa-mm-dd). */

function dataValida(valor: unknown): string | null {
  if (typeof valor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) return null;
  const data = new Date(`${valor}T00:00:00Z`);
  return !Number.isNaN(data.getTime()) && data.toISOString().startsWith(valor) ? valor : null;
}

export function lerVigencia(de: unknown, ate: unknown) {
  return { de: dataValida(de), ate: dataValida(ate) };
}

const br = (iso: string) => iso.split('-').reverse().join('/');

export function rotuloVigencia(de: string | null, ate: string | null, nome = 'Início de vigência'): string {
  if (de && ate) return `${nome}: ${br(de)} até ${br(ate)}`;
  if (de) return `${nome}: a partir de ${br(de)}`;
  if (ate) return `${nome}: até ${br(ate)}`;
  return '';
}

/** Data em que o registro foi criado, no dia de Brasília (o servidor roda em UTC). */
export function dataDeRegistro(valor: string | Date | null | undefined): string {
  const data = valor ? new Date(valor) : null;
  if (!data || Number.isNaN(data.getTime())) return '-';
  return new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'America/Sao_Paulo' }).format(data);
}

/**
 * Início de vigência de uma cotação, como texto aaaa-mm-dd, a partir da proposta.
 * Mesma ordem de campos da migração 030. Compara texto para não quebrar com data inválida.
 * SQL fixo, sem entrada do usuário: pode ir em `sql.unsafe`.
 */
export const INICIO_VIGENCIA_COTACAO_SQL = `COALESCE(${['dataInicioVigencia', 'dataVigencia', 'inicioVigencia', 'vigencia']
  .map((campo) => {
    const v = `c.client_data->>'${campo}'`;
    return `CASE WHEN ${v} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN substr(${v}, 1, 10) WHEN ${v} ~ '^[0-9]{2}/[0-9]{2}/[0-9]{4}' THEN substr(${v}, 7, 4) || '-' || substr(${v}, 4, 2) || '-' || substr(${v}, 1, 2) END`;
  })
  .join(', ')})`;
