'use client';

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { MoreHorizontal, Plus, UserPlus } from 'lucide-react';
import { formatDate, formatarDocumento } from '@/lib/format';
import { toast } from '@/components/ui/toast';

interface Parceiro {
  id: string;
  razao_social: string;
  nome_fantasia: string | null;
  cnpj: string | null;
  cpf: string | null;
  person_type: string;
  email: string;
  phone: string | null;
  status: string;
  corretora_id: string | null;
  corretora_nome: string | null;
  created_at: string;
}

interface CorretoraOption {
  id: string;
  razao_social: string;
  nome_fantasia: string;
}

const FORM_VAZIO = {
  person_type: 'pj' as 'pj' | 'pf',
  razao_social: '',
  nome_fantasia: '',
  documento: '',
  email: '',
  phone: '',
  city: '',
  state: '',
  status: 'active' as 'active' | 'pending',
  corretora_id: 'corretora_net4life_001',
  director_name: '',
  director_email: '',
};

const STATUS: Record<string, { label: string; selo: string }> = {
  active:    { label: 'Ativo',    selo: 'selo-sucesso' },
  pending:   { label: 'Pendente', selo: 'selo-atencao' },
  suspended: { label: 'Suspenso', selo: 'selo-perigo' },
};

function AdminParceirosInner() {
  const searchParams = useSearchParams();
  const statusFilter = searchParams.get('status') ?? '';

  const [parceiros, setParceiros] = useState<Parceiro[]>([]);
  const [corretoras, setCorretoras] = useState<CorretoraOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState<string | null>(null);
  const [canManageStatus, setCanManageStatus] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(FORM_VAZIO);
  const [saving, setSaving] = useState(false);

  async function load() {
    setLoading(true);
    const qs = statusFilter ? `?status=${statusFilter}` : '';
    try {
      const [resParceiros, resCorretoras] = await Promise.all([
        fetch(`/api/admin/parceiros${qs}`),
        fetch('/api/admin/corretoras'),
      ]);
      const data = await resParceiros.json();
      const dataCorretoras = await resCorretoras.json();
      setParceiros(data.parceiros ?? []);
      setCanManageStatus(Boolean(data.canManageStatus));
      setCorretoras((dataCorretoras.corretoras ?? []).map((c: any) => ({
        id: c.id,
        razao_social: c.razao_social,
        nome_fantasia: c.nome_fantasia,
      })));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, [statusFilter]);

  function setField<K extends keyof typeof FORM_VAZIO>(key: K, value: (typeof FORM_VAZIO)[K]) {
    setForm((atual) => ({ ...atual, [key]: value }));
  }

  async function criarParceiro(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch('/api/admin/parceiros', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const texto = Array.isArray(data.issues) && data.issues.length > 1
          ? data.issues.join(' · ')
          : (data.error || 'Não foi possível cadastrar.');
        toast.error(texto);
        return;
      }
      const textoOk = data.inviteSent
        ? `${data.partner.razao_social} cadastrada. Convite enviado para ${data.director.email}.`
        : `${data.partner.razao_social} cadastrada, mas o convite não saiu. Reenvie na tela do parceiro.`;
      toast.success(textoOk);
      setForm(FORM_VAZIO);
      setShowForm(false);
      await load();
    } finally {
      setSaving(false);
    }
  }

  async function updateStatus(id: string, status: string) {
    const action = status === 'suspended' ? 'suspender' : 'ativar';
    if (!window.confirm(`Deseja ${action} este parceiro?`)) return;

    setUpdating(id);
    try {
      const response = await fetch('/api/admin/parceiros', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parceiro_id: id, status }),
      });
      if (!response.ok) {
        toast.error('Não foi possível atualizar o parceiro. Tente novamente.');
        return;
      }
      toast.success(`Parceiro ${action === 'suspender' ? 'suspenso' : 'ativado'} com sucesso!`);
      await load();
    } finally {
      setUpdating(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <h1 className="admin-page-title">
          Parceiros{statusFilter && `: ${STATUS[statusFilter]?.label ?? statusFilter}`}
        </h1>
        {canManageStatus && (
          <button type="button" onClick={() => setShowForm((v) => !v)} className="act act-primary self-start">
            <Plus size={16} /> {showForm ? 'Fechar' : 'Novo parceiro'}
          </button>
        )}
      </div>

      {showForm && canManageStatus && (
        <form onSubmit={criarParceiro} className="card space-y-5">
          <div>
            <h2 className="text-lg font-black" style={{ color: 'var(--primary)' }}>Cadastrar parceiro</h2>
            <p className="text-sm text-gray-500 mt-1">
              O parceiro e o acesso do diretor nascem juntos. O diretor recebe um convite por e-mail
              e define a própria senha — a DuoLife não digita senha de parceiro.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            {(['pj', 'pf'] as const).map((tipo) => (
              <button
                key={tipo}
                type="button"
                onClick={() => setField('person_type', tipo)}
                className="px-4 py-2 rounded-xl text-xs font-extrabold uppercase tracking-wider transition-all border"
                style={form.person_type === tipo
                  ? { background: '#00252f', color: '#7fa9ae', borderColor: '#00252f' }
                  : { background: 'var(--bg-gray)', color: '#4a6771', borderColor: 'var(--border)' }}
              >
                {tipo === 'pj' ? 'Corretora / PJ' : 'Corretor independente (PF)'}
              </button>
            ))}
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <label className="block md:col-span-2">
              <span className="text-xs font-bold text-gray-600 uppercase tracking-wider">Corretora Mãe Vinculada</span>
              <select
                className="form-input mt-1.5 w-full bg-white text-gray-900 border-gray-200"
                value={form.corretora_id}
                onChange={(e) => setField('corretora_id', e.target.value)}
              >
                {corretoras.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.nome_fantasia || c.razao_social} {c.id === 'corretora_net4life_001' ? '(Matriz #1)' : ''}
                  </option>
                ))}
              </select>
              <span className="text-xs text-gray-500 mt-1 block">
                Corretora à qual este parceiro/corretor pertence. Herda as regras de produto e comissionamento.
              </span>
            </label>
            <label className="block">
              <span className="text-xs font-bold text-gray-600 uppercase tracking-wider">
                {form.person_type === 'pj' ? 'Razão social' : 'Nome completo'}
              </span>
              <input
                className="form-input mt-1.5 w-full"
                required
                value={form.razao_social}
                onChange={(e) => setField('razao_social', e.target.value)}
              />
            </label>

            <label className="block">
              <span className="text-xs font-bold text-gray-600 uppercase tracking-wider">
                {form.person_type === 'pj' ? 'CNPJ' : 'CPF'}
              </span>
              <input
                className="form-input mt-1.5 w-full"
                required
                inputMode="numeric"
                placeholder={form.person_type === 'pj' ? '00.000.000/0000-00' : '000.000.000-00'}
                value={form.documento}
                onChange={(e) => setField('documento', e.target.value)}
              />
            </label>

            {form.person_type === 'pj' && (
              <label className="block">
                <span className="text-xs font-bold text-gray-600 uppercase tracking-wider">Nome fantasia</span>
                <input
                  className="form-input mt-1.5 w-full"
                  value={form.nome_fantasia}
                  onChange={(e) => setField('nome_fantasia', e.target.value)}
                />
              </label>
            )}

            <label className="block">
              <span className="text-xs font-bold text-gray-600 uppercase tracking-wider">E-mail da operação</span>
              <input
                type="email"
                className="form-input mt-1.5 w-full"
                required
                value={form.email}
                onChange={(e) => setField('email', e.target.value)}
              />
            </label>

            <label className="block">
              <span className="text-xs font-bold text-gray-600 uppercase tracking-wider">Telefone</span>
              <input
                className="form-input mt-1.5 w-full"
                required
                value={form.phone}
                onChange={(e) => setField('phone', e.target.value)}
              />
            </label>

            <div className="grid grid-cols-3 gap-3">
              <label className="col-span-2 block">
                <span className="text-xs font-bold text-gray-600 uppercase tracking-wider">Cidade</span>
                <input
                  className="form-input mt-1.5 w-full"
                  value={form.city}
                  onChange={(e) => setField('city', e.target.value)}
                />
              </label>
              <label className="block">
                <span className="text-xs font-bold text-gray-600 uppercase tracking-wider">UF</span>
                <input
                  className="form-input mt-1.5 w-full"
                  maxLength={2}
                  value={form.state}
                  onChange={(e) => setField('state', e.target.value.toUpperCase())}
                />
              </label>
            </div>
          </div>

          <div className="border-t pt-5" style={{ borderColor: 'var(--border)' }}>
            <h3 className="text-sm font-black flex items-center gap-2" style={{ color: 'var(--primary)' }}>
              <UserPlus size={15} /> Diretor responsável
            </h3>
            <p className="text-xs text-gray-500 mt-1 mb-4">
              É a conta que comanda a operação: enxerga tudo do parceiro e cria a própria equipe.
              {form.person_type === 'pf' && ' No corretor independente, é ele mesmo.'}
            </p>
            <div className="grid gap-4 md:grid-cols-2">
              <label className="block">
                <span className="text-xs font-bold text-gray-600 uppercase tracking-wider">Nome do diretor</span>
                <input
                  className="form-input mt-1.5 w-full"
                  required
                  value={form.director_name}
                  onChange={(e) => setField('director_name', e.target.value)}
                />
              </label>
              <label className="block">
                <span className="text-xs font-bold text-gray-600 uppercase tracking-wider">E-mail de acesso</span>
                <input
                  type="email"
                  className="form-input mt-1.5 w-full"
                  required
                  value={form.director_email}
                  onChange={(e) => setField('director_email', e.target.value)}
                />
              </label>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 border-t pt-5" style={{ borderColor: 'var(--border)' }}>
            <label className="inline-flex items-center gap-2 text-sm font-semibold text-gray-700">
              <input
                type="checkbox"
                checked={form.status === 'active'}
                onChange={(e) => setField('status', e.target.checked ? 'active' : 'pending')}
              />
              Liberar acesso imediatamente
            </label>
            <span className="text-xs text-gray-400">Sem isso, o parceiro nasce pendente e não consegue entrar.</span>
            <button type="submit" disabled={saving} className="btn-primary ml-auto disabled:opacity-50">
              {saving ? 'Cadastrando...' : 'Cadastrar e convidar diretor'}
            </button>
          </div>
        </form>
      )}

      <div className="bg-white rounded-[0.875rem] border border-gray-200">
        {loading ? (
          <div className="p-8 text-center text-gray-500">Carregando...</div>
        ) : parceiros.length === 0 ? (
          <div className="p-8 text-center text-gray-500">Nenhum parceiro encontrado.</div>
        ) : (
          <table className="table-cards w-full text-left text-sm">
            <thead className="border-b border-gray-200 text-xs text-gray-600">
              <tr>
                <th className="px-4 py-3 font-medium">Parceiro</th>
                <th className="px-4 py-3 font-medium">Corretora</th>
                <th className="px-4 py-3 font-medium">Contato</th>
                <th className="px-4 py-3 font-medium">Situação</th>
                <th className="px-4 py-3 font-medium">Cadastro</th>
                <th className="px-4 py-3"><span className="sr-only">Ações</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {parceiros.map((p) => {
                const s = STATUS[p.status] ?? { label: p.status, selo: 'selo-neutro' };
                const documento = formatarDocumento(p);
                const fantasia = p.nome_fantasia && p.nome_fantasia !== p.razao_social ? p.nome_fantasia : '';
                const ativar = canManageStatus && p.status !== 'active';
                const suspender = canManageStatus && p.status !== 'suspended';
                return (
                  <tr key={p.id} className="hover:bg-gray-50">
                    <td data-label="Parceiro" className="px-4 py-3">
                      <Link href={`/admin/parceiros/${p.id}`} className="block font-medium text-gray-900 hover:underline break-words">
                        {p.razao_social}
                      </Link>
                      <span className="block text-xs text-gray-500 tabular-nums">
                        {[fantasia, documento].filter(Boolean).join(' · ')}
                      </span>
                    </td>
                    <td data-label="Corretora" className="px-4 py-3">
                      {p.corretora_id ? (
                        <Link href={`/admin/corretoras/${p.corretora_id}`} className="text-[var(--primary)] hover:underline">
                          {p.corretora_nome || 'NET4Life'}
                        </Link>
                      ) : (
                        'NET4Life'
                      )}
                    </td>
                    <td data-label="Contato" className="px-4 py-3">
                      <div>
                        <span className="block break-all">{p.email}</span>
                        {p.phone && <span className="block text-xs text-gray-500 tabular-nums">{p.phone}</span>}
                      </div>
                    </td>
                    <td data-label="Situação" className="px-4 py-3">
                      <span className={`selo ${s.selo}`}>{s.label}</span>
                    </td>
                    <td data-label="Cadastro" className="px-4 py-3 whitespace-nowrap tabular-nums">{formatDate(p.created_at)}</td>
                    <td data-label="" className="px-4 py-3 whitespace-nowrap text-right">
                      <div className="flex items-center justify-end gap-1">
                      {/* Um botão com o próximo passo; o resto fica em "mais" */}
                      {ativar && p.status === 'pending' ? (
                        <button type="button" onClick={() => updateStatus(p.id, 'active')} disabled={updating === p.id} className="act act-sm act-primary">
                          Ativar
                        </button>
                      ) : (
                        <Link href={`/admin/parceiros/${p.id}`} className="act act-sm act-secondary">Gerenciar</Link>
                      )}
                      {(ativar || suspender) && (
                        <details className="mais">
                          <summary className="act act-sm act-link" aria-label={`Mais ações de ${p.razao_social}`}><MoreHorizontal size={18} /></summary>
                          <div className="mais-itens">
                            {ativar && p.status !== 'pending' && (
                              <button type="button" onClick={() => updateStatus(p.id, 'active')} disabled={updating === p.id}>Ativar</button>
                            )}
                            {p.status === 'pending' && <Link href={`/admin/parceiros/${p.id}`}>Gerenciar</Link>}
                            {suspender && (
                              <button type="button" className="item-perigo" onClick={() => updateStatus(p.id, 'suspended')} disabled={updating === p.id}>Suspender</button>
                            )}
                          </div>
                        </details>
                      )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export default function AdminParceiros() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-gray-400">Carregando...</div>}>
      <AdminParceirosInner />
    </Suspense>
  );
}
