'use client';

import { useCallback, useEffect, useMemo, useState, use } from 'react';
import Link from 'next/link';
import { VoltarLink } from '@/components/common/VoltarLink';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Save, Plus, Trash2, CheckCircle2, Copy, Table2, Pencil, X, ChevronDown } from 'lucide-react';
import { toast } from '@/components/ui/toast';
import { computePrice, type PartyMethod } from '@/lib/price-engine';

type Method = Exclude<PartyMethod, 'fixed_amount'>;
type Party = { code: string; label: string; method: Method; payeeKind: string };
const slug = (n: string) => n.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 26) || 'plano';
// código interno do plano: mantém o existente; plano novo recebe o nome em minúsculas, sem repetir dentro do grupo
const planCodes = (plans: Plan[]) => {
  const used = new Set(plans.filter((p) => p.code.trim()).map((p) => `${p.groupCode}|${p.code.trim()}`));
  return plans.map((p) => {
    if (p.code.trim()) return { ...p, code: p.code.trim() };
    const base = slug(p.name); let c = base, n = 2;
    while (used.has(`${p.groupCode}|${c}`)) c = `${base}_${n++}`;
    used.add(`${p.groupCode}|${c}`);
    return { ...p, code: c };
  });
};
type Plan = { code: string; groupCode: string; name: string; coverage: number | null; deductible: number | null; listPrice: number | null; maxInstallments: number | null };
type Tier = { discountPct: number | null; r1: Record<string, number | null>; r5: Record<string, number | null> };
type Promo = { id: string; name: string; active: boolean; startsAt: string | null; endsAt: string | null; installments: number[] };
type Version = { id: string; version: number; name: string; status: 'draft' | 'published' | 'archived' };
type Edit = {
  id: string; version: number; status: Version['status']; name: string; iofPct: number | null; interestPct: number | null;
  interestParty: string | null; maxInstallments: number | null; sourceRef: string | null; hasFixedAmounts: boolean;
  parties: Party[]; plans: Plan[]; tiers: Tier[]; useAlt: boolean; altFrom: number;
  interestFrom: number; allowed: number[];
};

const brl = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const r4 = (n: number) => Math.round(n * 10000) / 10000;
const STATUS: Record<Version['status'], { t: string; c: string }> = {
  draft: { t: 'Rascunho', c: 'selo-atencao' }, published: { t: 'Publicada', c: 'selo-sucesso' }, archived: { t: 'Arquivada', c: 'selo-neutro' },
};
const METHODS: { v: Method; t: string }[] = [
  { v: 'pct_of_price', t: '% da parcela cobrada' }, { v: 'pct_of_net', t: '% do valor líquido (sem IOF)' }, { v: 'residual', t: 'O que sobra (resto)' },
];
const inputCls = 'w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm font-semibold text-gray-900 focus:border-[var(--brand-sage)] focus:ring-2 focus:ring-[var(--brand-sage)]/20 focus:outline-none disabled:border-transparent disabled:bg-transparent disabled:px-0 disabled:py-1 disabled:h-auto disabled:leading-6 disabled:text-gray-900 disabled:opacity-100 disabled:cursor-default';
const selectCls = `${inputCls} appearance-none pr-9 sel-chev disabled:-ml-1 max-[1199px]:disabled:[text-align-last:right]`;
const pillSel = 'appearance-none bg-transparent font-extrabold text-gray-900 focus:!outline-none focus-visible:!outline-none focus-visible:shadow-none cursor-pointer py-2.5 pl-1 pr-9 min-h-[40px]';
function Pill({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center bg-gray-50 border border-gray-200 hover:border-[var(--brand-sage)] focus-within:border-[var(--brand-sage)] focus-within:ring-2 focus-within:ring-[var(--brand-sage)]/20 rounded-xl pl-3 text-xs transition-colors">
      <span className="mr-1 font-extrabold text-[var(--primary)] text-xs uppercase">{label}:</span>
      <span className="relative inline-flex items-center">{children}<ChevronDown aria-hidden className="pointer-events-none absolute right-3 h-4 w-4 text-[var(--primary)]" /></span>
    </div>
  );
}
const PROMO_STATUS: Record<'ativa' | 'inativa' | 'agendada' | 'encerrada', { t: string; c: string }> = {
  ativa: { t: 'Ativa', c: 'selo-sucesso' }, inativa: { t: 'Inativa', c: 'selo-neutro' }, agendada: { t: 'Agendada', c: 'selo-info' }, encerrada: { t: 'Encerrada', c: 'selo-neutro' },
};
// Ativa/Inativa/Agendada/Encerrada a partir do liga/desliga e das datas
function promoStatus(p: Promo, now = Date.now()): keyof typeof PROMO_STATUS {
  if (p.endsAt && new Date(p.endsAt).getTime() <= now) return 'encerrada';
  if (!p.active) return 'inativa';
  if (p.startsAt && new Date(p.startsAt).getTime() > now) return 'agendada';
  return 'ativa';
}
const fmtDate = (v: string | null) => (v ? new Date(v).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—');
const labelCls = 'block text-xs font-semibold text-gray-700 uppercase mb-1';

function Num({ value, onChange, disabled, step = 0.01, min = 0, max, label, suffix }: {
  value: number | null; onChange: (v: number | null) => void; disabled?: boolean; step?: number; min?: number; max?: number; label: string; suffix?: string;
}) {
  if (disabled) return <span className="text-sm font-semibold text-gray-900 tabular-nums">{value === null ? '—' : `${String(value).replace('.', ',')}${suffix ?? ''}`}</span>;
  const input = (
    <input type="number" inputMode="decimal" aria-label={label} className={suffix ? `${inputCls} pr-8` : inputCls} step={step} min={min} max={max} disabled={disabled}
      value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))} />
  );
  if (!suffix) return input;
  return <div className="relative">{input}<span aria-hidden className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-gray-500">{suffix}</span></div>;
}

// Valor em reais com máscara: digita só números e o campo mostra sempre R$ 1.200,00
function Money({ value, onChange, disabled, label }: { value: number | null; onChange: (v: number | null) => void; disabled?: boolean; label: string }) {
  if (disabled) return <span className="font-semibold text-gray-900 tabular-nums">{value === null ? '—' : brl(value)}</span>;
  return (
    <input type="text" inputMode="numeric" aria-label={label} className={`${inputCls} min-w-[9.5rem] px-3`} disabled={disabled} placeholder="R$ 0,00"
      value={value === null ? '' : brl(value)}
      onChange={(e) => { const d = e.target.value.replace(/\D/g, ''); onChange(d === '' ? null : Number(d) / 100); }} />
  );
}

function fromApi(t: any): Edit {
  const partyCodes: string[] = t.parties.map((p: any) => p.code);
  const alt = t.tiers.some((x: any) => x.rates.some((r: any) => r.from > 1));
  const altFrom = alt ? Math.min(...t.tiers.flatMap((x: any) => x.rates.filter((r: any) => r.from > 1).map((r: any) => r.from))) : 5;
  return {
    id: t.id, version: t.version, status: t.status, name: t.name, iofPct: r4(t.iofRate * 100), interestPct: r4(t.interestMonth * 100),
    interestParty: t.interestParty, maxInstallments: t.maxInstallments, sourceRef: t.sourceRef, hasFixedAmounts: t.hasFixedAmounts,
    parties: t.parties, useAlt: alt, altFrom,
    interestFrom: t.interestFromInstallments ?? 2,
    allowed: [...(t.allowedInstallments ?? Array.from({ length: t.maxInstallments ?? 6 }, (_, i) => i + 1))].sort((a: number, b: number) => a - b),
    plans: t.plans.map((p: any) => ({ ...p, groupCode: p.groupCode ?? '' })),
    tiers: t.tiers.map((x: any) => {
      const mk = (from: number) => Object.fromEntries(partyCodes.map((c) => {
        const r = x.rates.find((q: any) => q.party === c && q.from === from);
        return [c, r ? r4(r.rate * 100) : null];
      }));
      return { discountPct: x.discountPct, r1: mk(1), r5: alt ? mk(altFrom) : Object.fromEntries(partyCodes.map((c) => [c, null])) };
    }),
  };
}

