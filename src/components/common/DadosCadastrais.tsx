/** Ficha do cliente: dados de cadastro, cada um com rótulo. Campo vazio não aparece. */
export function DadosCadastrais({ campos }: { campos: [rotulo: string, valor: string | null | undefined | false][] }) {
  return (
    <section className="rounded-[0.875rem] border border-[var(--border)] bg-white p-5" aria-label="Dados cadastrais">
      <h2 className="card-title mb-3">Dados cadastrais</h2>
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 xl:grid-cols-4">
        {campos.filter(([, valor]) => valor).map(([rotulo, valor]) => (
          <div key={rotulo} className="min-w-0">
            <dt className="text-xs text-[var(--text-secondary)]">{rotulo}</dt>
            <dd className="text-sm font-medium text-[var(--text)] tabular-nums [overflow-wrap:anywhere]">{valor}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
