'use client';

import { FechaMenusFora } from '@/components/common/FechaMenusFora';
import { useState, useRef, useEffect, createContext, useContext } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { usePathname } from 'next/navigation';
import type { LucideIcon } from 'lucide-react';
import {
  BarChart3,
  Briefcase,
  Building,
  Building2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  LogOut,
  Menu,
  Package,
  Shield,
  User,
  Users,
  WalletCards,
  Settings,
  Key,
  ArrowRightLeft,
  Trophy,
  Mail,
  GitFork,
  FileSpreadsheet,
  MailCheck,
  Webhook,
  Activity,
  FileCheck2,
  ClockAlert,
  RotateCcw,
} from 'lucide-react';
import type { AuthUser } from '@/lib/auth';
import { roleIsDev, roleIsPlatformAdmin } from '@/lib/roles';
import { useBodyScrollLock } from '@/hooks/useBodyScrollLock';

const InsideAdminShellContext = createContext(false);

interface AdminShellProps {
  children: React.ReactNode;
  user?: AuthUser | null;
}

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  description: string;
  /** Submenu (um nível só). O item pai abre e fecha a lista. */
  children?: NavLink[];
}

export interface NavLink {
  href: string;
  label: string;
  /** Outras rotas que pertencem a este link (abas da mesma tela) */
  match?: string[];
  /** Só administradores da plataforma */
  admin?: boolean;
}

// Organização do menu: o que se usa todo dia fica visível; o resto entra em submenu (DESIGN_SYSTEM.md §7).
export const navSections: Array<{ title: string; items: NavItem[] }> = [
  {
    title: 'Operação',
    items: [
      {
        href: '/admin', label: 'Visão geral', icon: BarChart3, description: 'Mês, funil e carteira.',
        children: [{ href: '/admin', label: 'Painel' }, { href: '/admin/relatorios', label: 'Relatórios' }, { href: '/admin/ranking', label: 'Ranking' }],
      },
      { href: '/admin/cotacoes', label: 'Cotações', icon: Briefcase, description: 'Propostas e cobrança.' },
      { href: '/admin/vendas', label: 'Vendas', icon: Shield, description: 'Apólices e prêmio total.' },
      {
        href: '/admin/pendencias-cancelamentos',
        label: 'Pendências',
        icon: ClockAlert,
        description: 'Inadimplência, tolerâncias e cancelados.',
        children: [{ href: '/admin/pendencias-cancelamentos', label: 'Inadimplência' }, { href: '/admin/cancelamentos-indevidos', label: 'Cancelamentos indevidos', admin: true }],
      },
      { href: '/admin/clientes', label: 'Clientes', icon: Users, description: 'Carteira de segurados.' },
      // Oculto temporariamente: { href: '/admin/comissoes', label: 'Comissões', icon: WalletCards, description: 'Pendências e extrato.' },
    ],
  },
  {
    title: 'Gestão',
    items: [
      {
        href: '/admin/corretoras', label: 'Rede', icon: Building2, description: 'Corretoras e parceiros.',
        children: [{ href: '/admin/corretoras', label: 'Corretoras' }, { href: '/admin/parceiros', label: 'Parceiros' }],
      },
      {
        href: '/admin/produtos', label: 'Catálogo', icon: Package, description: 'Produtos e minutas.',
        children: [{ href: '/admin/produtos', label: 'Produtos' }, { href: '/admin/contratos', label: 'Contratos e minutas', admin: true }],
      },
      {
        href: '/admin/emails', label: 'Automação', icon: GitFork, description: 'E-mails e gatilhos.',
        children: [{ href: '/admin/emails', label: 'E-mails' }, { href: '/admin/gatilhos', label: 'Gatilhos' }],
      },
    ],
  },
];

const AUDITORIA = ['/admin/auditoria-acoes', '/admin/auditoria-emails', '/admin/auditoria-webhooks'];
const MIGRACAO = ['/admin/comparativo-wix', '/admin/importar-csv'];

export const navSistema: NavItem = {
  href: '/admin/usuarios', label: 'Sistema', icon: Settings, description: 'Acessos, integrações e auditoria.',
  children: [
    { href: '/admin/usuarios', label: 'Usuários' },
    { href: '/admin/chaves-api', label: 'Configurações' },
    { href: AUDITORIA[0], label: 'Auditoria', match: AUDITORIA },
    { href: MIGRACAO[0], label: 'Migração', match: MIGRACAO },
  ],
};