export default function TabelaDePrecosPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: productId } = use(params);
  const router = useRouter();
  const [view, setView] = useState<'grade' | 'comb' | 'config'>('grade');
  const [cmp, setCmp] = useState({ plan: -1, metric: 'installment', noInterest: false, group: '' });
  const [sh, setSh] = useState({ tier: 0, n: 1, noInterest: false, group: '' });
  const [loading, setLoading] = useState(true);
  const [notReady, setNotReady] = useState(false);
  const [product, setProduct] = useState<{ name: string; code: string } | null>(null);
  const [versions, setVersions] = useState<Version[]>([]);
  const [t, setT] = useState<Edit | null>(null);
  const [dirty, setDirty] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [groupFilter, setGroupFilter] = useState('');
  const [sim, setSim] = useState({ plan: 0, tier: 0, n: 1, noInterest: false });
  const [promos, setPromos] = useState<Promo[]>([]);
  const [promoForm, setPromoForm] = useState({ name: '', startsAt: '', endsAt: '' });
  const [promoBusy, setPromoBusy] = useState(false);

  const loadPromos = useCallback(async () => {
    try {
      const res = await fetch(`/api/admin/produtos/${encodeURIComponent(productId)}/promocoes`);
      const d = await res.json();
      if (d.notReady) { setPromos([]); return; }
      if (!res.ok) { toast.error(d.error || 'Erro ao carregar as promoções'); return; }
      setPromos(d.promocoes);
    } catch { toast.error('Erro de conexão ao carregar as promoções'); }
  }, [productId]);
  useEffect(() => { loadPromos(); }, [loadPromos]);

  async function promoCall(method: 'POST' | 'PATCH', body: object, okMsg: string): Promise<boolean> {
    setPromoBusy(true);
    try {
      const res = await fetch(`/api/admin/produtos/${encodeURIComponent(productId)}/promocoes`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const d = await res.json();
      if (!res.ok) { toast.error(d.error || 'Não foi possível concluir'); return false; }
      toast.success(okMsg); await loadPromos(); return true;
    } catch { toast.error('Erro de conexão'); return false; } finally { setPromoBusy(false); }
  }
  async function createPromo() {
    const toIso = (v: string) => (v ? new Date(v).toISOString() : undefined);
    const ok = await promoCall('POST', { name: promoForm.name, startsAt: toIso(promoForm.startsAt), endsAt: toIso(promoForm.endsAt) }, 'Promoção criada (inativa)');
    if (ok) setPromoForm({ name: '', startsAt: '', endsAt: '' });
  }
  async function togglePromo(p: Promo) {
    const turnOn = !p.active;
    if (!window.confirm(turnOn ? 'Todas as vendas passam a ser cobradas no 6x sem juros enquanto a promoção estiver ativa.' : 'A promoção será desligada e as vendas voltam a ter juros no 6x.')) return;
    await promoCall('PATCH', { id: p.id, active: turnOn }, turnOn ? 'Promoção ativada' : 'Promoção desativada');
  }

  const load = useCallback(async (version?: number) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/produtos/${encodeURIComponent(productId)}/tabela-de-precos${version ? `?version=${version}` : ''}`);
      const d = await res.json();
      if (d.notReady) { setNotReady(true); return; }
      if (!res.ok) { toast.error(d.error || 'Erro ao carregar'); return; }
      setProduct(d.product); setVersions(d.versions);
      setT(d.table ? fromApi(d.table) : null); setDirty(false); setEditing(false);
    } catch { toast.error('Erro de conexão ao carregar a tabela'); } finally { setLoading(false); }
  }, [productId]);
  useEffect(() => { load(); }, [load]);

  const isDraft = t?.status === 'draft' && !t.hasFixedAmounts;
  const editable = isDraft && editing;
  const upd = (patch: Partial<Edit>) => { setT((c) => (c ? { ...c, ...patch } : c)); setDirty(true); };
  const groups = useMemo(() => [...new Set((t?.plans ?? []).map((p) => p.groupCode).filter(Boolean))], [t]);
  const pctParties = (t?.parties ?? []).filter((p) => p.method !== 'residual');
  const residual = (t?.parties ?? []).find((p) => p.method === 'residual');

  async function post(body: object, okMsg: string) {
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/produtos/${encodeURIComponent(productId)}/tabela-de-precos`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const d = await res.json();
      if (!res.ok) { toast.error(d.error || 'Não foi possível concluir'); return false; }
      toast.success(okMsg); await load(d.version); return true;
    } finally { setBusy(false); }
  }

  async function save(): Promise<boolean> {
    if (!t) return false;
    const bad = t.plans.findIndex((p) => !p.name.trim() || !p.coverage || !p.listPrice);
    if (bad >= 0) { toast.error(`Plano ${bad + 1}: preencha código, nome, cobertura e valor de tabela`); return false; }
    if (t.tiers.some((x) => x.discountPct === null)) { toast.error('Preencha o desconto de todas as faixas'); return false; }
    setBusy(true);
    try {
      const body = {
        tableId: t.id, name: t.name, iofRate: r4((t.iofPct ?? 0) / 100), interestMonth: r4((t.interestPct ?? 0) / 100),
        interestParty: t.interestParty, maxInstallments: t.maxInstallments ?? 6,
        interestFromInstallments: t.interestFrom, allowedInstallments: t.allowed,
        parties: t.parties,
        plans: planCodes(t.plans).map((p) => ({ code: p.code, groupCode: p.groupCode.trim() || null, name: p.name.trim(), coverage: p.coverage, deductible: p.deductible, listPrice: p.listPrice, maxInstallments: p.maxInstallments })),
        tiers: t.tiers.map((x) => ({
          discountPct: x.discountPct,
          rates: [
            ...pctParties.map((p) => ({ party: p.code, from: 1, rate: r4((x.r1[p.code] ?? 0) / 100) })),
            ...(t.useAlt ? pctParties.map((p) => ({ party: p.code, from: t.altFrom, rate: r4((x.r5[p.code] ?? 0) / 100) })) : []),
          ],
        })),
      };
      const res = await fetch(`/api/admin/produtos/${encodeURIComponent(productId)}/tabela-de-precos`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const d = await res.json();
      if (!res.ok) { toast.error(d.error || (d.details ? d.details.join('; ') : 'Erro ao salvar')); return false; }
      toast.success('Rascunho salvo'); await load(t.version); return true;
    } finally { setBusy(false); }
  }

  async function activateEdit() {
    if (!t) return;
    if (isDraft) { setEditing(true); return; }
    if (!window.confirm(`A versão ${t.version} está ${t.status === 'published' ? 'publicada' : 'arquivada'} e não pode ser alterada. Criar uma nova versão (rascunho) a partir dela para editar?`)) return;
    if (await post({ action: 'new_draft', fromTableId: t.id }, 'Nova versão criada em rascunho')) setEditing(true);
  }
  function cancelEdit() {
    if (dirty && !window.confirm('Descartar as alterações não salvas?')) return;
    if (t) load(t.version);
  }

  async function publish() {
    if (!t) return;
    if (dirty && !(await save())) return;
    if (!window.confirm(`Publicar a versão ${t.version}? Depois de publicada ela não pode mais ser editada (só criando nova versão).`)) return;
    await post({ action: 'publish', tableId: t.id }, 'Tabela publicada');
  }

  // ---- simulador (mesmo motor src/lib/price-engine.ts)
  const simPlans = t?.plans.filter((p) => p.listPrice) ?? [];
  const simResult = useMemo(() => {
    if (!t) return null;
    const plan = simPlans[Math.min(sim.plan, simPlans.length - 1)]; const tier = t.tiers[Math.min(sim.tier, t.tiers.length - 1)];
    if (!plan || !tier || tier.discountPct === null) return null;
    try {
      const rates = pctParties.flatMap((p) => [
        { party: p.code, fromInstallments: 1, rate: (tier.r1[p.code] ?? 0) / 100 },
        ...(t.useAlt ? [{ party: p.code, fromInstallments: t.altFrom, rate: (tier.r5[p.code] ?? 0) / 100 }] : []),
      ]);
      return computePrice({
        listPrice: plan.listPrice!, discountPct: tier.discountPct, installments: sim.n, iofRate: (t.iofPct ?? 0) / 100,
        interestMonth: sim.noInterest ? 0 : (t.interestPct ?? 0) / 100, interestFromInstallments: t.interestFrom,
        maxInstallments: plan.maxInstallments ?? t.maxInstallments ?? undefined, allowedInstallments: t.allowed,
        parties: t.parties.map((p) => ({ code: p.code, method: p.method })), rates,
      });
    } catch (e) { return (e as Error).message; }
  }, [t, sim, simPlans, pctParties]);

  if (loading && !t && !notReady) return <div className="p-8 text-sm text-gray-500">Carregando tabela de preços…</div>;

  const hero = (
    <section className="admin-hero-card flex-row items-center justify-between">
      <div>
        <span className="admin-eyebrow">TABELA DE PREÇOS E DISTRIBUIÇÃO</span>
        <h1 className="admin-page-title">{product?.name ?? 'Produto'}</h1>
        <p className="admin-page-copy">Valores dos planos, descontos e como cada negociação é dividida entre seguradora, corretor, estipulante e ADM.</p>
      </div>
      <VoltarLink href={`/admin/produtos/${productId}`} className="act act-secondary">
        <ArrowLeft className="h-4 w-4 text-[var(--brand-sage)]" /><span>Voltar ao Produto</span>
      </VoltarLink>
    </section>
  );

  if (notReady) return (
    <div className="space-y-6">{hero}
      <div className="rounded-2xl border border-amber-300 bg-amber-50 p-6 text-sm text-amber-900">
        <b>A estrutura de tabelas de preço ainda não foi aplicada no banco.</b> A migração 039 está em rascunho (<code>db/drafts</code>) e só será aplicada depois da sua aprovação.
      </div>
    </div>
  );

  if (!t) return (
    <div className="space-y-6">{hero}
      <div className="bg-white rounded-2xl border border-gray-200/80 p-8 text-center space-y-3">
        <Table2 className="h-8 w-8 mx-auto text-[var(--brand-sage)]" />
        <h2 className="text-base font-extrabold text-gray-900">Este produto ainda não tem tabela de preços</h2>
        <p className="text-sm text-gray-500">Crie a tabela com os beneficiários padrão e as faixas 0, 10, 20, 30 e 40%, depois cadastre os planos e percentuais.</p>
        <button className="act act-primary" disabled={busy} onClick={() => post({ action: 'new_blank' }, 'Tabela criada em rascunho')}><Plus className="h-4 w-4" />Criar tabela em branco</button>
      </div>
    </div>
  );

  const shTier = t.tiers[Math.min(sh.tier, t.tiers.length - 1)];
  const shKind: 'r1' | 'r5' = t.useAlt && sh.n >= t.altFrom ? 'r5' : 'r1';
  const gridRates = shTier ? pctParties.flatMap((p) => [
    { party: p.code, fromInstallments: 1, rate: (shTier.r1[p.code] ?? 0) / 100 },
    ...(t.useAlt ? [{ party: p.code, fromInstallments: t.altFrom, rate: (shTier.r5[p.code] ?? 0) / 100 }] : []),
  ]) : [];
  const calcRow = (p: Plan) => {
    if (!p.listPrice || !shTier || shTier.discountPct === null) return null;
    if (p.maxInstallments && sh.n > p.maxInstallments) return 'max' as const;
    try {
      return computePrice({ listPrice: p.listPrice, discountPct: shTier.discountPct, installments: sh.n, iofRate: (t.iofPct ?? 0) / 100,
        interestMonth: sh.noInterest ? 0 : (t.interestPct ?? 0) / 100, interestFromInstallments: t.interestFrom,
        maxInstallments: p.maxInstallments ?? t.maxInstallments ?? undefined, allowedInstallments: t.allowed,
        parties: t.parties.map((q) => ({ code: q.code, method: q.method })), rates: gridRates });
    } catch { return null; }
  };
  const cmpPlans = t.plans.filter((p) => p.listPrice && (!cmp.group || p.groupCode === cmp.group));
  const cmpIdx = cmp.plan < 0 ? Math.max(cmpPlans.findIndex((p) => (p.maxInstallments ?? 99) > 1), 0) : Math.min(cmp.plan, Math.max(cmpPlans.length - 1, 0));
  const cmpPlan = cmpPlans[cmpIdx];
  const cmpCols = t.allowed.filter((n) => !cmpPlan?.maxInstallments || n <= cmpPlan.maxInstallments);
  const cmpCell = (tier: Tier, n: number) => {
    if (!cmpPlan || tier.discountPct === null) return null;
    try {
      const rates = pctParties.flatMap((p) => [
        { party: p.code, fromInstallments: 1, rate: (tier.r1[p.code] ?? 0) / 100 },
        ...(t.useAlt ? [{ party: p.code, fromInstallments: t.altFrom, rate: (tier.r5[p.code] ?? 0) / 100 }] : []),
      ]);
      return computePrice({ listPrice: cmpPlan.listPrice!, discountPct: tier.discountPct, installments: n, iofRate: (t.iofPct ?? 0) / 100,
        interestMonth: cmp.noInterest ? 0 : (t.interestPct ?? 0) / 100, interestFromInstallments: t.interestFrom,
        maxInstallments: cmpPlan.maxInstallments ?? t.maxInstallments ?? undefined, allowedInstallments: t.allowed,
        parties: t.parties.map((q) => ({ code: q.code, method: q.method })), rates });
    } catch { return null; }
  };
  const showParc = sh.n > 1;
  const extraCols = 1 + (showParc ? 1 : 0) + t.parties.length;
  const gridPlans = t.plans.map((p, i) => ({ p, i })).filter(({ p }) => !sh.group || p.groupCode === sh.group);
  const visiblePlans = t.plans.map((p, i) => ({ p, i })).filter(({ p }) => !groupFilter || p.groupCode === groupFilter);
  const setPlan = (i: number, patch: Partial<Plan>) => upd({ plans: t.plans.map((p, k) => (k === i ? { ...p, ...patch } : p)) });
  const setParty = (i: number, patch: Partial<Party>) => upd({ parties: t.parties.map((p, k) => (k === i ? { ...p, ...patch } : p)) });
  const setRate = (ti: number, kind: 'r1' | 'r5', code: string, v: number | null) =>
    upd({ tiers: t.tiers.map((x, k) => (k === ti ? { ...x, [kind]: { ...x[kind], [code]: v } } : x)) });
  const sumPct = (x: Tier, kind: 'r1' | 'r5') => pctParties.reduce((a, p) => a + (x[kind][p.code] ?? 0), 0);

  const rateTable = (kind: 'r1' | 'r5', title: string, sub: string) => (
    <div className="space-y-2">
      <div><h3 className="text-sm font-semibold text-gray-900">{title}</h3><p className="text-xs text-gray-500 font-medium mt-0.5">{sub}</p></div>
      <div className="overflow-x-auto rounded-xl border border-slate-200/80">
        <table className="table-cards w-full text-left border-collapse">
          <thead><tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold uppercase tracking-wider text-slate-500">
            <th className="px-4 py-3">Desconto (%)</th>
            {pctParties.map((p) => <th key={p.code} className="px-4 py-3">{p.label} (%)</th>)}
            <th className="px-4 py-3">{residual?.label ?? 'Resto'} (%)</th>
            {kind === 'r1' && editable && <th className="px-4 py-3 text-right">Ação</th>}
          </tr></thead>
          <tbody className="divide-y divide-gray-100 text-xs">
            {t.tiers.map((x, ti) => {
              const rest = 100 - sumPct(x, kind);
              return (
                <tr key={ti}>
                  <td data-label="Desconto (%)" className={`px-4 py-3 w-32${editable ? '' : ' max-[1199px]:[&_span]:!text-base max-[1199px]:[&_b]:text-base'}`}>
                    {kind === 'r1' ? <Num suffix="%" label="Desconto da faixa" value={x.discountPct} max={40} disabled={!editable} onChange={(v) => upd({ tiers: t.tiers.map((y, k) => (k === ti ? { ...y, discountPct: v } : y)) })} /> : <b>{x.discountPct ?? '—'}%</b>}
                  </td>
                  {pctParties.map((p) => (
                    <td key={p.code} data-label={`${p.label} (%)`} className="px-4 py-3 w-36"><Num suffix="%" label={`${p.label} na faixa ${x.discountPct}%`} max={100} value={x[kind][p.code] ?? null} disabled={!editable} onChange={(v) => setRate(ti, kind, p.code, v)} /></td>
                  ))}
                  <td data-label={`${residual?.label ?? 'Resto'} (%)`} className={`px-4 py-3 font-semibold ${rest < 0 ? 'text-red-600' : 'text-gray-900'}`}>{rest.toFixed(2)}%{rest < 0 && ' — passou de 100%'}</td>
                  {kind === 'r1' && editable && (
                    <td className="px-4 py-3 text-right"><button className="act act-danger act-sm" disabled={t.tiers.length <= 1} title="Remover faixa" onClick={() => upd({ tiers: t.tiers.filter((_, k) => k !== ti) })} aria-label={`Remover faixa ${x.discountPct}%`}><Trash2 className="h-3.5 w-3.5" /><span className="min-[1200px]:hidden">Remover faixa</span></button></td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );

  return (
    <div className={`tp ${editable ? 'tp-edit ' : ''}space-y-6`}>
      <style>{`.sel-chev{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='9' viewBox='0 0 12 8'%3E%3Cpath d='M1 1l5 5 5-5' fill='none' stroke='%23334155' stroke-width='2' stroke-linecap='round'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right .75rem center}.sel-chev:disabled{background-image:none;padding-right:0}@media(max-width:1199px){.tp table.table-cards tr{background:transparent;border:0;border-top:1px solid var(--border);border-radius:0;margin:0;padding:1rem 0}.tp table.table-cards tbody tr:first-child{border-top:0;padding-top:.25rem}.tp .overflow-x-auto{border:0;border-radius:0}.tp-edit table.table-cards td:has(input,select,.act){display:flex !important;flex-direction:column;align-items:stretch;gap:.25rem;text-align:left !important;padding:.375rem 0 !important}.tp-edit table.table-cards td:has(input,select,.act)::before{display:block !important;margin:0;font-size:.75rem;font-weight:600}.tp-edit table.table-cards td:has(input,select,.act) > *{justify-self:stretch;width:100%}.tp-edit table.table-cards td:has(input,select,.act) select{text-align-last:left}.tp-edit table.table-cards td:has(.act){padding-top:.75rem !important}.tp-edit table.table-cards td:has(.act) .act{justify-content:center}}`}</style>
      {hero}

      {/* Métricas */}
      <section className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className={`admin-metric-card ${t.status === 'published' ? 'tone-success' : 'tone-warning'}`}><div className="admin-metric-label">Versão</div><div className="admin-metric-value">v{t.version}</div><div className="admin-metric-hint">{STATUS[t.status].t.toLowerCase()}</div></div>
        <div className="admin-metric-card hidden sm:block"><div className="admin-metric-label">Planos</div><div className="admin-metric-value">{t.plans.length}</div><div className="admin-metric-hint">valores de tabela</div></div>
        <div className="admin-metric-card hidden sm:block"><div className="admin-metric-label">Faixas de desconto</div><div className="admin-metric-value">{t.tiers.length}</div><div className="admin-metric-hint">{t.tiers.length ? `${Math.min(...t.tiers.map((x) => x.discountPct ?? 0))}% a ${Math.max(...t.tiers.map((x) => x.discountPct ?? 0))}%` : '—'}</div></div>
        <div className="admin-metric-card"><div className="admin-metric-label">Parcelamento</div><div className="admin-metric-value">até {t.maxInstallments ?? 6}x</div><div className="admin-metric-hint">{(t.interestPct ?? 0) > 0 ? `juros ${String(t.interestPct).replace('.', ',')}% a.m.` : 'sem juros'}</div></div>
      </section>

      {/* Versão e ações */}
      <section className="bg-white rounded-2xl border border-gray-200/80 p-5 shadow-xs space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center gap-4 justify-between">
        <div className="flex items-center gap-3 flex-wrap min-w-0">
          <Pill label="Versão">
            <select aria-label="Versão da tabela" className={pillSel} value={t.version} onChange={(e) => { if (!dirty || window.confirm('Há alterações não salvas. Descartar?')) load(Number(e.target.value)); }}>
              {versions.map((v) => <option key={v.id} value={v.version}>v{v.version} — {STATUS[v.status].t}</option>)}
            </select>
          </Pill>
          {editing && <span className="selo selo-info">Modo edição</span>}
          {dirty && <span className="selo selo-atencao">Alterações não salvas</span>}
        </div>
        <div className="grid grid-cols-2 gap-2 lg:flex lg:flex-nowrap lg:shrink-0 [&_.act]:!whitespace-nowrap [&_.act]:!px-3">
          <button className="act act-secondary" disabled={busy || dirty} title={dirty ? 'Salve antes de copiar' : 'Copia esta versão como um novo rascunho'} onClick={() => post({ action: 'new_draft', fromTableId: t.id }, 'Nova versão criada em rascunho')}><Copy className="h-4 w-4" />Nova versão</button>
          {!editing && !t.hasFixedAmounts && <button className="act act-primary" disabled={busy} onClick={activateEdit}><Pencil className="h-4 w-4" />Ativar edição</button>}
          {editable && <button className={`act ${dirty ? 'act-primary' : 'act-secondary'}`} disabled={busy || !dirty} onClick={save}><Save className="h-4 w-4" />{busy ? 'Salvando…' : 'Salvar rascunho'}</button>}
          {editable && <button className="act act-warn" disabled={busy} onClick={publish}><CheckCircle2 className="h-4 w-4" />Publicar</button>}
          {editable && <button className="act act-secondary" disabled={busy} onClick={cancelEdit}><X className="h-4 w-4" />{dirty ? 'Descartar e sair' : 'Sair da edição'}</button>}
        </div>
        </div>
        {!editing && (
          <p className="border-t border-gray-100 pt-3 text-xs text-gray-500 font-medium">
          {t.hasFixedAmounts ? 'Esta tabela usa valor fixo por plano e ainda não é editável por esta tela.' : isDraft ? 'Somente leitura. Clique em “Ativar edição” para alterar valores e percentuais deste rascunho.' : 'Versão publicada não pode ser alterada. “Ativar edição” cria uma nova versão (rascunho) a partir desta para você editar.'}
          </p>
        )}
      </section>


      {/* Promoções */}
      <section className="bg-white rounded-2xl border border-gray-200/80 p-6 shadow-xs space-y-4">
        <div><h2 className="text-base font-extrabold text-gray-900">Promoções</h2>
          <p className="text-xs text-gray-500 font-medium mt-0.5">Promoção “6x sem juros”: enquanto estiver ativa, vale para todas as vendas, diretas e de vendedores. Ela não altera os valores da tabela.</p></div>
        {promos.length === 0 ? <p className="text-sm text-gray-500">Nenhuma promoção cadastrada.</p> : (
          <div className="overflow-x-auto rounded-xl border border-slate-200/80">
            <table className="table-cards w-full text-left border-collapse">
              <thead><tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold uppercase tracking-wider text-slate-500">
                <th className="px-4 py-3">Nome</th><th className="px-4 py-3">Situação</th><th className="px-4 py-3">Início</th><th className="px-4 py-3">Término</th><th className="px-4 py-3 text-right">Ação</th>
              </tr></thead>
              <tbody className="divide-y divide-gray-100 text-xs">
                {promos.map((p) => {
                  const st = promoStatus(p);
                  return (
                    <tr key={p.id}>
                      <td data-label="Nome" className="px-4 py-3 font-semibold"><span className="card-title min-[1200px]:!text-xs min-[1200px]:!font-semibold">{p.name}</span></td>
                      <td data-label="Situação" className="px-4 py-3"><span className={`selo ${PROMO_STATUS[st].c}`}>{PROMO_STATUS[st].t}</span></td>
                      <td data-label="Início" className="px-4 py-3 tabular-nums">{fmtDate(p.startsAt)}</td>
                      <td data-label="Término" className="px-4 py-3 tabular-nums">{fmtDate(p.endsAt)}</td>
                      <td className="px-4 py-3 text-right">
                        <button className={`act ${p.active ? 'act-secondary' : 'act-primary'} act-sm`} disabled={promoBusy} onClick={() => togglePromo(p)}>{p.active ? 'Desativar' : 'Ativar'}</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="rounded-xl border border-gray-200/80 bg-gray-50/60 p-4 space-y-3">
          <h3 className="text-sm font-semibold text-gray-900">Nova promoção (6x sem juros)</h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div><label className={labelCls} htmlFor="promo-nome">Nome</label><input id="promo-nome" className={inputCls} maxLength={120} value={promoForm.name} onChange={(e) => setPromoForm({ ...promoForm, name: e.target.value })} /></div>
            <div><label className={labelCls} htmlFor="promo-inicio">Início (opcional)</label><input id="promo-inicio" type="datetime-local" className={inputCls} value={promoForm.startsAt} onChange={(e) => setPromoForm({ ...promoForm, startsAt: e.target.value })} /></div>
            <div><label className={labelCls} htmlFor="promo-fim">Término (opcional)</label><input id="promo-fim" type="datetime-local" className={inputCls} value={promoForm.endsAt} onChange={(e) => setPromoForm({ ...promoForm, endsAt: e.target.value })} /></div>
          </div>
          <button className="act act-secondary act-sm" disabled={promoBusy || !promoForm.name.trim()} onClick={createPromo}><Plus className="h-3.5 w-3.5" />Criar promoção</button>
          <p className="text-xs text-gray-500 font-medium">A promoção nasce inativa. Use “Ativar” para ligá-la.</p>
        </div>
      </section>


      {/* Abas */}
      <div className="grid grid-cols-3 gap-2" role="tablist">
        {([['grade', 'Tabela', 'Preço e distribuição por plano'], ['comb', 'Combinações', 'Desconto × parcelas'], ['config', 'Configuração', 'Beneficiários, faixas e parâmetros']] as const).map(([k, a, b]) => (
          <button key={k} role="tab" type="button" title={b} aria-selected={view === k} onClick={() => setView(k)}
            className={`px-1 sm:px-3 py-2 rounded-xl border text-center flex items-center justify-center cursor-pointer transition-all ${view === k ? 'bg-[var(--primary)] text-white border-[var(--primary)] shadow-xs' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100/80'}`}>
            <span className="text-xs sm:text-sm font-semibold">{a}</span>
          </button>
        ))}
      </div>

      {view === 'grade' && (
        <section className="bg-white rounded-2xl border border-gray-200/80 p-6 shadow-xs space-y-5">
          <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
            <div className="min-w-0 lg:max-w-sm">
            <h2 className="text-base font-extrabold text-gray-900">Tabela de preços e distribuição</h2>
            <p className="text-xs text-gray-500 font-medium mt-0.5">Igual à planilha: escolha a faixa de desconto e as parcelas. Edite o valor de tabela de cada plano e os percentuais; a distribuição em reais é recalculada na hora.</p>
            </div>
            <div className="flex items-center gap-2 flex-wrap lg:justify-end">
            <Pill label="Desconto"><select aria-label="Desconto (faixa)" className={pillSel} value={sh.tier} onChange={(e) => setSh({ ...sh, tier: Number(e.target.value) })}>{t.tiers.map((x, i) => <option key={i} value={i}>{x.discountPct ?? '?'}%{x.discountPct === 0 ? ' (tabela comercial)' : ''}</option>)}</select></Pill>
            <Pill label="Parcelas"><select aria-label="Parcelas" className={pillSel} value={sh.n} onChange={(e) => setSh({ ...sh, n: Number(e.target.value) })}>{t.allowed.map((n) => <option key={n} value={n}>{n === 1 ? 'À vista' : `${n}x`}</option>)}</select></Pill>
            {(t.interestPct ?? 0) > 0 && <Pill label="Juros"><select aria-label="Juros" className={pillSel} value={sh.noInterest ? '0' : '1'} onChange={(e) => setSh({ ...sh, noInterest: e.target.value === '0' })}><option value="1">Da tabela ({String(t.interestPct).replace('.', ',')}% a.m.)</option><option value="0">Sem juros (promoção)</option></select></Pill>}
            {groups.length > 0 && <Pill label="Grupo"><select aria-label="Grupo" className={pillSel} value={sh.group} onChange={(e) => setSh({ ...sh, group: e.target.value })}><option value="">Todos</option>{groups.map((g) => <option key={g} value={g}>{g}</option>)}</select></Pill>}
            </div>
          </div>

          {shTier && editable && (
            <div className="rounded-xl border border-gray-200/80 bg-gray-50/60 p-4 space-y-3">
              <div><h3 className="text-sm font-semibold text-gray-900">Percentuais desta faixa ({shTier.discountPct}%) em {sh.n === 1 ? 'à vista' : `${sh.n}x`}</h3>
                <p className="text-xs text-gray-500 font-medium mt-0.5">{shKind === 'r5' ? `Percentuais de ${t.altFrom}x em diante.` : t.useAlt ? `Percentuais de à vista até ${t.altFrom - 1}x.` : 'Valem para todas as parcelas.'} Valores em % da parcela cobrada.</p></div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {pctParties.map((p) => (
                  <div key={p.code}><label className={labelCls}>{p.label} (%)</label>
                    <Num suffix="%" label={`${p.label} na faixa ${shTier.discountPct}%`} max={100} value={shTier[shKind][p.code] ?? null} disabled={!editable} onChange={(v) => setRate(Math.min(sh.tier, t.tiers.length - 1), shKind, p.code, v)} /></div>
                ))}
                <div><label className={labelCls}>{residual?.label ?? 'Resto'} (%)</label>
                  <div className={`px-0 py-2.5 text-sm font-semibold tabular-nums ${sumPct(shTier, shKind) > 100 ? 'text-red-600' : 'text-gray-900'}`}>{(100 - sumPct(shTier, shKind)).toFixed(2).replace('.', ',')}%</div></div>
              </div>
            </div>
          )}

          {t.plans.length === 0 ? <p className="text-sm text-gray-500 py-4">Nenhum plano cadastrado. Use “Adicionar plano”.</p> : (
            <div className="overflow-x-auto rounded-xl border border-slate-200/80">
              <table className="table-cards w-full text-left border-collapse">
                <thead><tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold uppercase tracking-wider text-slate-500">
                  {groups.length > 0 && <th className="px-3 py-3">Grupo</th>}<th className="px-3 py-3">Plano</th><th className="px-3 py-3">Cobertura</th><th className="px-3 py-3">Valor de tabela</th>
                  <th className="px-3 py-3">Preço à vista</th>{showParc && <th className="px-3 py-3">{`Parcela (${sh.n}x)`}</th>}
                  {t.parties.map((q) => <th key={q.code} className="px-3 py-3">{q.label}</th>)}{editable && <th className="px-3 py-3 text-right">Ação</th>}
                </tr></thead>
                <tbody className="divide-y divide-gray-100 text-xs tabular-nums">
                  {gridPlans.map(({ p, i }) => {
                    const r = calcRow(p);
                    return (
                      <tr key={i}>
                        {groups.length > 0 && <td data-label="Grupo" className="px-3 py-3 font-semibold">{p.groupCode || '—'}</td>}
                        <td data-label="Plano" className="px-3 py-3 font-semibold min-w-[120px]"><span className="card-title min-[1200px]:!text-xs min-[1200px]:!font-semibold">{editable && !p.name ? <input className={inputCls} aria-label="Nome do plano" value={p.name} onChange={(e) => setPlan(i, { name: e.target.value, code: p.code || e.target.value })} /> : (p.name || p.code)}</span></td>
                        <td data-label="Cobertura" className="px-3 py-3">{p.coverage ? brl(p.coverage) : <Money label="Cobertura" value={p.coverage} disabled={!editable} onChange={(v) => setPlan(i, { coverage: v })} />}</td>
                        <td data-label="Valor de tabela" className="px-3 py-3 min-w-[10.5rem]"><Money label={`Valor de tabela de ${p.name || p.code}`} value={p.listPrice} disabled={!editable} onChange={(v) => setPlan(i, { listPrice: v })} /></td>
                        {r === 'max' ? <td data-label="Parcelamento" className="px-3 py-3 text-gray-500" colSpan={extraCols}>Este plano não permite {sh.n}x (máx. {p.maxInstallments}x)</td>
                          : r ? (<>
                            <td data-label="Preço à vista" className="px-3 py-3 font-semibold">{brl(r.price)}</td>
                            {showParc && <td data-label={`Parcela (${sh.n}x)`} className="px-3 py-3 font-semibold">{brl(r.installmentValue)}</td>}
                            {t.parties.map((q) => <td key={q.code} data-label={q.label} className="px-3 py-3"><span className="block">{brl(r.distributionPerInstallment[q.code])}</span><span className="block text-[11px] font-semibold text-[var(--brand-sage)]">{((r.distributionPerInstallment[q.code] / r.installmentValue) * 100).toFixed(2).replace('.', ',')}%</span></td>)}
                          </>) : <td data-label="Cálculo" className="px-3 py-3 text-gray-500" colSpan={extraCols}>Preencha o valor de tabela e os percentuais</td>}
                        {editable && <td className="px-3 py-3 text-right"><button className="act act-danger act-sm" aria-label={`Remover plano ${p.name || p.code}`} title={`Remover plano ${p.name || p.code}`} onClick={() => upd({ plans: t.plans.filter((_, k) => k !== i) })}><Trash2 className="h-3.5 w-3.5" /><span className="min-[1200px]:hidden">Remover plano</span></button></td>}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {editable && <button className="act act-secondary act-sm" onClick={() => upd({ plans: [...t.plans, { code: '', groupCode: sh.group, name: '', coverage: null, deductible: null, listPrice: null, maxInstallments: null }] })}><Plus className="h-3.5 w-3.5" />Adicionar plano</button>}
          {sh.n > 1 && <p className="text-xs text-gray-500 font-medium mt-0.5">Valores em reais são <b>por parcela</b>. Total cobrado = parcela × {sh.n}.</p>}
        </section>
      )}

      {view === 'comb' && (
        <section className="bg-white rounded-2xl border border-gray-200/80 p-6 shadow-xs space-y-5">
          <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
            <div className="min-w-0 lg:max-w-sm">
            <h2 className="text-base font-extrabold text-gray-900">Como fica em cada desconto e em cada parcelamento</h2>
            <p className="text-xs text-gray-500 font-medium mt-0.5">Escolha o plano e o que quer ver. Cada linha é uma faixa de desconto e cada coluna é a quantidade de parcelas.</p>
            </div>
            <div className="flex items-center gap-2 flex-wrap lg:justify-end">
            {groups.length > 0 && <Pill label="Grupo"><select aria-label="Grupo" className={pillSel} value={cmp.group} onChange={(e) => setCmp({ ...cmp, group: e.target.value, plan: -1 })}><option value="">Todos</option>{groups.map((g) => <option key={g} value={g}>{g}</option>)}</select></Pill>}
            <Pill label="Plano"><select aria-label="Plano" className={pillSel} value={cmpIdx} onChange={(e) => setCmp({ ...cmp, plan: Number(e.target.value) })}>{cmpPlans.map((p, i) => <option key={i} value={i}>{p.groupCode ? `${p.groupCode} · ` : ''}{p.name || p.code} — {brl(p.listPrice!)}</option>)}</select></Pill>
            <Pill label="Mostrar"><select aria-label="Mostrar" className={pillSel} value={cmp.metric} onChange={(e) => setCmp({ ...cmp, metric: e.target.value })}>
              <option value="installment">Valor da parcela</option><option value="total">Total cobrado</option>
              {t.parties.map((q) => <option key={q.code} value={q.code}>{q.label} (por parcela)</option>)}</select></Pill>
            {(t.interestPct ?? 0) > 0 && <Pill label="Juros"><select aria-label="Juros" className={pillSel} value={cmp.noInterest ? '0' : '1'} onChange={(e) => setCmp({ ...cmp, noInterest: e.target.value === '0' })}><option value="1">Da tabela ({String(t.interestPct).replace('.', ',')}% a.m.)</option><option value="0">Sem juros (promoção)</option></select></Pill>}
            </div>
          </div>
          {!cmpPlan ? <p className="text-sm text-gray-500 py-4">Cadastre ao menos um plano com valor de tabela.</p> : (
            <div className="overflow-x-auto rounded-xl border border-slate-200/80">
              <table className="table-cards w-full text-left border-collapse">
                <thead><tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold uppercase tracking-wider text-slate-500">
                  <th className="px-4 py-3">Desconto</th>
                  {cmpCols.map((n) => <th key={n} className="px-4 py-3">{n === 1 ? 'À vista' : `${n}x`}</th>)}
                </tr></thead>
                <tbody className="divide-y divide-gray-100 text-xs tabular-nums">
                  {t.tiers.map((x, ti) => {
                    return (
                      <tr key={ti} className={x.discountPct === 0 ? 'bg-slate-50/60' : ''}>
                        <td data-label="Desconto" className="px-4 py-3 font-semibold"><span className="card-title min-[1200px]:!text-xs min-[1200px]:!font-semibold">{x.discountPct ?? '?'}%{x.discountPct === 0 && <span className="ml-1.5 text-xs font-medium text-gray-500">tabela comercial</span>}</span></td>
                                                {cmpCols.map((n) => {
                          const r = cmpCell(x, n);
                          if (!r) return <td key={n} data-label={n === 1 ? 'À vista' : `${n}x`} className="px-4 py-3 text-gray-400">—</td>;
                          const isParty = cmp.metric !== 'installment' && cmp.metric !== 'total';
                          const main = cmp.metric === 'installment' ? r.installmentValue : cmp.metric === 'total' ? r.total : r.distributionPerInstallment[cmp.metric];
                          return (
                            <td key={n} data-label={n === 1 ? 'À vista' : `${n}x`} className="px-4 py-3">
                              <span className="block font-semibold text-gray-900">{brl(main)}</span>
                              {isParty && <span className="block text-[11px] font-semibold text-[var(--brand-sage)]">{((main / r.installmentValue) * 100).toFixed(2).replace('.', ',')}%</span>}
                              {cmp.metric === 'installment' && n > 1 && <span className="block text-[11px] text-gray-500">total {brl(r.total)}</span>}
                              {cmp.metric === 'total' && n > 1 && <span className="block text-[11px] text-gray-500">{n} × {brl(r.installmentValue)}</span>}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="text-xs text-gray-500 font-medium mt-0.5">Valores recalculados com os percentuais e o juros desta tabela. “Por parcela” é o que cada parte recebe em cada parcela paga.</p>
        </section>
      )}

      {view === 'config' && (<>
      {/* Parâmetros */}
      <section className="bg-white rounded-2xl border border-gray-200/80 p-6 shadow-xs space-y-4">
        <h2 className="text-base font-extrabold text-gray-900">Parâmetros da tabela</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="sm:col-span-2"><label className={labelCls}>Nome da tabela</label><input className={inputCls} disabled={!editable} value={t.name} onChange={(e) => upd({ name: e.target.value })} /></div>
          <div><label className={labelCls}>IOF (%)</label><Num suffix="%" label="IOF" value={t.iofPct} max={100} disabled={!editable} onChange={(v) => upd({ iofPct: v })} /></div>
          <div><label className={labelCls}>Máx. de parcelas</label><Num label="Máximo de parcelas" step={1} min={1} max={12} value={t.maxInstallments} disabled={!editable} onChange={(v) => upd({ maxInstallments: v, allowed: v === null ? t.allowed : t.allowed.filter((n) => n <= v) })} /></div>
          <div className="sm:col-span-2">
            <label className={labelCls}>Parcelamentos oferecidos</label>
            <div className="flex flex-wrap gap-2 px-1 py-1.5">
              {Array.from({ length: t.maxInstallments ?? 6 }, (_, i) => i + 1).map((n) => (
                <label key={n} className="inline-flex items-center gap-1.5 text-sm font-semibold text-gray-900">
                  <input type="checkbox" className="h-4 w-4" disabled={!editable} checked={t.allowed.includes(n)}
                    onChange={(e) => upd({ allowed: (e.target.checked ? [...t.allowed, n] : t.allowed.filter((x) => x !== n)).sort((a, b) => a - b) })} />
                  {n === 1 ? 'À vista' : `${n}x`}
                </label>
              ))}
            </div>
          </div>
          <div><label className={labelCls}>Juros ao mês (%)</label><Num suffix="%" label="Juros ao mês" max={20} value={t.interestPct} disabled={!editable} onChange={(v) => upd({ interestPct: v })} /></div>
          <div><label className={labelCls}>Juros a partir de (parcelas)</label><Num label="Juros a partir de quantas parcelas" step={1} min={2} max={12} value={t.interestFrom} disabled={!editable || !(t.interestPct && t.interestPct > 0)} onChange={(v) => upd({ interestFrom: v ?? 2, ...(t.useAlt ? { altFrom: v ?? 2 } : {}) })} /></div>
          <div>
            <label className={labelCls}>Quem recebe o juros</label>
            <select className={selectCls} disabled={!editable || !(t.interestPct && t.interestPct > 0)} value={t.interestParty ?? ''} onChange={(e) => upd({ interestParty: e.target.value || null })}>
              <option value="">— selecione —</option>{t.parties.map((p) => <option key={p.code} value={p.code}>{p.label}</option>)}
            </select>
          </div>
          <div className="sm:col-span-2"><label className={labelCls}>Fonte dos valores</label><div className="text-xs text-gray-600 px-1 py-2 break-words">{t.sourceRef || '—'}</div></div>
        </div>
        <p className="text-xs text-gray-500 font-medium mt-0.5">Campanha “sem juros” não se faz aqui: é uma promoção, para não alterar os valores da tabela.</p>
      </section>

      {/* Beneficiários */}
      <section className="bg-white rounded-2xl border border-gray-200/80 p-6 shadow-xs space-y-4">
        <div className="flex items-center justify-between gap-3"><div>
          <h2 className="text-base font-extrabold text-gray-900">Quem recebe em cada negociação</h2>
          <p className="text-xs text-gray-500 font-medium mt-0.5">Exatamente um beneficiário deve ser o “resto” (ADM): ele recebe o que sobra e fecha a soma em 100%.</p></div>
          {editable && <button className="act act-secondary act-sm" onClick={() => upd({ parties: [...t.parties, { code: `parte_${t.parties.length + 1}`, label: 'Novo beneficiário', method: 'pct_of_price', payeeKind: 'external' }], tiers: t.tiers.map((x) => ({ ...x, r1: { ...x.r1, [`parte_${t.parties.length + 1}`]: 0 }, r5: { ...x.r5, [`parte_${t.parties.length + 1}`]: 0 } })) })}><Plus className="h-3.5 w-3.5" />Adicionar beneficiário</button>}
        </div>
        <div className="overflow-x-auto rounded-xl border border-slate-200/80">
          <table className="table-cards w-full text-left border-collapse">
            <thead><tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold uppercase tracking-wider text-slate-500"><th className="px-4 py-3">Nome</th><th className="px-4 py-3">Como é calculado</th>{editable && <th className="px-4 py-3 text-right">Ação</th>}</tr></thead>
            <tbody className="divide-y divide-gray-100 text-xs">
              {t.parties.map((p, i) => (
                <tr key={p.code}>
                  <td data-label="Nome" className="px-4 py-3"><input className={`${inputCls} max-[1199px]:disabled:!text-base max-[1199px]:disabled:!font-bold`} aria-label="Nome do beneficiário" disabled={!editable} value={p.label} onChange={(e) => setParty(i, { label: e.target.value })} /></td>
                  <td data-label="Cálculo" className="px-4 py-3"><select className={selectCls} aria-label="Como é calculado" disabled={!editable} value={p.method} onChange={(e) => setParty(i, { method: e.target.value as Method })}>{METHODS.map((m) => <option key={m.v} value={m.v}>{m.t}</option>)}</select></td>
                  {editable && <td className="px-4 py-3 text-right"><button className="act act-danger act-sm" disabled={t.parties.length <= 2} aria-label={`Remover ${p.label}`} title={`Remover ${p.label}`} onClick={() => upd({ parties: t.parties.filter((_, k) => k !== i), interestParty: t.interestParty === p.code ? null : t.interestParty })}><Trash2 className="h-3.5 w-3.5" /><span className="min-[1200px]:hidden">Remover beneficiário</span></button></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Faixas e percentuais */}
      <section className="bg-white rounded-2xl border border-gray-200/80 p-6 shadow-xs space-y-5">
        <div className="flex items-center justify-between gap-3"><div>
          <h2 className="text-base font-extrabold text-gray-900">Faixas de desconto e percentuais de distribuição</h2>
          <p className="text-xs text-gray-500 font-medium mt-0.5">Percentuais da <b>parcela cobrada</b>, por faixa de desconto (máx. 40%).</p></div>
          {editable && <button className="act act-secondary act-sm" onClick={() => upd({ tiers: [...t.tiers, { discountPct: null, r1: Object.fromEntries(pctParties.map((p) => [p.code, 0])), r5: Object.fromEntries(pctParties.map((p) => [p.code, 0])) }] })}><Plus className="h-3.5 w-3.5" />Adicionar faixa</button>}
        </div>
        {rateTable('r1', t.useAlt ? `À vista até ${t.altFrom - 1}x` : 'Todas as parcelas', 'Percentual que cada beneficiário recebe de cada parcela.')}
        <label className="flex items-center gap-2 text-sm font-semibold text-gray-800">
          <input type="checkbox" className="h-4 w-4" disabled={!editable} checked={t.useAlt} onChange={(e) => upd({ useAlt: e.target.checked, tiers: t.tiers.map((x) => ({ ...x, r5: e.target.checked ? { ...x.r1 } : x.r5 })) })} />
          Usar percentuais diferentes para parcelamentos longos (ex.: com juros)
        </label>
        {t.useAlt && (<>
          <div className="max-w-[220px]"><label className={labelCls}>A partir de quantas parcelas</label><Num label="A partir de quantas parcelas" step={1} min={2} max={12} value={t.altFrom} disabled={!editable} onChange={(v) => upd({ altFrom: v ?? 5, ...(t.interestPct && t.interestPct > 0 ? { interestFrom: v ?? 5 } : {}) })} /></div>
          {rateTable('r5', `${t.altFrom}x em diante`, 'Percentuais próprios para estas parcelas.')}
        </>)}
      </section>

      {/* Planos */}
      <section className="bg-white rounded-2xl border border-gray-200/80 p-6 shadow-xs space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3"><div>
          <h2 className="text-base font-extrabold text-gray-900">Planos e valores de tabela ({t.plans.length})</h2>
          <p className="text-xs text-gray-500 font-medium mt-0.5">O valor de tabela é o preço à vista sem desconto. Se a tabela tem juros, ele já o inclui.</p></div>
          <div className="flex gap-2">
            {groups.length > 0 && <select className={`${selectCls} !w-auto`} aria-label="Filtrar por grupo" value={groupFilter} onChange={(e) => setGroupFilter(e.target.value)}><option value="">Todos os grupos</option>{groups.map((g) => <option key={g} value={g}>{g}</option>)}</select>}
            {editable && <button className="act act-secondary act-sm" onClick={() => upd({ plans: [...t.plans, { code: '', groupCode: groupFilter, name: '', coverage: null, deductible: null, listPrice: null, maxInstallments: null }] })}><Plus className="h-3.5 w-3.5" />Adicionar plano</button>}
          </div>
        </div>
        {t.plans.length === 0 ? <p className="text-sm text-gray-500 py-4">Nenhum plano cadastrado. Use “Adicionar plano”.</p> : (
          <div className="overflow-x-auto rounded-xl border border-slate-200/80">
            <table className="table-cards w-full text-left border-collapse">
              <thead><tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold uppercase tracking-wider text-slate-500">
                {groups.length > 0 && <th className="px-3 py-3">Grupo</th>}<th className="px-3 py-3">Nome</th><th className="px-3 py-3">Cobertura</th><th className="px-3 py-3">Franquia</th><th className="px-3 py-3">Valor de tabela</th><th className="px-3 py-3">Máx. parcelas</th>{editable && <th className="px-3 py-3 text-right">Ação</th>}
              </tr></thead>
              <tbody className="divide-y divide-gray-100 text-xs">
                {visiblePlans.map(({ p, i }) => (
                  <tr key={i}>
                    {groups.length > 0 && <td data-label="Grupo" className="px-3 py-3 w-24"><input className={inputCls} aria-label="Grupo" disabled={!editable} value={p.groupCode} onChange={(e) => setPlan(i, { groupCode: e.target.value })} /></td>}
                    <td data-label="Nome" className="px-3 py-3 min-w-[150px]"><input className={`${inputCls} max-[1199px]:disabled:!text-base max-[1199px]:disabled:!font-bold`} aria-label="Nome do plano" disabled={!editable} value={p.name} onChange={(e) => setPlan(i, { name: e.target.value })} /></td>
                    <td data-label="Cobertura" className="px-3 py-3 w-36"><Money label="Cobertura" value={p.coverage} disabled={!editable} onChange={(v) => setPlan(i, { coverage: v })} /></td>
                    <td data-label="Franquia" className="px-3 py-3 w-32"><Money label="Franquia" value={p.deductible} disabled={!editable} onChange={(v) => setPlan(i, { deductible: v })} /></td>
                    <td data-label="Valor de tabela" className="px-3 py-3 min-w-[10.5rem]"><Money label="Valor de tabela" value={p.listPrice} disabled={!editable} onChange={(v) => setPlan(i, { listPrice: v })} /></td>
                    <td data-label="Máx. parcelas" className="px-3 py-3 w-28"><Num label="Máximo de parcelas do plano" step={1} min={1} max={12} value={p.maxInstallments} disabled={!editable} onChange={(v) => setPlan(i, { maxInstallments: v })} /></td>
                    {editable && <td className="px-3 py-3 text-right"><button className="act act-danger act-sm" aria-label={`Remover plano ${p.name || p.code}`} title={`Remover plano ${p.name || p.code}`} onClick={() => upd({ plans: t.plans.filter((_, k) => k !== i) })}><Trash2 className="h-3.5 w-3.5" /><span className="min-[1200px]:hidden">Remover plano</span></button></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Simulador */}
      <section className="bg-white rounded-2xl border border-gray-200/80 p-6 shadow-xs space-y-4">
        <div><h2 className="text-base font-extrabold text-gray-900">Simular uma negociação</h2><p className="text-xs text-gray-500 font-medium mt-0.5">Usa os valores desta tela, mesmo os ainda não salvos.</p></div>
        {simPlans.length === 0 ? <p className="text-sm text-gray-500">Cadastre ao menos um plano com valor para simular.</p> : (<>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div><label className={labelCls}>Plano</label><select className={selectCls} value={sim.plan} onChange={(e) => setSim({ ...sim, plan: Number(e.target.value) })}>{simPlans.map((p, i) => <option key={i} value={i}>{p.groupCode ? `${p.groupCode} · ` : ''}{p.name || p.code} — {brl(p.listPrice!)}</option>)}</select></div>
            <div><label className={labelCls}>Desconto</label><select className={selectCls} value={sim.tier} onChange={(e) => setSim({ ...sim, tier: Number(e.target.value) })}>{t.tiers.map((x, i) => <option key={i} value={i}>{x.discountPct ?? '?'}%</option>)}</select></div>
            <div><label className={labelCls}>Parcelas</label><select className={selectCls} value={sim.n} onChange={(e) => setSim({ ...sim, n: Number(e.target.value) })}>{t.allowed.map((n) => <option key={n} value={n}>{n === 1 ? 'À vista' : `${n}x`}</option>)}</select></div>
            {(t.interestPct ?? 0) > 0 && <div><label className={labelCls}>Juros</label><select className={selectCls} value={sim.noInterest ? '0' : '1'} onChange={(e) => setSim({ ...sim, noInterest: e.target.value === '0' })}><option value="1">Da tabela ({t.interestPct}% a.m.)</option><option value="0">Sem juros (promoção)</option></select></div>}
          </div>
          {typeof simResult === 'string' ? <p className="text-sm text-red-600" role="alert">{simResult}</p> : simResult && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div className="admin-metric-card"><div className="admin-metric-label">Preço à vista</div><div className="admin-metric-value">{brl(simResult.price)}</div></div>
                <div className="admin-metric-card"><div className="admin-metric-label">Parcela</div><div className="admin-metric-value">{sim.n === 1 ? '—' : `${sim.n} × ${brl(simResult.installmentValue)}`}</div></div>
                <div className="admin-metric-card"><div className="admin-metric-label">Total cobrado</div><div className="admin-metric-value">{brl(simResult.total)}</div></div>
              </div>
              <div className="overflow-x-auto rounded-xl border border-slate-200/80"><table className="table-cards w-full text-left border-collapse">
                <thead><tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold uppercase tracking-wider text-slate-500"><th className="px-4 py-3">Quem recebe</th><th className="px-4 py-3">%</th><th className="px-4 py-3">Por parcela</th><th className="px-4 py-3">No total</th></tr></thead>
                <tbody className="divide-y divide-gray-100 text-xs">{t.parties.map((p) => (
                  <tr key={p.code}><td data-label="Quem recebe" className="px-4 py-3 font-semibold">{p.label}</td>
                    <td data-label="%" className="px-4 py-3">{((simResult.distributionPerInstallment[p.code] / simResult.installmentValue) * 100).toFixed(2)}%</td>
                    <td data-label="Por parcela" className="px-4 py-3">{brl(simResult.distributionPerInstallment[p.code])}</td>
                    <td data-label="No total" className="px-4 py-3">{brl(simResult.distributionTotal[p.code])}</td></tr>))}
                </tbody></table></div>
            </div>
          )}
        </>)}
      </section>
      </>)}
    </div>
  );
}
