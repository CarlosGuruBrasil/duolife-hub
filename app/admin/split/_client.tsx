'use client';

import { useCallback, useEffect, useState } from 'react';
import { Split, Loader2, CheckCircle2, AlertTriangle } from 'lucide-react';
import { toast } from '@/components/ui/toast';
import {
  destinationKindLabel,
  walletStatusBadge,
  readinessMessage,
  tableStatusLabel,
  reviewReasonLabel,
  formatBRL,
} from '@/lib/split/ui-helpers';

type Json = Record<string, any>;
const card = 'rounded-2xl border border-gray-200 bg-white p-6 space-y-4 shadow-xs';
const btn = 'btn-outline text-xs px-3 py-1.5 min-h-[44px] sm:min-h-[36px]';
const btnPrimary = 'btn-primary text-xs px-4 py-2 min-h-[44px] sm:min-h-[36px]';
const input = 'rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-gray-900 focus:outline-none focus:ring-2 focus:ring-[var(--brand-sage)] focus:border-transparent disabled:opacity-60';

async function api(url: string, method = 'GET', body?: unknown): Promise<Json> {
  const res = await fetch(url, {
    method,
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err: any = new Error(data.error || 'Falha na operação');
    err.issues = data.issues;
    throw err;
  }
  return data;
}
const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Falha na operação');

export function SplitAdminView({ canManage }: { canManage: boolean }) {
  return (
    <div className="space-y-6 pb-12">
      <div className="flex items-center gap-2 border-b border-gray-200 pb-5">
        <span className="p-2 rounded-xl bg-[var(--accent-soft)] text-[var(--primary)] border border-[var(--brand-sage)]/30"><Split size={20} /></span>
        <div>
          <h1 className="admin-page-title text-gray-900">Split de pagamentos</h1>
          <p className="text-sm text-gray-500">Repasse automático no Asaas, por produto e por tabela de preços. Desligado, nada muda nas cobranças.</p>
        </div>
      </div>
      {!canManage && <p className="text-sm text-amber-700">Você pode consultar, mas só administradores alteram o split.</p>}
      <GeralSection canManage={canManage} />
      <CarteirasSection canManage={canManage} />
      <ProdutosSection canManage={canManage} />
      <SimuladorSection />
      <RevisaoSection canManage={canManage} />
      <SemCarteiraSection />
    </div>
  );
}

/** Interruptor liga/desliga com janela de confirmação antes de aplicar. */
function ConfirmSwitch({ checked, disabled, label, hint, onConfirm, confirmTitle, confirmText }: {
  checked: boolean; disabled?: boolean; label: string; hint?: string;
  onConfirm: () => Promise<void> | void; confirmTitle: string; confirmText: string;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const go = async () => { setBusy(true); try { await onConfirm(); } finally { setBusy(false); setOpen(false); } };
  return (
    <>
      <div className="flex items-center gap-3">
        <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
          onClick={() => setOpen(true)}
          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${checked ? 'bg-[var(--brand-sage)]' : 'bg-gray-300'}`}>
          <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-5' : 'translate-x-0.5'}`} />
        </button>
        <div className="text-sm">
          <span className="font-medium text-gray-900">{label}</span>
          <span className={`ml-2 text-xs font-semibold ${checked ? 'text-[var(--primary)]' : 'text-gray-500'}`}>{checked ? 'LIGADO' : 'DESLIGADO'}</span>
          {hint && <p className="text-xs text-gray-500">{hint}</p>}
        </div>
      </div>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md space-y-3 rounded-xl bg-white p-5 shadow-xl">
            <h3 className="text-base font-semibold text-gray-900">{confirmTitle}</h3>
            <p className="text-sm text-gray-700">{confirmText}</p>
            <div className="flex justify-end gap-2">
              <button className={btn} disabled={busy} onClick={() => setOpen(false)}>Cancelar</button>
              <button className={btnPrimary} disabled={busy} onClick={go}>{busy ? 'Aplicando…' : 'Confirmar'}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function GeralSection({ canManage }: { canManage: boolean }) {
  const [cfg, setCfg] = useState<Json | null>(null);
  const load = useCallback(async () => {
    try {
      const c = await api('/api/admin/split/config');
      setCfg(c);
    } catch (e) { fail(e); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const save = async (patch: Json) => {
    try { await api('/api/admin/split/config', 'PUT', patch); toast.success('Salvo.'); await load(); } catch (e) { fail(e); }
  };
  if (!cfg) return <div className={card}><Loader2 className="animate-spin" size={16} /></div>;
  return (
    <section className={card}>
      <h2 className="admin-section-title">1. Chave geral</h2>
      <ConfirmSwitch
        checked={cfg.split_enabled === 'true'} disabled={!canManage}
        label="Split de pagamentos"
        hint="Chave geral. Cada tabela de preços ainda precisa estar ligada para o split valer."
        confirmTitle={cfg.split_enabled === 'true' ? 'Desligar o split?' : 'Ligar o split?'}
        confirmText={cfg.split_enabled === 'true'
          ? 'Novas cobranças deixam de ser divididas e passam a cair inteiras na conta da Duolife. Cobranças já emitidas não mudam.'
          : 'A chave geral passa a valer. Só as tabelas de preços que também estiverem ligadas terão split nas novas cobranças.'}
        onConfirm={() => save({ split_enabled: String(cfg.split_enabled !== 'true') })}
      />
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" disabled={!canManage} checked={cfg.split_obrigatorio === 'true'}
          onChange={(e) => save({ split_obrigatorio: String(e.target.checked) })} />
        Exigir carteira para vender
      </label>
      <p className="text-xs text-gray-500 -mt-1">
        Ligado: corretora ou parceiro sem walletId não consegue vender produto com split. Desligado: a venda sai normal, sem repasse, e vai para a Revisão.
      </p>
      <div className="rounded-lg bg-gray-50 p-3 text-sm text-gray-700 space-y-1">
        <p className="font-medium text-gray-900">Como o Asaas cobra a taxa</p>
        <p>
          A taxa de cada cobrança (boleto, Pix ou cartão) é descontada da conta da Duolife, que emitiu a cobrança.
          Quem recebe repasse do split recebe o valor combinado inteiro, sem desconto.
        </p>
        <p>
          O que sobra na conta da Duolife (parte dela, parte da KEV e o restante) já cobre a taxa. Se em algum caso não
          cobrir, a venda vai para a Revisão para você tratar o repasse manualmente.
        </p>
      </div>
    </section>
  );
}

function CarteirasSection({ canManage }: { canManage: boolean }) {
  const [wallets, setWallets] = useState<Json[]>([]);
  const [label, setLabel] = useState('');
  const [walletId, setWalletId] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setWallets((await api('/api/admin/split/wallets')).wallets ?? []); } catch (e) { fail(e); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const add = async () => {
    setBusy(true);
    try {
      const r = await api('/api/admin/split/wallets', 'POST', { label, walletId });
      toast.success(r.note || 'Carteira cadastrada.');
      setLabel(''); setWalletId(''); await load();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const toggle = async (w: Json) => {
    try { await api(`/api/admin/split/wallets/${w.id}`, 'PATCH', { active: !w.active }); await load(); } catch (e) { fail(e); }
  };
  return (
    <section className={card}>
      <h2 className="admin-section-title">2. Carteiras (walletId)</h2>
      <p className="text-sm text-gray-500">Contas que recebem repasse: KEV, Net4Life (corretagem), Net4Life Adm… A carteira da corretora/parceiro da venda é cadastrada no cadastro dela.</p>
      <div className="overflow-x-auto rounded-xl border border-gray-100">
      <table className="w-full text-sm text-left">
        <thead><tr className="bg-gray-50 text-xs font-semibold text-gray-600 uppercase"><th className="py-2.5 px-4">Nome</th><th className="py-2.5 px-4">walletId</th><th className="py-2.5 px-4">Selo</th><th className="py-2.5 px-4">Ativa</th><th className="py-2.5 px-4" /></tr></thead>
        <tbody>
          {wallets.map((w) => {
            const b = walletStatusBadge(w.status, w.label);
            return (
              <tr key={w.id} className="border-t border-gray-100">
                <td className="py-3 px-4 font-semibold text-gray-900">{w.label}</td>
                <td className="py-3 px-4 font-mono text-xs break-all">{w.wallet_id}</td>
                <td className={`py-3 px-4 ${b.tone === 'ok' ? 'text-[var(--primary)]' : 'text-gray-600'}`}>{b.text}</td>
                <td className="py-3 px-4">{w.active ? 'Sim' : 'Não'}</td>
                <td className="py-3 px-4 text-right">{canManage && <button className={btn} onClick={() => toggle(w)}>{w.active ? 'Desativar' : 'Ativar'}</button>}</td>
              </tr>
            );
          })}
          {wallets.length === 0 && <tr><td colSpan={5} className="py-6 px-4 text-center text-gray-400">Nenhuma carteira cadastrada.</td></tr>}
        </tbody>
      </table>
      </div>
      {canManage && (
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-xs font-medium text-gray-600">Nome
            <input className={`${input} w-48`} placeholder="Ex.: KEV" value={label} onChange={(e) => setLabel(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-gray-600 flex-1 min-w-[260px]">walletId (UUID do Asaas)
            <input className={`${input} w-full font-mono`} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" value={walletId} onChange={(e) => setWalletId(e.target.value)} />
          </label>
          <button className={btnPrimary} disabled={busy || !label || !walletId} onClick={add}>Validar e adicionar</button>
        </div>
      )}
    </section>
  );
}

function ProdutosSection({ canManage }: { canManage: boolean }) {
  const [products, setProducts] = useState<Json[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { setProducts((await api('/api/admin/split/produtos')).products ?? []); } catch (e) { fail(e); }
  }, []);
  useEffect(() => { load(); }, [load]);
  return (
    <section className={card}>
      <h2 className="admin-section-title">3. Produtos e tabelas de preços</h2>
      <p className="text-sm text-gray-500">Cada versão de tabela tem seus próprios destinos e sua própria chave. Uma versão nova nasce desligada.</p>
      {products.map((p) => (
        <div key={p.productId} className="space-y-2">
          <p className="font-medium">{p.productName}</p>
          <div className="flex flex-wrap gap-2">
            {p.tables.map((t: Json) => (
              <button key={t.priceTableId} className={`${btn} ${open === t.priceTableId ? 'bg-[var(--accent-soft)]' : ''}`}
                onClick={() => setOpen(open === t.priceTableId ? null : t.priceTableId)}>
                v{t.version} · {tableStatusLabel(t.status)} · {t.enabled ? 'Ligado' : 'Desligado'}
              </button>
            ))}
          </div>
          {p.tables.map((t: Json) => open === t.priceTableId && (
            <TableEditor key={t.priceTableId} table={t} siblings={p.tables} canManage={canManage} onChanged={load} />
          ))}
        </div>
      ))}
      {products.length === 0 && <p className="text-sm text-gray-400">Nenhum produto com tabela de preços.</p>}
    </section>
  );
}

function TableEditor({ table, siblings, canManage, onChanged }: { table: Json; siblings: Json[]; canManage: boolean; onChanged: () => void }) {
  const id = table.priceTableId as string;
  const [detail, setDetail] = useState<Json | null>(null);
  const [wallets, setWallets] = useState<Json[]>([]);
  const [routes, setRoutes] = useState<Record<string, { kind: string; splitWalletId: string | null }>>({});
  const [serverIssues, setServerIssues] = useState<string[] | null>(null);

  const load = useCallback(async () => {
    try {
      const [d, w] = await Promise.all([api(`/api/admin/split/tabelas/${id}`), api('/api/admin/split/wallets')]);
      setDetail(d);
      setWallets((w.wallets ?? []).filter((x: Json) => x.active));
      const r: Record<string, { kind: string; splitWalletId: string | null }> = {};
      for (const x of d.routes ?? []) r[x.partyCode] = { kind: x.kind, splitWalletId: x.splitWalletId };
      setRoutes(r);
    } catch (e) { fail(e); }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  const save = async () => {
    const list = Object.entries(routes).map(([partyCode, v]) => ({ partyCode, kind: v.kind, splitWalletId: v.kind === 'wallet' ? v.splitWalletId : null }));
    try { await api(`/api/admin/split/tabelas/${id}`, 'PUT', { routes: list }); toast.success('Destinos salvos.'); await load(); onChanged(); } catch (e) { fail(e); }
  };
  const toggle = async () => {
    try {
      await api(`/api/admin/split/tabelas/${id}`, 'POST', { enabled: !detail?.enabled });
      toast.success(detail?.enabled ? 'Split desligado nesta tabela.' : 'Split ligado nesta tabela.');
      setServerIssues(null); await load(); onChanged();
    } catch (e: any) { setServerIssues(e.issues ?? null); fail(e); }
  };
  const copy = async (from: string) => {
    try { await api(`/api/admin/split/tabelas/${id}`, 'POST', { copyFrom: from }); toast.success('Destinos copiados. Confira e ligue.'); await load(); onChanged(); } catch (e) { fail(e); }
  };

  if (!detail) return <Loader2 className="animate-spin" size={16} />;
  const issues: string[] = serverIssues ?? detail.issues ?? [];
  const others = siblings.filter((s) => s.priceTableId !== id);
  const locked = !canManage || table.status === 'archived';
  return (
    <div className="rounded-lg border border-gray-200 p-4 space-y-3 bg-gray-50">
      <p className="text-sm font-medium">v{table.version} — {detail.enabled ? 'split LIGADO' : 'split desligado'}</p>
      <table className="w-full text-sm text-left">
        <thead><tr className="bg-gray-50 text-xs font-semibold text-gray-600 uppercase"><th className="py-2.5 px-4">Beneficiário</th><th className="py-2.5 px-4">Destino</th></tr></thead>
        <tbody>
          {(detail.parties ?? []).map((p: Json) => {
            const r = routes[p.code] ?? { kind: '', splitWalletId: null };
            return (
              <tr key={p.code} className="border-t border-gray-100">
                <td className="py-3 px-4">{p.label} <span className="text-gray-400">({p.method})</span></td>
                <td className="py-3 px-4 space-x-2">
                  <select className={input} disabled={locked || detail.enabled} value={r.kind}
                    onChange={(e) => setRoutes({ ...routes, [p.code]: { kind: e.target.value, splitWalletId: null } })}>
                    <option value="">— escolher —</option>
                    {['issuer', 'wallet', 'sale_corretora', 'sale_partner'].map((k) => <option key={k} value={k}>{destinationKindLabel(k)}</option>)}
                  </select>
                  {r.kind === 'wallet' && (
                    <select className={input} disabled={locked || detail.enabled} value={r.splitWalletId ?? ''}
                      onChange={(e) => setRoutes({ ...routes, [p.code]: { kind: 'wallet', splitWalletId: e.target.value || null } })}>
                      <option value="">— carteira —</option>
                      {wallets.map((w) => <option key={w.id} value={w.id}>{w.label}</option>)}
                    </select>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="flex items-center gap-2 text-sm">
        {detail.ready ? <CheckCircle2 size={16} className="text-[var(--primary)]" /> : <AlertTriangle size={16} className="text-amber-600" />}
        <span>{readinessMessage(detail.ready, issues)}</span>
      </div>
      {issues.length > 0 && <ul className="list-disc pl-5 text-sm text-amber-800">{issues.map((i) => <li key={i}>{i}</li>)}</ul>}
      {detail.enabled && <p className="text-xs text-gray-500">Desligue o split para editar os destinos.</p>}
      <div className="flex flex-wrap gap-2">
        <button className={btn} disabled={locked || detail.enabled} onClick={save}>Salvar destinos</button>
        {others.length > 0 && !locked && !detail.enabled && (
          <select className={input} value="" onChange={(e) => e.target.value && copy(e.target.value)}>
            <option value="">Copiar da versão anterior…</option>
            {others.map((o) => <option key={o.priceTableId} value={o.priceTableId}>v{o.version} ({tableStatusLabel(o.status)})</option>)}
          </select>
        )}
        <ConfirmSwitch
          checked={detail.enabled} disabled={locked || (!detail.enabled && !detail.ready)}
          label="Split desta tabela"
          confirmTitle={detail.enabled ? 'Desligar o split desta tabela?' : 'Ligar o split desta tabela?'}
          confirmText={detail.enabled
            ? 'Novas cobranças desta tabela deixam de ser divididas. Cobranças já emitidas não mudam.'
            : 'Novas cobranças desta tabela passam a ser divididas conforme os destinos salvos (se a chave geral também estiver ligada).'}
          onConfirm={toggle}
        />
      </div>
    </div>
  );
}

function SimuladorSection() {
  const [products, setProducts] = useState<Json[]>([]);
  const [tableId, setTableId] = useState('');
  const [f, setF] = useState({ planCode: '', discountPct: '0', installments: '1', billingType: 'BOLETO', semJuros: false });
  const [res, setRes] = useState<Json | null>(null);
  useEffect(() => { api('/api/admin/split/produtos').then((d) => setProducts(d.products ?? [])).catch(fail); }, []);
  const plans: Json[] = products.flatMap((p) => p.tables).find((t: Json) => t.priceTableId === tableId)?.plans ?? [];
  const run = async () => {
    try {
      setRes(await api('/api/admin/split/simular', 'POST', {
        priceTableId: tableId, planCode: f.planCode, discountPct: Number(f.discountPct), installments: Number(f.installments),
        billingType: f.billingType, semJuros: f.semJuros,
      }));
    } catch (e) { fail(e); setRes(null); }
  };
  return (
    <section className={card}>
      <h2 className="admin-section-title">4. Simulador</h2>
      <div className="flex flex-wrap gap-3 items-end">
        <label className="flex flex-col gap-1 text-xs font-medium text-gray-600">Produto / tabela
          <select className={input} value={tableId} onChange={(e) => { setTableId(e.target.value); setF({ ...f, planCode: '' }); setRes(null); }}>
            <option value="">Escolha…</option>
            {products.flatMap((p) => p.tables.map((t: Json) => (
              <option key={t.priceTableId} value={t.priceTableId}>{p.productName} — v{t.version}</option>
            )))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-gray-600">Plano
          <select className={input} value={f.planCode} disabled={!tableId} onChange={(e) => setF({ ...f, planCode: e.target.value })}>
            <option value="">{tableId ? 'Escolha…' : 'Escolha a tabela primeiro'}</option>
            {plans.map((p: Json) => <option key={p.planCode} value={p.planCode}>{p.displayName} ({p.planCode})</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-gray-600">Desconto (%)
          <input className={`${input} w-24`} inputMode="decimal" value={f.discountPct} onChange={(e) => setF({ ...f, discountPct: e.target.value })} />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-gray-600">Parcelas
          <input className={`${input} w-24`} inputMode="numeric" value={f.installments} onChange={(e) => setF({ ...f, installments: e.target.value })} />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-gray-600">Forma de pagamento
          <select className={input} value={f.billingType} onChange={(e) => setF({ ...f, billingType: e.target.value })}>
            <option value="BOLETO">Boleto</option><option value="PIX">Pix</option><option value="CREDIT_CARD">Cartão</option>
          </select>
        </label>
        <label className="text-sm flex items-center gap-1 pb-2"><input type="checkbox" checked={f.semJuros} onChange={(e) => setF({ ...f, semJuros: e.target.checked })} />Sem juros</label>
        <button className={btnPrimary} disabled={!tableId || !f.planCode} onClick={run}>Simular</button>
      </div>
      {res && (
        <div className="space-y-2">
          <table className="w-full text-sm text-left">
            <thead><tr className="bg-gray-50 text-xs font-semibold text-gray-600 uppercase"><th className="py-2.5 px-4">Beneficiário</th><th className="py-2.5 px-4">Destino</th><th className="py-2.5 px-4 text-right">Valor</th></tr></thead>
            <tbody>{(res.lines ?? []).map((l: Json) => (
              <tr key={l.partyCode} className="border-t border-gray-100"><td className="py-3 px-4 font-semibold text-gray-900">{l.label}</td><td className="py-3 px-4">{l.destination}</td><td className="py-3 px-4 text-right font-semibold">{formatBRL(l.amount)}</td></tr>
            ))}</tbody>
          </table>
          <p className="text-sm text-gray-600">
            {res.decision?.apply ? 'O split seria aplicado.' : `O split não seria aplicado: ${res.decision?.reason ?? '—'}`}
          </p>
        </div>
      )}
    </section>
  );
}

function RevisaoSection({ canManage }: { canManage: boolean }) {
  const [items, setItems] = useState<Json[]>([]);
  const [notes, setNotes] = useState<Record<number, string>>({});
  const load = useCallback(async () => {
    try { setItems((await api('/api/admin/split/revisao')).items ?? []); } catch (e) { fail(e); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const resolve = async (id: number) => {
    try { await api('/api/admin/split/revisao', 'POST', { id, note: notes[id] ?? '' }); toast.success('Caso resolvido.'); await load(); } catch (e) { fail(e); }
  };
  return (
    <section className={card}>
      <h2 className="admin-section-title">5. Revisão ({items.length})</h2>
      <p className="text-sm text-gray-500">Casos em que o split não saiu como planejado. A cobrança já foi emitida normalmente ao cliente; trate o repasse manualmente e marque como resolvido com uma nota.</p>
      {items.map((it) => (
        <div key={it.id} className="rounded-lg border border-gray-200 p-3 space-y-2 text-sm">
          <p><strong>{reviewReasonLabel(it.reason)}</strong></p>
          <p className="text-gray-500">Cotação {it.cotacao_id || '—'} · cobrança {it.asaas_payment_id || '—'} · {it.created_at ? new Date(it.created_at).toLocaleString('pt-BR') : ''}</p>
          {it.error && <p className="text-gray-500">Detalhe: {String(it.error)}</p>}
          {canManage && (
            <div className="flex gap-2">
              <input className={`${input} flex-1`} placeholder="O que foi feito (ex.: repassado manualmente em 10/01)" value={notes[it.id] ?? ''}
                onChange={(e) => setNotes({ ...notes, [it.id]: e.target.value })} />
              <button className={btn} onClick={() => resolve(it.id)}>Marcar como resolvido</button>
            </div>
          )}
        </div>
      ))}
      {items.length === 0 && <p className="text-sm text-gray-400">Nenhum caso pendente.</p>}
    </section>
  );
}

function SemCarteiraSection() {
  const [d, setD] = useState<Json>({ corretoras: [], parceiros: [] });
  useEffect(() => { api('/api/admin/split/sem-carteira').then(setD).catch(fail); }, []);
  const total = d.corretoras.length + d.parceiros.length;
  return (
    <section className={card}>
      <h2 className="admin-section-title">Sem carteira ({total})</h2>
      <p className="text-sm text-gray-500">Corretoras/parceiros ativos sem walletId que alguma tabela com split ligado exige. Cadastre a carteira no cadastro de cada um.</p>
      <ul className="text-sm list-disc pl-5">
        {d.corretoras.map((c: Json) => <li key={c.id}><a className="text-[var(--primary)] underline" href={`/admin/corretoras/${c.id}`}>Corretora: {c.nome}</a></li>)}
        {d.parceiros.map((c: Json) => <li key={c.id}><a className="text-[var(--primary)] underline" href={`/admin/parceiros/${c.id}`}>Parceiro: {c.nome}</a></li>)}
      </ul>
      {total === 0 && <p className="text-sm text-gray-400">Nenhuma pendência.</p>}
    </section>
  );
}