// Telas irmãs viram abas, para o menu não ter um terceiro nível
const ABAS: Array<Array<{ href: string; label: string }>> = [
  [{ href: AUDITORIA[0], label: 'Ações' }, { href: AUDITORIA[1], label: 'E-mails' }, { href: AUDITORIA[2], label: 'Webhooks' }],
  [{ href: MIGRACAO[0], label: 'Comparativo Wix' }, { href: MIGRACAO[1], label: 'Importar CSV' }],
];

const SECOES: Record<string, string> = { cotacoes: 'Cotações', vendas: 'Vendas', clientes: 'Clientes', corretoras: 'Corretoras', parceiros: 'Parceiros', produtos: 'Produtos', contratos: 'Contratos', usuarios: 'Usuários' };
function nomeSecao(pathname: string) {
  const s = pathname.split('/')[2] ?? '';
  return SECOES[s] ?? s.replace(/-/g, ' ');
}

function isActive(pathname: string, href: string) {
  if (href === '/admin') return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}

function linkAtivo(pathname: string, link: NavLink) {
  return (link.match ?? [link.href]).some((h) => isActive(pathname, h));
}

function itemAtivo(pathname: string, item: NavItem) {
  return item.children ? item.children.some((c) => linkAtivo(pathname, c)) : isActive(pathname, item.href);
}

function getRoleLabel(role?: string) {
  switch (role) {
    case 'duolife_dev':
      return 'Desenvolvedor';
    case 'duolife_admin':
      return 'Administrador';
    case 'duolife_staff':
      return 'Operação';
    case 'partner_director':
      return 'Diretor Parceiro';
    default:
      return 'DuoLife User';
  }
}

