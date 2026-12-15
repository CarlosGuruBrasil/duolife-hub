import Link from 'next/link';
import { redirect } from 'next/navigation';
import { isDevUser, verifyAdminAuth } from '@/lib/auth';
import { sql } from '@/lib/pg';
import { addDaysIso } from '@/lib/format';

// Página de diagnóstico SOMENTE LEITURA, sem link no menu.
// Regra auditada: em renovação, issue_date = expiry_date da apólice anterior + 1 dia.
export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Auditoria de vigência das renovações | DuoLife Hub',
  robots: { index: false, follow: false },
};

const LIMITE_LINHAS = 500;

type Linha = {
  cotacao_id: string;
  client_name: string | null;
  policy_number: string | null;
  issue: string | null;
  expiry: string | null;
  prev_exp: string | null;
  esperado_venda: string | null;
  dif_venda: number | null;
  client_data: unknown;
};

// client_data pode chegar como objeto, string JSON, array de strings (gravações antigas com ::jsonb).
function lerClientData(value: unknown, depth = 0): Record<string, unknown> {
  if (depth > 6) return {};
  if (typeof value === 'string') {
    try {
      return value.trim() ? lerClientData(JSON.parse(value), depth + 1) : {};
    } catch {
      return {};
    }
  }
  if (Array.isArray(value)) {
    return value.reduce<Record<string, unknown>>((acc, v) => Object.assign(acc, lerClientData(v, depth + 1)), {});
  }
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function paraIso(raw: unknown): string | null {
  const s = String(raw ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

function br(iso: string | null): string {
  return iso ? iso.split('-').reverse().join('/') : '—';
}

function diasEntre(aIso: string, bIso: string): number {
  return Math.round((Date.parse(aIso + 'T00:00:00Z') - Date.parse(bIso + 'T00:00:00Z')) / 86400000);
}

function Tabela({ linhas }: { linhas: { l: Linha; base: string; esperado: string; dif: number }[] }) {
  if (!linhas.length) return <p className="text-sm text-gray-500">Nenhum caso.</p>;
  return (
    <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
      <table className="w-full text-left text-sm tabular-nums">
        <thead className="bg-gray-50 text-xs uppercase text-gray-500">
          <tr>
            <th className="px-3 py-2">Cliente</th>
            <th className="px-3 py-2">Início gravado</th>
            <th className="px-3 py-2">Fim gravado</th>
            <th className="px-3 py-2">Fim da anterior</th>
            <th className="px-3 py-2">Início esperado</th>
            <th className="px-3 py-2">Diferença</th>
          </tr>
        </thead>
        <tbody>
          {linhas.slice(0, LIMITE_LINHAS).map(({ l, base, esperado, dif }) => (
            <tr key={l.cotacao_id} className="border-t border-gray-100">
              <td className="px-3 py-2">
                <Link className="font-medium text-blue-700 underline" href={`/admin/cotacoes/${l.cotacao_id}`}>
                  {l.client_name || '(sem nome)'}
                </Link>
              </td>
              <td className="px-3 py-2">{br(l.issue)}</td>
              <td className="px-3 py-2">{br(l.expiry)}</td>
              <td className="px-3 py-2">{br(base)}</td>
              <td className="px-3 py-2">{br(esperado)}</td>
              <td className={`px-3 py-2 font-medium ${dif < 0 ? 'text-amber-700' : 'text-red-700'}`}>
                {dif < 0 ? `${-dif} dia(s) antes (sobreposição)` : `${dif} dia(s) depois (lacuna)`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {linhas.length > LIMITE_LINHAS && (
        <p className="px-3 py-2 text-xs text-gray-500">Mostrando {LIMITE_LINHAS} de {linhas.length}.</p>
      )}
    </div>
  );
}

export default async function AuditoriaVigenciaRenovacaoPage() {
  const user = await verifyAdminAuth();
  if (!user) redirect('/login');
  if (!isDevUser(user)) {
    return <p className="p-6 text-sm text-gray-700">Página restrita ao perfil Desenvolvedor.</p>;
  }

  // Transação somente leitura: nada é gravado.
  const rows = (await sql.begin('READ ONLY', async (tx) => tx`
    WITH base AS (
      SELECT
        s.cotacao_id,
        c.client_name,
        s.policy_number,
        s.issue_date,
        s.expiry_date,
        c.is_renewal,
        c.client_data,
        LAG(s.expiry_date) OVER (
          PARTITION BY s.client_id, s.product_id ORDER BY s.issue_date, s.created_at
        ) AS prev_exp
      FROM sales s
      JOIN cotacoes c ON c.id = s.cotacao_id
    )
    SELECT
      cotacao_id, client_name, policy_number,
      to_char(issue_date, 'YYYY-MM-DD')  AS issue,
      to_char(expiry_date, 'YYYY-MM-DD') AS expiry,
      to_char(prev_exp, 'YYYY-MM-DD')    AS prev_exp,
      to_char(prev_exp + 1, 'YYYY-MM-DD') AS esperado_venda,
      (issue_date - (prev_exp + 1))      AS dif_venda,
      client_data
    FROM base
    WHERE is_renewal
    ORDER BY issue_date DESC
  `)) as unknown as Linha[];

  const divergentesComVenda: { l: Linha; base: string; esperado: string; dif: number }[] = [];
  const divergentesPorDeclarado: typeof divergentesComVenda = [];
  let corretas = 0;
  let semBase = 0;

  for (const l of rows) {
    if (l.prev_exp && l.esperado_venda && l.issue && l.dif_venda !== null) {
      const dif = Number(l.dif_venda);
      if (dif === 0) corretas++;
      else divergentesComVenda.push({ l, base: l.prev_exp, esperado: l.esperado_venda, dif });
      continue;
    }
    // Sem venda anterior no sistema: usa o fim da apólice anterior declarado na proposta, se houver.
    const cd = lerClientData(l.client_data);
    const declarado = paraIso(cd.vigenciaAnterior ?? cd.vigencia);
    const esperado = declarado ? addDaysIso(declarado, 1) : null;
    if (!declarado || !esperado || !l.issue) {
      semBase++;
      continue;
    }
    const dif = diasEntre(l.issue, esperado);
    if (dif === 0) corretas++;
    else divergentesPorDeclarado.push({ l, base: declarado, esperado, dif });
  }

  return (
    <div className="space-y-6 p-6">
      <header>
        <h1 className="admin-page-title">Auditoria de vigência das renovações</h1>
        <p className="mt-1 text-sm text-gray-600">
          Somente leitura. Regra: início da renovação = fim da apólice anterior + 1 dia. A apólice anterior é a venda
          anterior do mesmo cliente e produto; sem ela, usa-se o fim declarado na proposta (<code>vigenciaAnterior</code>).
        </p>
      </header>

      <section className="grid gap-3 sm:grid-cols-4">
        {[
          ['Renovações analisadas', rows.length],
          ['Corretas', corretas],
          ['Divergentes', divergentesComVenda.length + divergentesPorDeclarado.length],
          ['Sem base para conferir', semBase],
        ].map(([rotulo, valor]) => (
          <div key={String(rotulo)} className="rounded-xl border border-gray-200 bg-white p-4">
            <p className="text-xs text-gray-500">{rotulo}</p>
            <p className="text-2xl font-bold tabular-nums">{valor}</p>
          </div>
        ))}
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-bold">Divergentes — comparado com a venda anterior ({divergentesComVenda.length})</h2>
        <Tabela linhas={divergentesComVenda} />
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-bold">
          Divergentes — comparado com a vigência anterior declarada na proposta ({divergentesPorDeclarado.length})
        </h2>
        <Tabela linhas={divergentesPorDeclarado} />
      </section>
    </div>
  );
}