export default function AdminShell({ children, user }: AdminShellProps) {
  const isInside = useContext(InsideAdminShellContext);
  if (isInside) {
    return <>{children}</>;
  }

  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    setCollapsed(window.localStorage.getItem('duolife_menu_recolhido') === '1');
  }, []);
  function alternarMenu() {
    setCollapsed((v) => {
      window.localStorage.setItem('duolife_menu_recolhido', v ? '0' : '1');
      return !v;
    });
  }
  const [profileDropdownOpen, setProfileDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const isDev = user ? roleIsDev(user.role) : false;
  const isPlatformAdmin = user ? roleIsPlatformAdmin(user.role) : false;

  const permitido = (item: NavItem): NavItem =>
    item.children ? { ...item, children: item.children.filter((c) => !c.admin || isPlatformAdmin) } : item;
  const secoes = navSections.map((s) => ({ ...s, items: s.items.map(permitido) }));
  const sistema = isPlatformAdmin ? navSistema : null;

  // Um submenu aberto por vez; o da página atual já vem aberto
  const grupoAtual = [...secoes.flatMap((s) => s.items), ...(sistema ? [sistema] : [])].find((i) => i.children && itemAtivo(pathname, i))?.label ?? null;
  const [grupoAberto, setGrupoAberto] = useState<string | null>(grupoAtual);
  useEffect(() => {
    setGrupoAberto(grupoAtual);
  }, [grupoAtual]);

  function renderItem(item: NavItem, noRodape = false) {
    const Icon = item.icon;
    const ativo = itemAtivo(pathname, item);
    const filhos = item.children && item.children.length > 1 ? item.children : null;
    const linha = `flex min-h-10 w-full items-center gap-3 rounded-full px-3 text-sm transition-colors ${collapsed ? 'justify-center' : ''} ${
      ativo ? 'bg-white/10 font-bold text-white' : 'font-medium hover:bg-white/5 hover:text-white'
    }`;
    const icone = <Icon className={`h-[18px] w-[18px] shrink-0 ${ativo ? 'text-[var(--brand-sage)]' : ''}`} />;

    if (!filhos) {
      return (
        <Link key={item.label} href={item.href} onClick={() => setOpen(false)} aria-current={ativo ? 'page' : undefined} title={item.label} className={linha}>
          {icone}
          {!collapsed && <span className="truncate">{item.label}</span>}
        </Link>
      );
    }

    const aberto = grupoAberto === item.label;
    const lista = filhos.map((c) => {
      const aqui = linkAtivo(pathname, c);
      return (
        <Link
          key={c.href}
          href={c.href}
          onClick={() => setOpen(false)}
          aria-current={aqui ? 'page' : undefined}
          className={`flex min-h-9 items-center rounded-full px-3 text-sm transition-colors ${aqui ? 'font-bold text-white' : 'hover:bg-white/5 hover:text-white'}`}
        >
          {c.label}
        </Link>
      );
    });

    return (
      <div key={item.label} className="group/menu relative">
        <button type="button" className={linha} aria-expanded={collapsed ? undefined : aberto} title={item.label} onClick={() => setGrupoAberto(aberto ? null : item.label)}>
          {icone}
          {!collapsed && (
            <>
              <span className="flex-1 truncate text-left">{item.label}</span>
              <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${aberto ? 'rotate-180' : ''}`} />
            </>
          )}
        </button>
        {!collapsed && aberto && <div className="ml-[21px] mt-0.5 space-y-0.5 border-l border-white/15 pl-3">{lista}</div>}
        {collapsed && (
          // menu recolhido: o submenu abre ao lado ao passar o mouse ou focar
          <div className={`invisible absolute left-full z-50 pl-2 opacity-0 group-hover/menu:visible group-hover/menu:opacity-100 group-focus-within/menu:visible group-focus-within/menu:opacity-100 ${noRodape ? 'bottom-0' : 'top-0'}`}>
            <div className="min-w-52 rounded-[14px] bg-[var(--primary)] p-2 shadow-xl ring-1 ring-white/10">
              <p className="px-3 pb-1 pt-1 text-xs font-bold text-[var(--brand-sage)]">{item.label}</p>
              {lista}
            </div>
          </div>
        )}
      </div>
    );
  }

  const abas = ABAS.find((grupo) => grupo.some((a) => a.href === pathname));

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setProfileDropdownOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Trava segura de scroll quando o menu mobile estiver aberto
  useBodyScrollLock(open);

  const initials = user?.name
    ? user.name
        .split(' ')
        .filter(Boolean)
        .map((n) => n[0])
        .join('')
        .slice(0, 2)
        .toUpperCase()
    : 'DL';

  return (
    <InsideAdminShellContext.Provider value={true}>
      <div className="console w-full flex-1 h-screen flex flex-col bg-[var(--bg)] overflow-hidden">
        <FechaMenusFora />
        {/* 1. Full-Width Top Header Bar (100% Tela Cheia no topo com Logo DuoLife Oficial) */}
        <header className="fixed top-0 left-0 right-0 z-50 flex h-16 w-full items-center justify-between border-b border-gray-200/80 bg-white/95 px-6 backdrop-blur-md shadow-xs">
          {/* Left Side: Logo + Sidebar Toggle + Breadcrumb */}
          <div className="flex items-center gap-5">
            <button
              type="button"
              aria-label="Abrir menu mobile"
              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center p-2 rounded-xl border border-gray-200 text-gray-700 hover:bg-gray-100 lg:hidden"
              onClick={() => setOpen((prev) => !prev)}
            >
              <Menu className="h-5 w-5" />
            </button>

            <Link href="/" className="flex items-center shrink-0" aria-label="DuoLife Hub de Negócios">
              <Image
                src="/logo-horizontal.png"
                alt="DuoLife Hub de Negócios"
                width={160}
                height={40}
                className="h-8 w-auto object-contain"
                priority
              />
            </Link>

            {pathname.split('/').length > 3 && (
              <nav aria-label="Caminho" className="hidden items-center gap-2 border-l border-gray-200 pl-4 text-sm sm:flex">
                <Link href={pathname.split('/').slice(0, 3).join('/')} className="act act-link">
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" /> {nomeSecao(pathname)}
                </Link>
                <span className="text-[var(--text-secondary)]">/ {pathname.endsWith('/novo') || pathname.endsWith('/nova') ? 'Novo' : 'Detalhe'}</span>
              </nav>
            )}
          </div>

          {/* Right Side: User Profile Widget - Top Right (Apple HIG standard) */}
          <div className="relative" ref={dropdownRef}>
            {user ? (
              <button
                type="button"
                onClick={() => setProfileDropdownOpen((prev) => !prev)}
                className="flex items-center gap-3 rounded-full border border-gray-200 bg-gray-50/90 py-1 pl-1.5 pr-3 transition-all hover:bg-gray-100 hover:border-gray-300 focus:outline-none"
              >
                <div className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--primary)] text-xs font-bold text-white">
                  {initials}
                </div>
                <div className="hidden text-left sm:block">
                  <div className="text-xs font-bold leading-tight text-gray-900">{user.name}</div>
                  <div className="text-xs font-medium leading-none text-gray-500">{getRoleLabel(user.role)}</div>
                </div>
                <ChevronDown className={`h-3.5 w-3.5 text-gray-400 transition-transform duration-200 ${profileDropdownOpen ? 'rotate-180' : ''}`} />
              </button>
            ) : (
              <Link href="/login" className="btn-primary text-xs px-4 py-2">
                Entrar
              </Link>
            )}

            {/* Profile Dropdown Menu */}
            {profileDropdownOpen && user && (
              <div className="absolute right-0 mt-2 w-64 rounded-2xl border border-gray-200 bg-white p-2 shadow-xl ring-1 ring-black/5 animate-in fade-in zoom-in-95 duration-150 z-50">
                <div className="border-b border-gray-100 p-3">
                  <p className="text-xs font-bold text-gray-900 truncate">{user.name}</p>
                  <p className="text-xs text-gray-500 truncate">{user.email}</p>
                  <span className="mt-1.5 inline-block rounded-full bg-[var(--bg-gray)] px-2 py-0.5 text-xs font-bold text-[var(--primary)] border border-[var(--border)]">
                    {getRoleLabel(user.role)}
                  </span>
                </div>

                <div className="py-1">
                  <Link
                    href="/admin/perfil"
                    onClick={() => setProfileDropdownOpen(false)}
                    className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-semibold text-gray-700 transition-colors hover:bg-gray-100 hover:text-gray-900"
                  >
                    <User className="h-4 w-4 text-primary" />
                    <span>Meu Perfil</span>
                  </Link>
                </div>

                <div className="border-t border-gray-100 pt-1">
                  <form action="/api/auth/logout" method="POST">
                    <button
                      type="submit"
                      className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
                    >
                      <LogOut className="h-4 w-4 text-red-500" />
                      <span>Sair da operação</span>
                    </button>
                  </form>
                </div>
              </div>
            )}
          </div>
        </header>

        {/* Backdrop para mobile */}
        {open && (
          <button
            aria-label="Fechar menu"
            className="fixed inset-0 z-40 bg-black/40 backdrop-blur-sm lg:hidden"
            onClick={() => setOpen(false)}
            type="button"
          />
        )}

        {/* 2. Menu lateral (DESIGN_SYSTEM.md §7) */}
        <aside
          className={`fixed left-0 top-16 bottom-0 z-40 flex flex-col bg-[var(--primary)] text-[var(--on-primary-muted)] transition-all duration-200 ${
            open ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
          } ${collapsed ? 'w-[72px]' : 'w-60'}`}
        >
          {/* Recolher: botão na borda do menu, sem ocupar uma linha */}
          <button
            type="button"
            onClick={alternarMenu}
            aria-label={collapsed ? 'Expandir menu' : 'Recolher menu'}
            title={collapsed ? 'Expandir menu' : 'Recolher menu'}
            className="absolute -right-3.5 top-4 z-50 hidden h-7 w-7 items-center justify-center rounded-full border border-[var(--border)] bg-white text-[var(--primary)] shadow-sm hover:bg-[#e2eef0] lg:flex"
          >
            {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
          </button>

          <nav aria-label="Principal" className={`min-h-0 flex-1 space-y-4 p-3 ${collapsed ? '' : 'menu-rolagem overflow-y-auto'}`}>
            {secoes.map((section) => (
              <div key={section.title} className="space-y-0.5">
                {!collapsed && <div className="px-3 pb-1 pt-1 text-xs font-bold text-[var(--brand-sage)]">{section.title}</div>}
                {section.items.map((item) => renderItem(item))}
              </div>
            ))}
          </nav>
          {sistema && <div className={`shrink-0 border-t border-white/10 p-3 ${collapsed ? '' : 'menu-rolagem max-h-[50%] overflow-y-auto'}`}>{renderItem(sistema, true)}</div>}
        </aside>

        {/* 3. Conteúdo Principal */}
        <div className={`pt-16 flex-1 min-h-0 overflow-y-auto transition-all duration-300 ${collapsed ? 'lg:pl-[72px]' : 'lg:pl-60'}`}>
          <main className="p-6 md:p-8 pb-24">
            {abas && (
              <nav aria-label="Abas" className="mb-6 flex flex-wrap gap-2">
                {abas.map((aba) => (
                  <Link key={aba.href} href={aba.href} aria-current={aba.href === pathname ? 'page' : undefined} className={`act ${aba.href === pathname ? 'act-primary' : 'act-secondary'}`}>
                    {aba.label}
                  </Link>
                ))}
              </nav>
            )}
            {children}
          </main>
        </div>
      </div>
    </InsideAdminShellContext.Provider>
  );
}
