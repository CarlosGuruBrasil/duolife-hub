'use client';

import { DateInput } from '@/components/common/DateInput';
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { 
  Check, 
  ChevronRight, 
  ChevronLeft, 
  ShieldCheck, 
  FileText, 
  CreditCard, 
  DollarSign, 
  Percent,
  CheckCircle,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  Loader2,
  Search,
  Copy,
  Tag,
  SlidersHorizontal,
  X,
  Building2,
  HelpCircle,
  UserCheck,
  Clock
} from 'lucide-react';
import { ModalAssinaturaParcial } from '@/components/portal/ModalAssinaturaParcial';
import { parseAtuacaoList } from '@/lib/atuacao';
import {
  sanitizePlanFinancials,
  calculatePolicyExpiryDate,
  formatDate,
  addDaysIso,
  resolveDataInicioVigencia,
  isInicioVigenciaPermitido,
} from '@/lib/format';
import { buildProfilePrefill, PROFILE_PREFILL_DEFAULTS } from '@/lib/cliente-busca-profile';
import ClienteSearchSelector, { type ClienteBuscaResult, type RenewalData } from '@/components/portal/ClienteSearchSelector';
import DescontoDrawer from '@/components/portal/DescontoDrawer';
import { EnviarPropostaEmailButton } from '@/components/cotacao/EnviarPropostaEmailButton';
import { toast } from '@/components/ui/toast';
import {
  getRamoConfig,
  rcAdvogadosConfig,
  CARGOS_PPE_PADRAO,
  type RamoConfig,
  type PlanoDefinition,
  type CargoPPE,
} from '@/lib/product-schemas';
import {
  BRAZILIAN_UFS,
  maskCpfCnpj,
  maskPhone,
  maskCep,
  formatCurrencyBRL,
  parseCurrencyToNumber,
} from '@/components/modals/masks';
import { validarCpf, validarCnpj, somenteDigitos } from '@/lib/documento';
import {
  saveLocalDraft,
  loadLocalDraft,
  clearLocalDraft,
  getClientSessionToken,
  setClientSessionToken,
} from '@/lib/client-draft-storage';
import { useServerCotacaoDraft } from '@/hooks/useServerCotacaoDraft';
import {
  findMatchingPlanoInLists,
  reconciliarPlanoComCatalogo,
  calcularOpcoesParcelamentoForm,
  opcoesDaGrade,
  descontoParaGrade,
  estadoDescontoCupom,
  descontoDaGrade,
  planoDisponivelNaGrade,
  AVISO_PLANO_INDISPONIVEL,
  resolverSelecaoParcela,
  buildFallbackPlanoFromClientData,
  type Plano,
} from '@/lib/plan-resolution';

export type { Plano };

export interface DynamicCotacaoFormProps {
  adminSelectedPartnerId?: string;
  publicToken?: string;
  productId?: string;
  initialCotacaoId?: string;
  initialCpf?: string;
  initialRenovacao?: boolean;
  ramoConfigOverride?: RamoConfig;
  initialDiscountPercent?: number;
}

export interface DynamicFormState {
  // Passo 2: Dados Básicos do Proponente / Segurado
  nome: string;
  cpfCnpj: string;
  email: string;
  celular: string;
  dataNascto: string;
  dataAtividade: string;

  // Registro Profissional e de Classe Dinâmico
  registroProfissionalNumero: string;
  registroProfissionalUf: string;
  rqe: string;
  oab: string;
  crm: string;
  crmUf: string;
  cro: string;
  croUf: string;
  creaCau: string;
  creaCauUf: string;
  crc: string;
  crcUf: string;

  // D&O / Tomadora PJ
  razaoSocialTomadora: string;
  cnpjTomadora: string;
  ativoTotal: string;
  faturamentoAnual: string;

  // Endereço de Contato / Comercial
  cep: string;
  logradouro: string;
  numero: string;
  complemento: string;
  bairro: string;
  cidade: string;
  uf: string;

  // Passo 1: Grupo Tarifário / Categoria de Risco (quando aplicável ao ramo, ex: RC Saúde G1 a G8)
  grupoTarifario: string;

  // Passo 3: Perfil Profissional, Áreas de Atuação e Faturamento
  associadoEscritorio: 'Sim' | 'Não' | string;
  nomeEscritorio: string;
  escritorioAssociado: string;
  titularidade: string;
  titularidadeTipo: string;
  titularidadeOutro: string;
  faturamentoAntes: string;
  faturamentoDepois: string;
  especialidades: string[];
  atuacao: string[]; // Compatibilidade retroativa

  // Pessoa Politicamente Exposta (PPE)
  ppeCargos: 'Sim' | 'Não' | string;
  ppeRepresenta: 'Sim' | 'Não' | string;
  ppeCargoSelect: string[];

  // Vigência e Renovação
  isRenovacao: 'Sim' | 'Não' | string;
  dataInicioVigencia: string;

  // Dados de Seguro Anterior (Condicional se isRenovacao === 'Sim')
  seguradora: string;
  vigencia: string;
  limite: string;
  franquiaAnterior: string;
  premio: string;
  dataRetroativa: string;

  // Questionário de Risco (Declarações & Underwriting)
  propostaRecusada: 'Sim' | 'Não' | string;
  propostaDetalhe: string;
  reclamacaoProfissional: 'Sim' | 'Não' | string;
  reclamacaoDetalhe: string;
  investigacaoAutoridade: 'Sim' | 'Não' | string;
  investigacaoDetalhe: string;
  fatoTerceiros: 'Sim' | 'Não' | string;
  fatoDetalhe: string;
  pagouReclamacao: 'Sim' | 'Não' | string;
  pagouDetalhe: string;

  // Suporte flexível para perguntas declarativas adicionais de underwriting do ramo
  [key: string]: any;
}

function getTodayIsoDate(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// Data de input type=date só vale completa (AAAA-MM-DD) e em faixa realista: durante a digitação o
// navegador emite vazio/ano parcial, e isso nunca pode virar "hoje" por baixo do usuário.
function isVigenciaValida(value: string | undefined): boolean {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  return year >= 2000 && year <= 2100 && !Number.isNaN(new Date(`${value}T12:00:00`).getTime());
}

const initialFormState: DynamicFormState = {
  nome: '',
  cpfCnpj: '',
  email: '',
  celular: '',
  dataNascto: '',
  dataAtividade: '',
  registroProfissionalNumero: '',
  registroProfissionalUf: 'SP',
  rqe: '',
  oab: '',
  crm: '',
  crmUf: 'SP',
  cro: '',
  croUf: 'SP',
  creaCau: '',
  creaCauUf: 'SP',
  crc: '',
  crcUf: 'SP',
  razaoSocialTomadora: '',
  cnpjTomadora: '',
  ativoTotal: '',
  faturamentoAnual: '',
  cep: '',
  logradouro: '',
  numero: '',
  complemento: '',
  bairro: '',
  cidade: '',
  uf: 'SP',
  grupoTarifario: '',
  associadoEscritorio: 'Não',
  nomeEscritorio: '',
  escritorioAssociado: 'Não associado',
  titularidade: 'Graduação',
  titularidadeTipo: 'Graduação',
  titularidadeOutro: '',
  faturamentoAntes: '',
  faturamentoDepois: '',
  especialidades: [],
  atuacao: [],
  ppeCargos: 'Não',
  ppeRepresenta: 'Não',
  ppeCargoSelect: [],
  isRenovacao: 'Não',
  dataInicioVigencia: getTodayIsoDate(),
  seguradora: '',
  vigencia: '',
  limite: '',
  franquiaAnterior: '',
  premio: '',
  dataRetroativa: '',
  propostaRecusada: 'Não',
  propostaDetalhe: '',
  reclamacaoProfissional: 'Não',
  reclamacaoDetalhe: '',
  investigacaoAutoridade: 'Não',
  investigacaoDetalhe: '',
  fatoTerceiros: 'Não',
  fatoDetalhe: '',
  pagouReclamacao: 'Não',
  pagouDetalhe: '',
  // Campos Oficiais do Termo de Adesão da Saúde
  website: '',
  assinamConsentimento: 'Sim',
  prestacaoDomicilio: 'Não',
  auditoriaRisco: 'Sim',
  atendimentosMensais: '80',
  arquivamentoProntuarios: 'Digital / Sistema de Prontuário Eletrônico em Nuvem',
  houveReclamacao: 'Não',
  dataOcorrenciaReclamacao: '',
  dataReclamacao: '',
  detalhesReclamacao: '',
  valorIndenizado: '',
  statusReclamacao: 'Regular / Arquivado',
  conhecimentoFato: 'Não',
  dataOcorrenciaFato: '',
  dataReclamacaoFato: '',
  detalhesFato: '',
  valorEstimadoFato: '',
  statusFato: 'Regular',
};

function formatMoneyInput(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  const val = Number(digits) / 100;
  return formatCurrencyBRL(val);
}

function parseMoneyToFloat(val?: string | number | null): number {
  return parseCurrencyToNumber(val, 0);
}

function formatDateDisplay(dStr: string): string {
  if (!dStr) return '';
  const parts = dStr.split('-');
  if (parts.length === 3) return `${parts[2]}/${parts[1]}/${parts[0]}`;
  return dStr;
}

/**
 * Rola suavemente para o topo do formulário / página ao mudar de etapa.
 * Suporta contêineres com rolagem interna (PortalShell e AdminShell com overflow-y-auto)
 * e também rolagem padrão de janela (Window / Document na jornada pública de contratação).
 */
function scrollToFormTop(targetElement?: HTMLElement | null) {
  if (typeof window === 'undefined') return;

  // 1. Rola contêineres ancestrais que possuem rolagem vertical própria
  let current: HTMLElement | null = targetElement?.parentElement || null;
  while (current && current !== document.body && current !== document.documentElement) {
    try {
      const style = window.getComputedStyle(current);
      if (style.overflowY === 'auto' || style.overflowY === 'scroll') {
        current.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } catch {
      current.scrollTop = 0;
    }
    current = current.parentElement;
  }

  // 2. Rola a janela global e elementos raiz
  try {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch {
    window.scrollTo(0, 0);
  }

  try {
    document.documentElement.scrollTo({ top: 0, behavior: 'smooth' });
  } catch {
    document.documentElement.scrollTop = 0;
  }

  try {
    document.body.scrollTo({ top: 0, behavior: 'smooth' });
  } catch {
    document.body.scrollTop = 0;
  }

  // 3. Fallback complementar via scrollIntoView
  if (targetElement && typeof targetElement.scrollIntoView === 'function') {
    try {
      targetElement.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch {
      targetElement.scrollIntoView(true);
    }
  }
}

export default function DynamicCotacaoForm({
  adminSelectedPartnerId,
  publicToken,
  productId,
  initialCotacaoId,
  initialCpf,
  initialRenovacao,
  ramoConfigOverride,
  initialDiscountPercent,
}: DynamicCotacaoFormProps) {
  const router = useRouter();
  const isClientRegistration = Boolean(publicToken);
  const effectiveInitialCpf = isClientRegistration ? undefined : initialCpf;
  const effectiveInitialRenovacao = isClientRegistration ? false : initialRenovacao;

  // Estado do Ramo Configurado
  const [resolvedRamoConfig, setResolvedRamoConfig] = useState<RamoConfig>(() => {
    if (ramoConfigOverride) return ramoConfigOverride;
    const resolved = getRamoConfig(productId || 'prod-rc-001');
    return resolved || rcAdvogadosConfig;
  });
  const resolvedRamoConfigRef = useRef(resolvedRamoConfig);
  useEffect(() => {
    resolvedRamoConfigRef.current = resolvedRamoConfig;
  }, [resolvedRamoConfig]);

  // Atualiza ramoConfig se a override mudar
  useEffect(() => {
    if (ramoConfigOverride) {
      setResolvedRamoConfig(ramoConfigOverride);
      if (!ramoConfigOverride.gruposTarifarios) {
        setForm((prev) => ({ ...prev, grupoTarifario: '' }));
      }
    }
  }, [ramoConfigOverride]);

  // Estado do Fluxo de 6 Passos
  const [step, setStep] = useState<number>(1);
  const formTopRef = useRef<HTMLDivElement>(null);
  const prevStepRef = useRef<number>(1);

  // Scroll up automático a cada transição de etapa
  useEffect(() => {
    if (prevStepRef.current !== step) {
      prevStepRef.current = step;
      const timer = setTimeout(() => {
        scrollToFormTop(formTopRef.current);
      }, 40);
      return () => clearTimeout(timer);
    }
  }, [step]);

  const [form, setForm] = useState<DynamicFormState>(() => ({
    ...initialFormState,
    grupoTarifario: resolvedRamoConfig.gruposTarifarios ? 'G5' : '',
    dataInicioVigencia: initialFormState.dataInicioVigencia || getTodayIsoDate(),
  }));

  // Garante que a data de início da vigência seja sempre a data atual em novos cadastros
  useEffect(() => {
    setForm((prev) => {
      if (!prev.dataInicioVigencia) {
        return { ...prev, dataInicioVigencia: getTodayIsoDate() };
      }
      return prev;
    });
  }, []);
  const [planos, setPlanos] = useState<Plano[]>([]);
  // Fonte de preço informada pelo servidor: 'tabela' = grade publicada (só exibimos); 'legado' = cálculo antigo
  const [fontePreco, setFontePreco] = useState<'tabela' | 'legado'>('legado');
  const [parcelasPermitidas, setParcelasPermitidas] = useState<number[]>([]);
  const [descontosDisponiveis, setDescontosDisponiveis] = useState<number[]>([0, 10, 20, 30, 40]);
  const [promocaoSemJuros, setPromocaoSemJuros] = useState(false);
  const [cargosPpe, setCargosPpe] = useState<CargoPPE[]>(CARGOS_PPE_PADRAO);
  const [planoSel, setPlanoSel] = useState<Plano | null>(null);
  const [parcelaSel, setParcelaSel] = useState<{ qtd: number; valor: number } | null>(null);
  // Vendas novas oferecem só Boleto (à vista ou entrada + parcelas) e Cartão de crédito. Valores
  // antigos ('UNDEFINED'/'PIX') vindos de rascunho ou cotação salva caem em Boleto.
  const [formaPagamento, setFormaPagamentoRaw] = useState<'BOLETO' | 'CREDIT_CARD'>('BOLETO');
  const setFormaPagamento = (value: unknown) =>
    setFormaPagamentoRaw(String(value || '').toUpperCase() === 'CREDIT_CARD' ? 'CREDIT_CARD' : 'BOLETO');

  // Helper reativo para identificar plano 100k simplificado
  const isPlano100k = useMemo(() => {
    if (!planoSel) return false;
    const tipo = String(planoSel.tipoDePlano || '').toLowerCase();
    const cob = String(planoSel.cobertura || '');
    return tipo === '100k' || tipo === '100' || cob.includes('100.000');
  }, [planoSel]);

  // Estados e referências para busca automática de CEP (Aba Segurado)
  const [loadingCep, setLoadingCep] = useState<boolean>(false);
  const [cepStatus, setCepStatus] = useState<'idle' | 'loading' | 'success' | 'not_found' | 'error'>('idle');
  const lastSearchedCepRef = useRef<string>('');
  const numeroInputRef = useRef<HTMLInputElement>(null);

  // Cupons & Desconto Comercial
  const [cupomCode, setCupomCode] = useState('');
  const [cupomDesconto, setCupomDesconto] = useState(0);
  const [cupomAplicado, setCupomAplicado] = useState(false);
  const [cupomError, setCupomError] = useState('');

  // Desconto Comercial (Teto de 40%)
  const [descontoPercentual, setDescontoPercentual] = useState<number>(() =>
    Math.min(40, Math.max(0, initialDiscountPercent || 0))
  );
  const [isDescontoDrawerOpen, setIsDescontoDrawerOpen] = useState<boolean>(false);
  const [commissionRate, setCommissionRate] = useState<number | null>(null); // null = usuário não vê comissão

  // Status de Processos e Loading
  const [loading, setLoading] = useState(false);
  const [loadingPlanos, setLoadingPlanos] = useState(true);
  const [cotacaoId, setCotacaoId] = useState('');
  const [hasRestoredDraft, setHasRestoredDraft] = useState(false);
  const [duplicatePendingAlert, setDuplicatePendingAlert] = useState(false);

  // Auto-recuperação do rascunho salvo em LocalStorage
  useEffect(() => {
    if (!publicToken) return;
    const draft = loadLocalDraft(publicToken);
    if (draft && draft.form) {
      setForm((prev) => ({ ...prev, ...draft.form }));
      if (draft.step && draft.step > 1 && draft.step <= 5) {
        setStep(draft.step);
      }
      if (draft.planoSel) setPlanoSel(draft.planoSel);
      if (draft.parcelaSel) setParcelaSel(draft.parcelaSel);
      if (draft.formaPagamento) setFormaPagamento(draft.formaPagamento);
      setHasRestoredDraft(true);
    }
  }, [publicToken]);

  // Auto-save contínuo em LocalStorage durante o preenchimento pelo cliente
  useEffect(() => {
    if (!publicToken || step > 5) return;
    const timer = setTimeout(() => {
      saveLocalDraft(publicToken, {
        step,
        form,
        planoSel,
        parcelaSel,
        formaPagamento,
      });
    }, 600);
    return () => clearTimeout(timer);
  }, [publicToken, step, form, planoSel, parcelaSel, formaPagamento]);

  const handleClearDraft = () => {
    if (publicToken) {
      clearLocalDraft(publicToken);
      setHasRestoredDraft(false);
      setForm({ ...initialFormState, dataInicioVigencia: getTodayIsoDate() });
      setStep(1);
      setPlanoSel(null);
      setParcelaSel(null);
      toast.info('Rascunho local removido.');
    }
  };

  // Rascunho no servidor para o fluxo interno (corretor/admin) — TD-009
  const isInternalDraftFlow = !publicToken && !initialCotacaoId;
  const serverDraft = useServerCotacaoDraft({
    active: isInternalDraftFlow,
    step,
    productId: productId || null,
    partnerId: adminSelectedPartnerId || null,
    clientName: form.nome,
    clientCpfCnpj: form.cpfCnpj,
    payload: { form: form as unknown as Record<string, unknown>, planoSel, parcelaSel, formaPagamento, descontoPercentual },
    onRestore: (draft, draftStep) => {
      if (draft.form) setForm((prev) => ({ ...prev, ...(draft.form as Partial<DynamicFormState>) }));
      if (draftStep > 1 && draftStep <= 5) setStep(draftStep);
      if (draft.planoSel) setPlanoSel(draft.planoSel as Plano);
      if (draft.parcelaSel) setParcelaSel(draft.parcelaSel as { qtd: number; valor: number });
      if (draft.formaPagamento) setFormaPagamento(draft.formaPagamento);
      if (typeof draft.descontoPercentual === 'number') {
        setDescontoPercentual(Math.min(40, Math.max(0, draft.descontoPercentual)));
      }
    },
  });

  const handleDiscardServerDraft = async () => {
    await serverDraft.discard();
    setForm({
      ...initialFormState,
      grupoTarifario: resolvedRamoConfig.gruposTarifarios ? 'G5' : '',
      dataInicioVigencia: getTodayIsoDate(),
    });
    setStep(1);
    setPlanoSel(null);
    setParcelaSel(null);
    setFormaPagamento('BOLETO');
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('rascunho')) {
        url.searchParams.delete('rascunho');
        window.history.replaceState(null, '', url.toString());
      }
    } catch {
      // ignore
    }
    toast.info('Rascunho descartado.');
  };

  const setError = useCallback((msg: string) => {
    if (msg) toast.error(msg);
  }, []);

  const setSuccess = useCallback((msg: string) => {
    if (msg) toast.success(msg);
  }, []);

  // ZapSign & Asaas links
  const [signUrl, setSignUrl] = useState('');
  const [copiedSignUrl, setCopiedSignUrl] = useState(false);
  const [docToken, setDocToken] = useState('');
  const [contratoAssinado, setContratoAssinado] = useState(false);
  const [verificandoAssinatura, setVerificandoAssinatura] = useState(false);
  const [linkPagamento, setLinkPagamento] = useState('');
  const [copiedPaymentUrl, setCopiedPaymentUrl] = useState(false);
  const [paymentDueDate, setPaymentDueDate] = useState('');
  const [checkoutId, setCheckoutId] = useState('');
  const [paymentBlockedReason, setPaymentBlockedReason] = useState<string | null>(null);
  const [gerandoPagamento, setGerandoPagamento] = useState(false);

  // Status de assinaturas parciais e preferência de cobrança
  const [totalAssinaturas, setTotalAssinaturas] = useState<number>(1);
  const [signUrlCorretora, setSignUrlCorretora] = useState<string | null>(null);
  const [signUrlProponente, setSignUrlProponente] = useState<string | null>(null);
  const [statusAssinatura, setStatusAssinatura] = useState<string | null>(null);
  const [modalParcialAberto, setModalParcialAberto] = useState(false);
  const [modoPreferenciaPagamento, setModoPreferenciaPagamento] = useState(false);
  // Etapa de pagamento de cotação com preço congelado: opções da tabela gravada na cotação (o que será cobrado),
  // nunca a tabela/promoção de hoje. null = cotação sem snapshot (segue a grade normal).
  const [opcoesPagamentoCongeladas, setOpcoesPagamentoCongeladas] = useState<
    { qtd: number; valor: number; total: number; semJuros: boolean }[] | null
  >(null);
  const [salvandoPreferencia, setSalvandoPreferencia] = useState(false);
  const [preferenciaSalvaComSucesso, setPreferenciaSalvaComSucesso] = useState(false);
  const [formaPagamentoPreferida, setFormaPagamentoPreferida] = useState<string | null>(null);
  const [parcelasPreferidas, setParcelasPreferidas] = useState<number | null>(null);

  // Cliente pesquisado e renovação
  const [selectedCliente, setSelectedCliente] = useState<ClienteBuscaResult | null>(null);
  const [perfilDoCadastro, setPerfilDoCadastro] = useState(false);
  const cpfBuscadoRef = useRef('');
  const [isRenovacaoAtiva, setIsRenovacaoAtiva] = useState(false);

  // Helper para headers públicos
  const getHeaders = useCallback(
    (baseHeaders: Record<string, string> = {}) => {
      const headers: Record<string, string> = { ...baseHeaders };
      if (publicToken) {
        headers['x-public-token'] = publicToken;
      }
      return headers;
    },
    [publicToken]
  );

  // ------------------------------------------------------------------
  // 1. Carregamento Dinâmico de Planos e Configuração de Ramo
  // ------------------------------------------------------------------
  const loadPlanos = useCallback(async () => {
    setLoadingPlanos(true);
    try {
      const queryParams = new URLSearchParams();
      if (adminSelectedPartnerId) queryParams.set('partnerId', adminSelectedPartnerId);
      if (productId) queryParams.set('productId', productId);
      if (form.grupoTarifario) queryParams.set('grupo', form.grupoTarifario);
      const partnerQuery = queryParams.toString() ? `?${queryParams.toString()}` : '';

      const res = await fetch(`/api/portal/planos${partnerQuery}`, {
        headers: getHeaders(),
      });
      const data = await res.json();

      if (data.ok) {
        // Se a API retornou metadados do ramo (flowKey, code, category) e não houver override explícito
        if (!ramoConfigOverride && (data.flowKey || data.code || data.category)) {
          const configFromApi = getRamoConfig({
            flowKey: data.flowKey,
            code: data.code,
            category: data.category,
          });
          if (configFromApi) {
            setResolvedRamoConfig(configFromApi);
          }
        }

        if (data.commissionRate != null) {
          setCommissionRate(Number(data.commissionRate) || 20);
        }

        const fonte: 'tabela' | 'legado' = data.fontePreco === 'tabela' ? 'tabela' : 'legado';
        const faixas: number[] = Array.isArray(data.descontosDisponiveis) && data.descontosDisponiveis.length > 0
          ? data.descontosDisponiveis.map(Number)
          : [0, 10, 20, 30, 40];
        setFontePreco(fonte);
        setParcelasPermitidas(Array.isArray(data.parcelasPermitidas) ? data.parcelasPermitidas.map(Number) : []);
        setDescontosDisponiveis(faixas);
        setPromocaoSemJuros(Boolean(data.promocaoSemJuros));

        if (data.discountPercent != null && publicToken) {
          const dLink = Math.min(40, Math.max(0, Number(data.discountPercent) || 0));
          // Na tabela, desconto do link fora das faixas (0/10/20/30/40) vale 0
          setDescontoPercentual(fonte === 'tabela' ? descontoParaGrade(dLink, faixas) : dLink);
        }

        if (Array.isArray(data.planos) && data.planos.length > 0) {
          const planosCorrigidos = (data.planos as Plano[]).map((p) => ({
            ...p,
            nomeExibido: p.nomeExibido?.replace('Millhões', 'Milhões'),
          }));
          setPlanos(planosCorrigidos);
          setPlanoSel((current) => {
            if (!current) return null;
            const fullPlano = findMatchingPlanoInLists(current.tipoDePlano || current.nomeExibido, [planosCorrigidos]);
            return fullPlano ? reconciliarPlanoComCatalogo(current, fullPlano) : current;
          });
          return;
        }
      }

      // Fallback: planos do ramoConfig
      const currentRamoConfig = resolvedRamoConfigRef.current;
      const fallbackList = (currentRamoConfig && Array.isArray(currentRamoConfig.planos) && currentRamoConfig.planos.length > 0)
        ? (currentRamoConfig.planos as Plano[])
        : (rcAdvogadosConfig.planos as Plano[]);
      setPlanos(fallbackList);
      setPlanoSel((current) => {
        if (!current) return null;
        const fullPlano = findMatchingPlanoInLists(current.tipoDePlano || current.nomeExibido, [fallbackList]);
        return fullPlano ? reconciliarPlanoComCatalogo(current, fullPlano) : current;
      });
    } catch (err) {
      console.error('Erro ao buscar planos da API, usando fallback do ramo:', err);
      const currentRamoConfig = resolvedRamoConfigRef.current;
      const fallbackList = (currentRamoConfig && Array.isArray(currentRamoConfig.planos) && currentRamoConfig.planos.length > 0)
        ? (currentRamoConfig.planos as Plano[])
        : (rcAdvogadosConfig.planos as Plano[]);
      setPlanos(fallbackList);
      setPlanoSel((current) => {
        if (!current) return null;
        const fullPlano = findMatchingPlanoInLists(current.tipoDePlano || current.nomeExibido, [fallbackList]);
        return fullPlano ? reconciliarPlanoComCatalogo(current, fullPlano) : current;
      });
    } finally {
      setLoadingPlanos(false);
    }
  }, [adminSelectedPartnerId, productId, getHeaders, ramoConfigOverride]);

  useEffect(() => {
    loadPlanos();
  }, [loadPlanos]);

  // Alternância de Grupo Tarifário (Saúde G1 a G8) com atualização instantânea dos planos
  const handleSelectGrupoTarifario = useCallback(
    (grupoId: string) => {
      setForm((prev) => ({
        ...prev,
        grupoTarifario: grupoId,
      }));

      // Se o ramo tiver planos por grupo em memória, atualiza instantaneamente sem latência de rede
      if (resolvedRamoConfig.planosPorGrupo && resolvedRamoConfig.planosPorGrupo[grupoId]) {
        const novosPlanos = (resolvedRamoConfig.planosPorGrupo[grupoId] as Plano[]).map((p) => ({
          ...p,
          nomeExibido: p.nomeExibido?.replace('Millhões', 'Milhões'),
        }));
        setPlanos(novosPlanos);

        setPlanoSel((current) => {
          if (!current) return null;
          const matchingPlano = findMatchingPlanoInLists(current.tipoDePlano || current.nomeExibido, [novosPlanos]);
          return matchingPlano ? reconciliarPlanoComCatalogo(current, matchingPlano) : null;
        });
        setParcelaSel(null);
      }
    },
    [resolvedRamoConfig.planosPorGrupo]
  );

  // Carrega cargos PPE do sistema
  useEffect(() => {
    async function loadCargosPpe() {
      try {
        const res = await fetch('/api/portal/ppe-cargos', {
          headers: getHeaders(),
        });
        const data = await res.json();
        if (data.ok && Array.isArray(data.cargos) && data.cargos.length > 0) {
          setCargosPpe(data.cargos as CargoPPE[]);
        }
      } catch (err) {
        console.warn('Usando cargos PPE padrão:', err);
      }
    }
    if (resolvedRamoConfig.hasPpe) {
      loadCargosPpe();
    }
  }, [getHeaders, resolvedRamoConfig.hasPpe]);

  const loadedCotacaoIdRef = useRef<string | null>(null);

  // ------------------------------------------------------------------
  // 2. Continuidade de Cotação (Carrega rascunho anterior)
  // ------------------------------------------------------------------
  useEffect(() => {
    if (!initialCotacaoId) return;
    if (loadedCotacaoIdRef.current === initialCotacaoId) return;

    async function loadCotacao() {
      try {
        setLoading(true);
        const res = await fetch(`/api/cotacoes/${initialCotacaoId}`, {
          headers: getHeaders(),
        });
        const data = await res.json();
        if (data.ok && data.cotacao) {
          const c = data.cotacao;
          setCotacaoId(c.id);

          // Atualiza ramo se a cotação possuir flow_key
          if (!ramoConfigOverride && (c.product_flow_key || c.product_id)) {
            const configFound = getRamoConfig({
              flowKey: c.product_flow_key,
              code: c.product_id,
            });
            if (configFound) {
              setResolvedRamoConfig(configFound);
            }
          }

          const cd = typeof c.client_data === 'string'
            ? JSON.parse(c.client_data)
            : c.client_data || {};

          const toDateInput = (iso?: string | null) => {
            if (!iso) return '';
            try {
              return String(iso).split('T')[0];
            } catch {
              return '';
            }
          };

          const atuacaoArray = parseAtuacaoList(cd.atuacao || cd.especialidades);

          let ppeArray: string[] = [];
          if (Array.isArray(cd.ppeCargoSelect)) {
            ppeArray = cd.ppeCargoSelect;
          } else if (typeof cd.ppeCargoSelect === 'string' && cd.ppeCargoSelect && cd.ppeCargoSelect !== '0') {
            ppeArray = cd.ppeCargoSelect.split(',').filter(Boolean);
          }

          const regKey = resolvedRamoConfig.registroProfissional?.key || 'oab';
          const regUfKey = resolvedRamoConfig.registroProfissional?.ufKey || 'crmUf';

          setForm((prev) => ({
            ...prev,
            ...cd,
            nome: cd.nome || c.client_name || '',
            cpfCnpj: maskCpfCnpj(cd.cpf || cd.cpfCnpj || c.client_cpf_cnpj || ''),
            email: cd.email || c.client_email || '',
            celular: maskPhone(cd.celular || c.client_phone || ''),
            registroProfissionalNumero: cd.registroProfissionalNumero || cd[regKey] || cd.oab || cd.crm || cd.cro || cd.creaCau || cd.crc || '',
            registroProfissionalUf: cd.registroProfissionalUf || cd[regUfKey] || cd.crmUf || cd.croUf || cd.creaCauUf || cd.crcUf || 'SP',
            rqe: cd.rqe || '',
            oab: cd.oab || '',
            crm: cd.crm || '',
            crmUf: cd.crmUf || 'SP',
            cro: cd.cro || '',
            croUf: cd.croUf || 'SP',
            creaCau: cd.creaCau || '',
            creaCauUf: cd.creaCauUf || 'SP',
            crc: cd.crc || '',
            crcUf: cd.crcUf || 'SP',
            razaoSocialTomadora: cd.razaoSocialTomadora || '',
            cnpjTomadora: maskCpfCnpj(cd.cnpjTomadora || ''),
            ativoTotal: cd.ativoTotal || '',
            faturamentoAnual: cd.faturamentoAnual || '',
            dataNascto: toDateInput(cd.dataNascto),
            dataAtividade: toDateInput(cd.dataAtividade),
            cep: maskCep(cd.cep || ''),
            logradouro: cd.logradouro || '',
            numero: cd.numero || '',
            complemento: cd.complemento || '',
            bairro: cd.bairro || '',
            cidade: cd.cidade || '',
            uf: cd.uf || 'SP',
            associadoEscritorio: (
              cd.associadoEscritorio === 'Sim' ||
              cd.associadoClinica === 'Sim' ||
              (cd.escritorioAssociado && cd.escritorioAssociado !== 'Não associado' && cd.escritorioAssociado !== 'Não') ||
              (cd.nomeClinica && cd.nomeClinica.trim() !== '') ||
              (cd.nomeHospital && cd.nomeHospital.trim() !== '')
            ) ? 'Sim' : 'Não',
            nomeEscritorio: cd.nomeEscritorio || cd.nomeClinica || cd.nomeHospital || (cd.escritorioAssociado && cd.escritorioAssociado !== 'Não associado' && cd.escritorioAssociado !== 'Não' ? cd.escritorioAssociado : ''),
            escritorioAssociado: cd.escritorioAssociado || cd.nomeClinica || cd.nomeHospital || '',
            titularidadeTipo: ['Graduação', 'Especialização', 'Mestrado', 'Doutorado', 'Pós-Doutorado'].includes(cd.titularidade)
              ? cd.titularidade
              : (cd.titularidade ? 'Outro' : 'Graduação'),
            titularidadeOutro: ['Graduação', 'Especialização', 'Mestrado', 'Doutorado', 'Pós-Doutorado'].includes(cd.titularidade)
              ? ''
              : (cd.titularidade || ''),
            titularidade: cd.titularidade || 'Graduação',
            faturamentoAntes: cd.faturamentoAntes || '',
            faturamentoDepois: cd.faturamentoDepois || '',
            especialidades: atuacaoArray,
            atuacao: atuacaoArray,
            ppeCargos: cd.ppeCargos === 'Sim' || cd.ppeCargos === true ? 'Sim' : 'Não',
            ppeRepresenta: cd.ppeRepresenta === 'Sim' || cd.ppeRepresenta === true ? 'Sim' : 'Não',
            ppeCargoSelect: ppeArray,
            isRenovacao: cd.renovacao || cd.isRenovacao === 'Sim' ? 'Sim' : 'Não',
            dataInicioVigencia: toDateInput(cd.dataInicioVigencia || cd.vigencia || cd.dataVigencia),
            seguradora: cd.seguradora || '',
            vigencia: toDateInput(cd.vigencia),
            limite: cd.limite || '',
            franquiaAnterior: cd.franquiaAnterior || '',
            premio: cd.premio || '',
            dataRetroativa: toDateInput(cd.dataRetroativa),
          }));

          if (cd.cupomCodigo) {
            setCupomCode(cd.cupomCodigo);
            setCupomAplicado(true);
            setCupomDesconto(Number(cd.cupomDesconto) || 0);
          }

          if (cd.descontoManualPercent != null || cd.descontoPercentual != null) {
            const desc = Number(cd.descontoManualPercent ?? cd.descontoPercentual) || 0;
            setDescontoPercentual(Math.min(40, Math.max(0, desc)));
          }

          const candidatePlanLists: (Plano[] | undefined | null)[] = [
            (cd.grupoTarifario && resolvedRamoConfig.planosPorGrupo?.[cd.grupoTarifario])
              ? (resolvedRamoConfig.planosPorGrupo[cd.grupoTarifario] as Plano[])
              : null,
            planos.length > 0 ? planos : null,
            Array.isArray(resolvedRamoConfig.planos) ? (resolvedRamoConfig.planos as Plano[]) : null,
            rcAdvogadosConfig.planos as Plano[],
          ];

          if (cd.grupoTarifario && resolvedRamoConfig.planosPorGrupo?.[cd.grupoTarifario]) {
            setPlanos(resolvedRamoConfig.planosPorGrupo[cd.grupoTarifario]);
          }

          if (cd.tipo || cd.nomePlano) {
            const planoEncontrado = findMatchingPlanoInLists(cd.tipo || cd.nomePlano, candidatePlanLists);
            if (planoEncontrado) {
              setPlanoSel(reconciliarPlanoComCatalogo({
                tipoDePlano: cd.tipo || planoEncontrado.tipoDePlano,
                nomeExibido: cd.nomePlano || planoEncontrado.nomeExibido,
                cobertura: cd.valorCobertura || c.importancia_segurada || planoEncontrado.cobertura,
                franquia: cd.planoFranquia || planoEncontrado.franquia,
                ordem: planoEncontrado.ordem || 1,
                parcela: String(cd.valor || planoEncontrado.parcela),
                parcela2X: cd.parcela2X,
                parcela3X: cd.parcela3X,
                parcela4X: cd.parcela4X,
                parcela5X: cd.parcela5X,
                parcela6X: cd.parcela6X,
                maxParcelas: cd.maxParcelas ? Number(cd.maxParcelas) : planoEncontrado.maxParcelas,
              } as Plano, planoEncontrado));
            } else {
              const fallbackPlano = buildFallbackPlanoFromClientData({
                ...cd,
                cobertura: cd.valorCobertura || c.importancia_segurada,
              }, resolvedRamoConfig);
              setPlanoSel(fallbackPlano);
            }
          }

          if (cd.parcela) {
            setParcelaSel({
              qtd: Number(cd.parcela) || 1,
              valor: Number(cd.valorParcela) || Number(cd.valor) || 0,
            });
          }

          if (cd.signUrl) setSignUrl(cd.signUrl);
          if (cd.signUrlCorretora) setSignUrlCorretora(cd.signUrlCorretora);
          if (cd.signUrlProponente) setSignUrlProponente(cd.signUrlProponente);
          if (cd.totalAssinaturas) {
            setTotalAssinaturas(Number(cd.totalAssinaturas));
          } else if (cd.signUrlCorretora || cd.contratoModo === 'dynamic_pdf' || resolvedRamoConfig.ramoId === 'rc-medicos') {
            setTotalAssinaturas(2);
          } else {
            setTotalAssinaturas(1);
          }
          if (cd.statusAssinatura) {
            setStatusAssinatura(cd.statusAssinatura);
            if (cd.statusAssinatura === 'falta_corretora' && !['assinado', 'pagamento_gerado', 'aprovada'].includes(c.status)) {
              setModoPreferenciaPagamento(true);
            }
          }
          if (cd.formaPagamentoPreferida) {
            setFormaPagamento(cd.formaPagamentoPreferida);
            setFormaPagamentoPreferida(cd.formaPagamentoPreferida);
            setPreferenciaSalvaComSucesso(true);
          }
          if (cd.parcelasPreferidas) {
            setParcelasPreferidas(Number(cd.parcelasPreferidas));
          }
          if (cd.contratoToken) setDocToken(cd.contratoToken);
          if (['assinado', 'pagamento_gerado', 'aprovada'].includes(c.status)) {
            setContratoAssinado(true);
          }
          if (cd.linkBoleto) {
            setLinkPagamento(cd.linkBoleto);
            setPaymentDueDate(cd.dataVencimento || '');
            setCheckoutId(cd.checkoutId || '');
          }

          // Posicionamento inteligente de esteira
          const hasValidBasicData = Boolean(
            (c.client_name || cd.nome) &&
            ((cd.cpf && cd.cpf.length >= 11) || (c.client_cpf_cnpj && String(c.client_cpf_cnpj).replace(/\D/g, '').length >= 11))
          );

          if (c.status === 'contrato_gerado' && cd.signUrl) {
            setStep(6);
          } else if (c.status === 'pagamento_gerado' && cd.linkBoleto) {
            setStep(6);
          } else if (cd.tipo && hasValidBasicData) {
            setStep(5);
          } else if (cd.logradouro && (cd.cpf || c.client_cpf_cnpj)) {
            setStep(3);
          } else {
            setStep(2);
          }

          loadedCotacaoIdRef.current = initialCotacaoId || null;
        }
      } catch (err) {
        console.error('Erro ao carregar continuidade da cotação:', err);
        setError('Não foi possível carregar os dados prévios da cotação.');
      } finally {
        setLoading(false);
      }
    }

    loadCotacao();
  }, [initialCotacaoId, getHeaders, ramoConfigOverride, resolvedRamoConfig]);

  // Atualizador de campo genérico
  function updateField(field: keyof DynamicFormState | string, value: any) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  // ------------------------------------------------------------------
  // 3. Integração com ClienteSearchSelector e ViaCEP
  // ------------------------------------------------------------------
  function handleSelectCliente(cliente: ClienteBuscaResult) {
    setSelectedCliente(cliente);
    setIsRenovacaoAtiva(false);

    const regKey = resolvedRamoConfig.registroProfissional?.key || 'oab';
    const regUfKey = resolvedRamoConfig.registroProfissional?.ufKey;
    const isAdvogado = resolvedRamoConfig.ramoId === 'rc-advogados';

    // Pega o registro específico do ramo (evita colocar OAB em CRM ou vice-versa)
    const regVal = (cliente as any)[regKey] || (isAdvogado ? cliente.oab : '') || '';
    const regUfVal = regUfKey ? ((cliente as any)[regUfKey] || '') : '';

    setForm((prev) => ({
      ...prev,
      nome: cliente.fullName || prev.nome,
      cpfCnpj: cliente.documentFormatted || maskCpfCnpj(cliente.documentNumber) || prev.cpfCnpj,
      email: cliente.email || prev.email,
      celular: cliente.phone ? maskPhone(cliente.phone) : prev.celular,
      registroProfissionalNumero: regVal || prev.registroProfissionalNumero,
      [regKey]: regVal || (prev as any)[regKey],
      ...(regUfKey && regUfVal ? { [regUfKey]: regUfVal, registroProfissionalUf: regUfVal } : {}),
      oab: isAdvogado ? (cliente.oab || prev.oab) : prev.oab,
      dataNascto: cliente.birthDate || prev.dataNascto,
      dataAtividade: cliente.dataAtividade || prev.dataAtividade,
      cep: cliente.address?.cep ? maskCep(cliente.address.cep) : prev.cep,
      logradouro: cliente.address?.logradouro || prev.logradouro,
      numero: cliente.address?.numero || prev.numero,
      complemento: cliente.address?.complemento || prev.complemento,
      bairro: cliente.address?.bairro || prev.bairro,
      cidade: cliente.address?.cidade || prev.cidade,
      uf: cliente.address?.uf || prev.uf,
      ...buildProfilePrefill(cliente.profile),
    }));
    if (cliente.address?.cep) {
      lastSearchedCepRef.current = cliente.address.cep.replace(/\D/g, '');
      setCepStatus('success');
    }
    applyClientePerfil(cliente.perfil);
  }

  // Perfil profissional vindo do cadastro (qualquer cotação, nova ou renovação). Só preenche o que o cadastro tem.
  function applyClientePerfil(perfil: ClienteBuscaResult['perfil']) {
    if (!perfil || Object.keys(perfil).length === 0) {
      setPerfilDoCadastro(false);
      return;
    }
    const titulos = ['Graduação', 'Especialização', 'Mestrado', 'Doutorado', 'Pós-Doutorado'];
    setForm((prev) => {
      const next: any = { ...prev };
      if (perfil.associadoEscritorio) {
        next.associadoEscritorio = perfil.associadoEscritorio;
        if (perfil.associadoEscritorio === 'Sim' && perfil.nomeEscritorio) {
          next.nomeEscritorio = perfil.nomeEscritorio;
          next.escritorioAssociado = perfil.nomeEscritorio;
        } else if (perfil.associadoEscritorio === 'Não') {
          next.nomeEscritorio = '';
          next.escritorioAssociado = 'Não associado';
        }
      }
      const titulo = perfil.titularidadeTipo || perfil.titularidade;
      if (titulo) {
        if (titulos.includes(titulo)) {
          next.titularidadeTipo = titulo;
          next.titularidade = titulo;
        } else {
          next.titularidadeTipo = 'Outro';
          next.titularidadeOutro = perfil.titularidadeOutro || titulo;
          next.titularidade = next.titularidadeOutro;
        }
      }
      if (perfil.faturamentoAntes) next.faturamentoAntes = formatMoneyInput(perfil.faturamentoAntes);
      if (perfil.faturamentoDepois) next.faturamentoDepois = formatMoneyInput(perfil.faturamentoDepois);
      if (perfil.atuacao?.length) {
        next.especialidades = perfil.atuacao;
        next.atuacao = perfil.atuacao;
      }
      if (perfil.ppeCargos) next.ppeCargos = perfil.ppeCargos;
      if (perfil.ppeRepresenta) next.ppeRepresenta = perfil.ppeRepresenta;
      if (perfil.ppeCargoSelect?.length) next.ppeCargoSelect = perfil.ppeCargoSelect;
      return next;
    });
    setPerfilDoCadastro(true);
  }

  // Documento completo e válido digitado direto no campo: consulta o cadastro e preenche, sem depender da caixa de busca.
  async function buscarClientePorDocumento(masked: string) {
    if (isClientRegistration || selectedCliente) return;
    const digits = somenteDigitos(masked);
    const valido = digits.length === 11 ? validarCpf(digits) : digits.length === 14 ? validarCnpj(digits) : false;
    if (!valido || cpfBuscadoRef.current === digits) return;
    cpfBuscadoRef.current = digits;
    try {
      const url = new URL('/api/clientes/busca', window.location.origin);
      url.searchParams.set('q', digits);
      if (adminSelectedPartnerId) url.searchParams.set('partnerId', adminSelectedPartnerId);
      if (productId) url.searchParams.set('productId', productId);
      if (resolvedRamoConfig.ramoId) url.searchParams.set('ramoId', resolvedRamoConfig.ramoId);
      const res = await fetch(url.toString());
      if (!res.ok) return;
      const data = (await res.json()) as { clients?: ClienteBuscaResult[] };
      const cliente = data.clients?.find((c) => somenteDigitos(c.documentNumber) === digits);
      if (cliente) handleSelectCliente(cliente);
    } catch (err) {
      console.warn('Consulta ao cadastro pelo documento falhou:', err);
    }
  }

  function handleApplyRenewal(renewal: RenewalData) {
    // Blindagem de segurança: rejeita renovações de outros ramos
    if (renewal.ramoId && renewal.ramoId !== resolvedRamoConfig.ramoId) {
      console.warn('Tentativa de aplicar renovação de ramo incompatível:', renewal.ramoId, 'no ramo:', resolvedRamoConfig.ramoId);
      return;
    }

    setIsRenovacaoAtiva(true);
    setForm((prev) => ({
      ...prev,
      isRenovacao: 'Sim',
      dataInicioVigencia:
        addDaysIso(renewal.vigenciaAnterior, 1) || renewal.dataInicioVigenciaSugerida || prev.dataInicioVigencia,
      seguradora: renewal.seguradora || prev.seguradora,
      vigencia: renewal.vigenciaAnterior || prev.vigencia,
      limite: renewal.limite || prev.limite,
      franquiaAnterior: renewal.franquia || prev.franquiaAnterior,
      premio: renewal.premio || prev.premio,
      dataRetroativa: renewal.dataRetroativa || prev.dataRetroativa,
      faturamentoAntes: renewal.faturamentoAntes ? formatMoneyInput(renewal.faturamentoAntes) : prev.faturamentoAntes,
      faturamentoDepois: renewal.faturamentoDepois ? formatMoneyInput(renewal.faturamentoDepois) : prev.faturamentoDepois,
      especialidades: renewal.atuacao && renewal.atuacao.length > 0 ? renewal.atuacao : prev.especialidades,
      atuacao: renewal.atuacao && renewal.atuacao.length > 0 ? renewal.atuacao : prev.atuacao,
      ppeCargos: renewal.ppeCargos || prev.ppeCargos,
      ppeRepresenta: renewal.ppeRepresenta || prev.ppeRepresenta,
      ppeCargoSelect: renewal.ppeCargoSelect && renewal.ppeCargoSelect.length > 0 ? renewal.ppeCargoSelect : prev.ppeCargoSelect,
    }));
  }

  function handleClearClienteSelection() {
    setSelectedCliente(null);
    setIsRenovacaoAtiva(false);
    setPerfilDoCadastro(false);
    cpfBuscadoRef.current = '';
    setForm((prev) => ({
      ...prev,
      ...PROFILE_PREFILL_DEFAULTS,
      isRenovacao: 'Não',
      seguradora: '',
      vigencia: '',
      limite: '',
      franquiaAnterior: '',
      premio: '',
      dataRetroativa: '',
      dataInicioVigencia: getTodayIsoDate(),
      registroProfissionalUf: 'SP',
    }));
    lastSearchedCepRef.current = '';
    setCepStatus('idle');
  }

  async function handleCepSearch(cepVal: string, force = false) {
    const rawCep = cepVal.replace(/\D/g, '');
    if (rawCep.length !== 8) {
      setCepStatus('idle');
      return;
    }

    if (!force && lastSearchedCepRef.current === rawCep) {
      return;
    }

    lastSearchedCepRef.current = rawCep;
    setLoadingCep(true);
    setCepStatus('loading');

    try {
      // 1. Consulta à rota de alta disponibilidade da aplicação (/api/cep/[cep])
      let endereco: {
        logradouro?: string;
        bairro?: string;
        cidade?: string;
        uf?: string;
      } | null = null;

      try {
        const res = await fetch(`/api/cep/${rawCep}`);
        if (res.ok) {
          const json = await res.json();
          if (json.ok && json.endereco) {
            endereco = json.endereco;
          }
        }
      } catch (errApi) {
        console.warn('API interna de CEP indisponível, tentando fallback direto:', errApi);
      }

      // 2. Fallback client-side direto para ViaCEP se a API interna falhar
      if (!endereco) {
        try {
          const resViaCep = await fetch(`https://viacep.com.br/ws/${rawCep}/json/`);
          if (resViaCep.ok) {
            const dataVia = await resViaCep.json();
            if (!dataVia.erro) {
              endereco = {
                logradouro: dataVia.logradouro,
                bairro: dataVia.bairro,
                cidade: dataVia.localidade,
                uf: dataVia.uf,
              };
            }
          }
        } catch {
          // Falha de rede/CORS no fallback
        }
      }

      if (endereco) {
        setForm((current) => ({
          ...current,
          cep: maskCep(cepVal),
          logradouro: endereco!.logradouro || current.logradouro,
          bairro: endereco!.bairro || current.bairro,
          cidade: endereco!.cidade || current.cidade,
          uf: (endereco!.uf || current.uf).toUpperCase(),
        }));
        setCepStatus('success');

        // Move suavemente o foco para o campo de número
        setTimeout(() => {
          numeroInputRef.current?.focus();
        }, 80);
      } else {
        setCepStatus('not_found');
      }
    } catch (err) {
      console.warn('Erro ao consultar CEP:', err);
      setCepStatus('error');
    } finally {
      setLoadingCep(false);
    }
  }

  // ------------------------------------------------------------------
  // 4. Cupom e Cálculo de Parcelamento Dinâmico
  // ------------------------------------------------------------------
  async function handleValidarCupom() {
    setCupomError('');
    setCupomDesconto(0);
    setCupomAplicado(false);

    const cleanCode = cupomCode.trim();
    if (!cleanCode) return;

    try {
      const res = await fetch('/api/portal/validar-cupom', {
        method: 'POST',
        headers: getHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ code: cleanCode }),
      });

      let data: any = null;
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        data = await res.json();
      } else {
        const text = await res.text();
        console.warn('Resposta não-JSON ao validar cupom:', res.status, text.slice(0, 100));
      }

      if (res.ok && data?.ok) {
        setCupomDesconto(Number(data.desconto) || 0);
        setCupomAplicado(true);
      } else {
        const errorMsg =
          data?.error ||
          (res.status === 401
            ? 'Sessão não autorizada ou expirada. Faça login novamente.'
            : res.status === 404
            ? 'Cupom inválido ou não encontrado.'
            : 'Cupom inválido ou expirado.');
        setCupomError(errorMsg);
      }
    } catch (err) {
      console.error('Falha de conexão ao validar cupom:', err);
      setCupomError('Erro de conexão ao validar cupom. Verifique se o servidor está ativo.');
    }
  }

  function handleRemoverCupom() {
    setCupomCode('');
    setCupomDesconto(0);
    setCupomAplicado(false);
    setCupomError('');
  }

  const modoTabela = fontePreco === 'tabela';
  const { descontoTravado, cupomDesabilitado: cupomBloqueadoPorDesconto } = estadoDescontoCupom(
    descontoPercentual,
    cupomAplicado
  );
  // Desconto exibido/consultado na grade: o do cupom (se aplicado) ou o do vendedor
  const descontoGrade = descontoDaGrade(descontoPercentual, cupomDesconto, descontosDisponiveis);

  const etapaPagamento = modoPreferenciaPagamento || contratoAssinado;

  // Ao chegar na etapa de pagamento, busca as opções congeladas da cotação (mesma leitura autorizada da cotação)
  useEffect(() => {
    if (!cotacaoId || !etapaPagamento) return;
    let cancelado = false;
    (async () => {
      try {
        const res = await fetch(`/api/cotacoes/${cotacaoId}?gradePagamento=1`, { headers: getHeaders() });
        const data = await res.json().catch(() => ({}));
        if (!cancelado) setOpcoesPagamentoCongeladas(Array.isArray(data?.gradePagamento) ? data.gradePagamento : null);
      } catch {
        if (!cancelado) setOpcoesPagamentoCongeladas(null);
      }
    })();
    return () => {
      cancelado = true;
    };
  }, [cotacaoId, etapaPagamento, getHeaders]);

  const getOpcoesParcelamento = useCallback(
    (plano: Plano): { qtd: number; valor: number; semJuros?: boolean }[] => {
      // Etapa de pagamento de cotação com snapshot: só as opções congeladas (exibido = cobrado).
      if (etapaPagamento && opcoesPagamentoCongeladas) {
        return opcoesPagamentoCongeladas.map((o) => ({ qtd: o.qtd, valor: o.valor, semJuros: o.semJuros }));
      }
      // Tabela: o servidor é a fonte do preço. Plano sem grade fica indisponível (nunca é precificado na tela).
      if (modoTabela) {
        return opcoesDaGrade(plano.precos, descontoGrade, parcelasPermitidas);
      }
      return calcularOpcoesParcelamentoForm(
        plano,
        descontoPercentual,
        cupomDesconto,
        resolvedRamoConfig.ramoId
      );
    },
    [etapaPagamento, opcoesPagamentoCongeladas, modoTabela, descontoGrade, parcelasPermitidas, descontoPercentual, cupomDesconto, resolvedRamoConfig.ramoId]
  );

  // Na tabela, plano escolhido que deixou de ter grade (ex.: mudou a faixa de desconto) é desmarcado
  useEffect(() => {
    if (modoTabela && planoSel && !planoDisponivelNaGrade(planoSel, fontePreco, descontoGrade)) {
      setPlanoSel(null);
      setParcelaSel(null);
    }
  }, [modoTabela, fontePreco, planoSel, descontoGrade]);

  // ------------------------------------------------------------------
  // Auto-seleciona à vista por padrão quando só houver 1 opção (ex: Plano 100k)
  // e mantém a seleção atualizada com o valor correto ao entrar no passo 5 ou mudar cupom
  // ------------------------------------------------------------------
  useEffect(() => {
    if (!planoSel || step < 5) return;
    const opcoes = getOpcoesParcelamento(planoSel);
    const novaSelecao = resolverSelecaoParcela(opcoes, parcelaSel);
    if (novaSelecao) {
      if (!parcelaSel || parcelaSel.qtd !== novaSelecao.qtd || Math.abs(parcelaSel.valor - novaSelecao.valor) > 0.001) {
        setParcelaSel(novaSelecao);
      }
    }
  }, [step, planoSel, getOpcoesParcelamento, parcelaSel]);

  // ------------------------------------------------------------------
  // 5. Navegação e Validação dos Passos
  // ------------------------------------------------------------------
  function handleNext() {
    setError('');

    // Passo 1: Seleção de Plano
    if (step === 1) {
      if (!planoSel) {
        setError('Por favor, selecione um plano e limite de cobertura antes de avançar.');
        return;
      }
    }

    // Passo 2: Dados do Segurado / Tomadora
    if (step === 2) {
      const isDo = !resolvedRamoConfig.registroProfissional;

      if (isDo) {
        if (!form.razaoSocialTomadora || !form.cnpjTomadora) {
          setError('Informe a Razão Social e o CNPJ da Sociedade Tomadora.');
          return;
        }
      } else {
        const regConfig = resolvedRamoConfig.registroProfissional;
        const regVal = form.registroProfissionalNumero || (form as any)[regConfig?.key || ''];
        if (regConfig?.required && !regVal) {
          setError(`Preencha o campo obrigatório de ${regConfig.label}.`);
          return;
        }
      }

      if (!form.nome || !form.cpfCnpj || !form.email || !form.celular) {
        setError('Preencha todos os dados pessoais obrigatórios (Nome, CPF/CNPJ, E-mail, Celular).');
        return;
      }

      const docDigits = somenteDigitos(form.cpfCnpj);
      const isDocValid = docDigits.length === 11 ? validarCpf(docDigits) : docDigits.length === 14 ? validarCnpj(docDigits) : false;
      if (!isDocValid) {
        setError('O CPF ou CNPJ informado é inválido. Verifique os números digitados.');
        return;
      }

      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(form.email.trim())) {
        setError('Por favor, informe um endereço de e-mail válido.');
        return;
      }

      const phoneDigits = somenteDigitos(form.celular);
      if (phoneDigits.length < 10 || phoneDigits.length > 11) {
        setError('Informe um número de celular válido com DDD (10 ou 11 dígitos).');
        return;
      }

      if (!form.dataNascto || !form.dataAtividade) {
        setError('Preencha a data de nascimento e o início da atividade profissional.');
        return;
      }

      if (!form.cep || !form.logradouro || !form.numero || !form.bairro || !form.cidade || !form.uf) {
        setError('Preencha os campos obrigatórios do endereço comercial / residencial.');
        return;
      }
    }

    // Passo 3: Perfil e Atuação
    if (step === 3) {
      if (form.isRenovacao === 'Sim') {
        if (!form.seguradora || !form.vigencia || !form.limite || !form.dataRetroativa) {
          setError('Preencha todas as informações do seguro anterior para a renovação.');
          return;
        }
      }

      if (!isVigenciaValida(resolveDataInicioVigencia(form, getTodayIsoDate()))) {
        setError(form.isRenovacao === 'Sim'
          ? 'Informe o término da vigência anterior completo (dia, mês e ano).'
          : 'Informe a data de início da vigência completa (dia, mês e ano).');
        return;
      }

      if (!isInicioVigenciaPermitido(form, getTodayIsoDate())) {
        setError('Seguro novo não pode ter vigência retroativa: a data de início deve ser hoje ou uma data futura.');
        return;
      }

      if (!isPlano100k) {
        if (form.associadoEscritorio === 'Sim' && (!form.nomeEscritorio || !form.nomeEscritorio.trim())) {
          const isMed = resolvedRamoConfig.ramoId === 'rc-medicos' || (resolvedRamoConfig as any).key === 'rc-medicos';
          const defaultError = isMed
            ? 'Por favor, informe o nome da clínica ou hospital ao qual o profissional é associado.'
            : 'Por favor, informe o nome do escritório ao qual o profissional é associado.';
          setError(resolvedRamoConfig.associacaoProfissional?.errorMessage || defaultError);
          return;
        }

        if (form.titularidadeTipo === 'Outro' && (!form.titularidadeOutro || !form.titularidadeOutro.trim())) {
          setError('Por favor, especifique a titularidade do profissional.');
          return;
        }

        if (resolvedRamoConfig.hasFaturamento) {
          if (!form.faturamentoAntes || !form.faturamentoDepois) {
            setError('Informe o faturamento bruto anual dos períodos indicados.');
            return;
          }
        }

        if (resolvedRamoConfig.especialidades && resolvedRamoConfig.especialidades.length > 0) {
          const isOutrosOuDentista = form.grupoTarifario === 'G1' || form.grupoTarifario === 'G2';
          if (!isOutrosOuDentista && form.especialidades.length === 0) {
            setError('Selecione ao menos uma especialidade ou área de atuação médica.');
            return;
          }
        }

        if (resolvedRamoConfig.hasPpe && form.ppeCargos === 'Sim' && form.ppeCargoSelect.length === 0) {
          setError('Selecione ao menos uma das funções públicas listadas para PPE.');
          return;
        }
      }
    }

    // Passo 4: Declarações & Underwriting
    if (step === 4) {
      // Validação do questionário dinâmico do ramo
      if (!isPlano100k && resolvedRamoConfig.requiresUnderwriting !== false) {
        const isMed = resolvedRamoConfig.ramoId === 'rc-medicos' || (resolvedRamoConfig as any).key === 'rc-medicos';
        if (isMed) {
          if (form.houveReclamacao === 'Sim' && (!form.detalhesReclamacao || !form.detalhesReclamacao.trim())) {
            setError('Justificativa obrigatória: forneça os detalhes da reclamação informada no histórico.');
            return;
          }
          if (form.conhecimentoFato === 'Sim' && (!form.detalhesFato || !form.detalhesFato.trim())) {
            setError('Justificativa obrigatória: forneça os detalhes do fato gerador informado no histórico.');
            return;
          }
        }

        for (const item of resolvedRamoConfig.questionarioRisco) {
          const resp = form[item.id] || 'Não';
          if (resp === 'Sim') {
            const detalhe = form[item.detailKey];
            if (!detalhe || !detalhe.trim()) {
              setError(`Justificativa obrigatória: forneça os detalhes para a pergunta "${item.question.slice(0, 60)}...".`);
              return;
            }
          }
        }
      }
    }

    setStep((prev) => Math.min(6, prev + 1));
    scrollToFormTop(formTopRef.current);
  }

  function handleBack() {
    setError('');
    setStep((prev) => Math.max(1, prev - 1));
    scrollToFormTop(formTopRef.current);
  }

  // ------------------------------------------------------------------
  // 6. Passo 5: Geração de Contrato (ZapSign) & Cotação no Backend
  // ------------------------------------------------------------------
  async function handleGerarContrato() {
    if (!planoSel || !parcelaSel) {
      setError('Selecione a cobertura e a condição de parcelamento.');
      return;
    }

    // Validação pré-flight dos dados fundamentais do proponente
    const docDigits = (form.cpfCnpj || '').replace(/\D/g, '');
    if (!form.nome || form.nome.trim().length < 2) {
      setError('Preencha o nome completo do proponente na etapa de identificação antes de avançar.');
      setStep(2);
      return;
    }

    if (docDigits.length !== 11 && docDigits.length !== 14) {
      setError('O CPF (11 dígitos) ou CNPJ (14 dígitos) do proponente é obrigatório e está incompleto.');
      setStep(2);
      return;
    }

    const cleanEmail = form.email ? form.email.trim().toLowerCase() : '';
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('O endereço de e-mail informado na etapa de identificação é inválido.');
      setStep(2);
      return;
    }

    if (!isInicioVigenciaPermitido(form, getTodayIsoDate())) {
      setError('Seguro novo não pode ter vigência retroativa: ajuste a data de início para hoje ou uma data futura.');
      setStep(3);
      return;
    }

    setLoading(true);
    setError('');
    setSuccess('');

    try {
      const maiorDesconto = Math.max(descontoPercentual, cupomDesconto);
      const celulaGrade = modoTabela ? planoSel.precos?.[String(descontoGrade)]?.[String(parcelaSel.qtd)] : undefined;
      const valorTotal = celulaGrade
        ? celulaGrade.total
        : Math.round(parseMoneyToFloat(planoSel.parcela) * (1 - maiorDesconto / 100) * 100) / 100;
      const valorParcela = celulaGrade
        ? celulaGrade.parcela
        : parcelaSel.qtd === 1 
        ? valorTotal 
        : (parcelaSel.valor > 0 ? parcelaSel.valor : Math.round((valorTotal / parcelaSel.qtd) * 100) / 100);

      const formatDateForIso = (dateStr: string) => {
        if (!dateStr) return null;
        try {
          const d = dateStr.includes('T') ? new Date(dateStr) : new Date(dateStr + 'T15:00:00Z');
          if (isNaN(d.getTime())) return null;
          return d.toISOString();
        } catch {
          return null;
        }
      };

      const regKey = resolvedRamoConfig.registroProfissional?.key || 'oab';
      const regUfKey = resolvedRamoConfig.registroProfissional?.ufKey || 'crmUf';
      const regNumero = form.registroProfissionalNumero || (form as any)[regKey] || form.oab || '';
      const regUf = form.registroProfissionalUf || (form as any)[regUfKey] || form.croUf || form.crmUf || 'SP';

      const inicioVigencia = resolveDataInicioVigencia(form, getTodayIsoDate());

      const payloadClientData: Record<string, any> = {
        ...form,
        cpf: docDigits,
        dataNascto: formatDateForIso(form.dataNascto),
        dataAtividade: formatDateForIso(form.dataAtividade),
        dataInicioVigencia: formatDateForIso(inicioVigencia),
        fimVigencia: calculatePolicyExpiryDate(inicioVigencia),
        vigencia: form.isRenovacao === 'Sim' && form.vigencia ? formatDateForIso(form.vigencia) : null,
        vigenciaAnterior: form.isRenovacao === 'Sim' && form.vigencia ? formatDateForIso(form.vigencia) : null,
        dataRetroativa: form.isRenovacao === 'Sim' && form.dataRetroativa ? formatDateForIso(form.dataRetroativa) : null,
        renovacao: form.isRenovacao === 'Sim',
        isRenovacao: form.isRenovacao,
        // Associação a escritório / clínica / hospital
        associadoEscritorio: form.associadoEscritorio || 'Não',
        nomeEscritorio: (form.nomeEscritorio || '').trim(),
        escritorioAssociado: form.associadoEscritorio === 'Sim' ? (form.nomeEscritorio || '').trim() : 'Não associado',
        associadoClinica: form.associadoEscritorio || 'Não',
        nomeClinica: (form.nomeEscritorio || '').trim(),
        nomeHospital: (form.nomeEscritorio || '').trim(),
        // Titularidade Profissional
        titularidade: form.titularidadeTipo === 'Outro'
          ? (form.titularidadeOutro || '').trim() || 'Outro'
          : (form.titularidadeTipo || form.titularidade || 'Graduação'),
        titularidadeTipo: form.titularidadeTipo || 'Graduação',
        titularidadeOutro: (form.titularidadeOutro || '').trim(),
        // Especialidades & Atuação unificadas
        especialidades: form.especialidades,
        atuacao: form.especialidades.length > 0 ? form.especialidades.join(':') : (form.atuacao.length > 0 ? form.atuacao.join(':') : ''),
        ppeCargoSelect: form.ppeCargoSelect.length > 0 ? form.ppeCargoSelect.join(',') : '0',
        tipo: planoSel.tipoDePlano,
        nomePlano: planoSel.nomeExibido,
        planoFranquia: planoSel.franquia,
        franquia: planoSel.franquia,
        valor: valorTotal,
        valorParcela: valorParcela,
        parcela: parcelaSel.qtd,
        parcela2X: planoSel.parcela2X,
        parcela3X: planoSel.parcela3X,
        parcela4X: planoSel.parcela4X,
        parcela5X: planoSel.parcela5X,
        parcela6X: planoSel.parcela6X,
        maxParcelas: planoSel.maxParcelas,
        formaPagamento: formaPagamento,
        billingType: formaPagamento,
        descontoManualPercent: descontoPercentual,
        descontoPercentual: maiorDesconto,
        cupomCodigo: cupomAplicado ? cupomCode : null,
        cupomDesconto: cupomDesconto,
        valorCobertura: planoSel.cobertura,
        // Metadados do Ramo
        ramoId: resolvedRamoConfig.ramoId,
        ramoName: resolvedRamoConfig.name,
        policyPrefix: resolvedRamoConfig.policyPrefix,
        registroProfissionalNumero: regNumero,
        registroProfissionalUf: regUf,
        [regKey]: regNumero,
        [regUfKey]: regUf,
        rqe: form.rqe || null,
        lgpd: 1,
      };

      if (form.grupoTarifario === 'G2') {
        payloadClientData.cro = regNumero;
        payloadClientData.croUf = regUf;
      } else if (form.grupoTarifario && form.grupoTarifario !== 'G2') {
        delete payloadClientData.cro;
        delete payloadClientData.croUf;
      }

      if (!resolvedRamoConfig.gruposTarifarios) {
        delete payloadClientData.grupoTarifario;
        delete payloadClientData.grupoTarifarioLabel;
        delete payloadClientData.grupo;
      }

      delete payloadClientData.cpfCnpj;

      const { cobertura: cleanCob } = sanitizePlanFinancials({
        planoNome: planoSel.nomeExibido || planoSel.tipoDePlano,
        cobertura: planoSel.cobertura,
        premio: valorTotal,
      });

      const cleanCalculatedCob = cleanCob > 0 ? cleanCob : parseMoneyToFloat(planoSel.cobertura);

      const clientToken = getClientSessionToken(docDigits);
      const payload = {
        cotacaoId: cotacaoId || undefined,
        clientName: form.nome.trim(),
        clientCpfCnpj: docDigits,
        clientEmail: cleanEmail || undefined,
        clientPhone: (form.celular || '').replace(/\D/g, '') || undefined,
        productId: productId || resolvedRamoConfig.ramoId,
        importanciaSegurada: cleanCalculatedCob > 0 ? cleanCalculatedCob : undefined,
        clientData: payloadClientData,
        adminSelectedPartnerId,
        clientSessionToken: clientToken || undefined,
      };

      // 1. Salva ou atualiza a cotação
      const res = await fetch('/api/cotacoes', {
        method: 'POST',
        headers: getHeaders({
          'Content-Type': 'application/json',
          ...(clientToken ? { 'x-client-session-token': clientToken } : {}),
        }),
        body: JSON.stringify(payload),
      });
      const data = await res.json();

      if (!res.ok) {
        setError(data.error || 'Erro ao registrar cotação.');
        setLoading(false);
        return;
      }

      if (data.clientSessionToken) {
        setClientSessionToken(docDigits, data.clientSessionToken);
      }

      if (publicToken) {
        clearLocalDraft(publicToken);
      }
      // A cotação real passa a existir: o rascunho do servidor deixa de ser necessário.
      serverDraft.close();

      // Se houver conflito de duplicidade cadastral, interrompe o avanço e exibe tela de segurança LGPD
      if (data.duplicateConflict || data.cotacao?.status === 'pendente_duplicidade') {
        setCotacaoId(data.cotacao.id);
        setDuplicatePendingAlert(true);
        setLoading(false);
        return;
      }

      const id = data.cotacao.id;
      setCotacaoId(id);

      // 2. Dispara geração de contrato no ZapSign
      const zapRes = await fetch(`/api/portal/cotacoes/${id}/gerar-contrato`, {
        method: 'POST',
        headers: getHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ forceRecreate: true }),
      });
      const zapData = await zapRes.json();

      if (zapRes.ok && zapData.ok) {
        setSignUrl(zapData.signUrl);
        if (zapData.signUrlCorretora) setSignUrlCorretora(zapData.signUrlCorretora);
        if (zapData.signUrlProponente) setSignUrlProponente(zapData.signUrlProponente);
        if (zapData.statusAssinatura) setStatusAssinatura(zapData.statusAssinatura);
        if (zapData.totalAssinaturas) {
          setTotalAssinaturas(Number(zapData.totalAssinaturas));
        } else if (zapData.signUrlCorretora || zapData.contratoModo === 'dynamic_pdf' || resolvedRamoConfig.ramoId === 'rc-medicos') {
          setTotalAssinaturas(2);
        } else {
          setTotalAssinaturas(1);
        }
        setDocToken(zapData.docToken);
        setStep(6);
        scrollToFormTop(formTopRef.current);
      } else {
        setError(zapData.error || 'Erro ao gerar o contrato no ZapSign.');
      }
    } catch {
      setError('Erro de comunicação com o servidor ao gerar contrato.');
    } finally {
      setLoading(false);
    }
  }

  // ------------------------------------------------------------------
  // 7. Passo 6: Assinatura e Fatura Asaas
  // ------------------------------------------------------------------
  async function handleCopySignUrl() {
    const targetUrl = signUrlProponente || signUrl;
    if (!targetUrl) return;
    try {
      await navigator.clipboard.writeText(targetUrl);
      setCopiedSignUrl(true);
      setTimeout(() => setCopiedSignUrl(false), 2500);
    } catch (err) {
      console.warn('Falha ao copiar link ZapSign:', err);
    }
  }

  async function handleCopyPaymentUrl() {
    if (!linkPagamento) return;
    try {
      await navigator.clipboard.writeText(linkPagamento);
      setCopiedPaymentUrl(true);
      setTimeout(() => setCopiedPaymentUrl(false), 2500);
    } catch (err) {
      console.warn('Falha ao copiar link de pagamento:', err);
    }
  }

  async function handleVerificarAssinatura() {
    if (!cotacaoId) return;

    setVerificandoAssinatura(true);
    setError('');

    try {
      const res = await fetch(`/api/portal/cotacoes/${cotacaoId}/verificar-assinatura`, {
        method: 'POST',
        headers: getHeaders(),
      });
      const data = await res.json();

      if (data.ok) {
        if (data.signUrlCorretora) setSignUrlCorretora(data.signUrlCorretora);
        if (data.signUrlProponente) setSignUrlProponente(data.signUrlProponente);
        if (data.statusAssinatura) setStatusAssinatura(data.statusAssinatura);
        if (data.totalAssinaturas) setTotalAssinaturas(Number(data.totalAssinaturas));

        // Cenário 1: 100% concluído
        if (data.assinado) {
          setContratoAssinado(true);
          setModoPreferenciaPagamento(false);
          setModalParcialAberto(false);
          setSuccess(data.totalAssinaturas === 1 ? 'Contrato assinado com sucesso pelo cliente!' : 'Contrato assinado com sucesso por ambas as partes!');

          if (data.linkBoleto) {
            setLinkPagamento(data.linkBoleto);
            setCheckoutId(data.checkoutId || '');
            setPaymentDueDate(data.dueDate || '');
            setPaymentBlockedReason(null);
          } else if (data.paymentError) {
            setPaymentBlockedReason(data.paymentError);
          } else {
            await handleGerarPagamento();
          }
        }
        // Cenário 2: Falta Corretora assinar (Proponente já assinou)
        else if (data.statusAssinatura === 'falta_corretora' || (data.podeSalvarPreferencia && !data.assinado)) {
          setStatusAssinatura('falta_corretora');
          setModalParcialAberto(true);
          setModoPreferenciaPagamento(true);
        }
        // Cenário 3: Pendente do proponente ou expirado
        else {
          if (data.expirado) {
            setError(data.message || 'O prazo de 7 dias para assinatura expirou. É necessário regerar a minuta.');
          } else {
            setError(data.message || data.error || 'O contrato ainda não consta como assinado no ZapSign. Finalize a assinatura no painel.');
          }
        }
      } else {
        setError(data.message || data.error || 'Erro ao verificar assinatura no ZapSign.');
      }
    } catch {
      setError('Erro ao verificar assinatura.');
    } finally {
      setVerificandoAssinatura(false);
    }
  }

  async function handleSalvarPreferenciaPagamento() {
    if (!cotacaoId) return;

    setSalvandoPreferencia(true);
    setError('');

    try {
      const res = await fetch(`/api/portal/cotacoes/${cotacaoId}/salvar-preferencia-pagamento`, {
        method: 'POST',
        headers: getHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          billingType: formaPagamento,
          parcelas: parcelaSel?.qtd || 1,
        }),
      });
      const data = await res.json();

      if (res.ok && data.ok) {
        setPreferenciaSalvaComSucesso(true);
        setFormaPagamentoPreferida(data.formaPagamentoPreferida || formaPagamento);
        setParcelasPreferidas(data.parcelasPreferidas || parcelaSel?.qtd || 1);
        setSuccess('Preferência registrada com sucesso! Assim que a Corretora assinar o contrato, a sua fatura será gerada automaticamente e enviada para o seu e-mail.');

        // Se o backend tiver retornado fatura (caso ambas assinaturas tenham sido concluídas no ínterim):
        if (data.linkBoleto) {
          setContratoAssinado(true);
          setModoPreferenciaPagamento(false);
          setLinkPagamento(data.linkBoleto);
          setCheckoutId(data.checkoutId || '');
          setPaymentDueDate(data.dueDate || '');
          setPaymentBlockedReason(null);
        }
      } else {
        setError(data.error || 'Falha ao salvar preferência de pagamento.');
      }
    } catch {
      setError('Erro ao salvar preferência de pagamento.');
    } finally {
      setSalvandoPreferencia(false);
    }
  }

  async function handleGerarPagamento() {
    if (gerandoPagamento) return;
    setGerandoPagamento(true);
    try {
      const res = await fetch(`/api/portal/cotacoes/${cotacaoId}/gerar-pagamento`, {
        method: 'POST',
        headers: getHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ billingType: formaPagamento }),
      });
      const data = await res.json();

      if (res.ok && data.ok) {
        setLinkPagamento(data.linkBoleto);
        setPaymentDueDate(data.dueDate);
        setCheckoutId(data.checkoutId);
        setPaymentBlockedReason(null);
      } else {
        const errMsg = data.error || 'Falha ao emitir a fatura no Asaas.';
        setError(errMsg);
        setPaymentBlockedReason(errMsg);
      }
    } catch {
      setError('Erro ao gerar pagamento no Asaas.');
    } finally {
      setGerandoPagamento(false);
    }
  }

  // Handlers para Seleção Múltipla
  const handleToggleEspecialidade = (key: string) => {
    const current = [...form.especialidades];
    const idx = current.indexOf(key);
    if (idx > -1) {
      current.splice(idx, 1);
    } else {
      current.push(key);
    }
    setForm((prev) => ({
      ...prev,
      especialidades: current,
      atuacao: current,
    }));
  };

  const handleTogglePpe = (id: string) => {
    const current = [...form.ppeCargoSelect];
    const idx = current.indexOf(id);
    if (idx > -1) {
      current.splice(idx, 1);
    } else {
      current.push(id);
    }
    updateField('ppeCargoSelect', current);
  };

  // ------------------------------------------------------------------
  // RENDERIZAÇÃO PRINCIPAL DO COMPONENTE
  // ------------------------------------------------------------------
  const inicioVigenciaEfetivo = resolveDataInicioVigencia(form, getTodayIsoDate());

  return (
    <div ref={formTopRef} className="w-full scroll-mt-24">
      {duplicatePendingAlert ? (
        <div className="card bg-white border border-amber-200 rounded-2xl p-6 sm:p-8 shadow-sm text-center max-w-xl mx-auto my-8 space-y-4">
          <div className="w-14 h-14 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center mx-auto border border-amber-200 shadow-2xs">
            <ShieldCheck className="w-7 h-7" />
          </div>
          <h3 className="text-lg font-bold text-gray-900">Proposta Enviada para Validação Cadastral</h3>
          <p className="text-sm text-gray-600 leading-relaxed">
            Por questões de segurança e proteção cadastral (LGPD), identificamos um registro prévio associado a este documento.
          </p>
          <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 text-left space-y-1.5">
            <p className="font-semibold">O que acontece agora?</p>
            <p className="text-amber-800">
              O corretor responsável pelo seu link foi notificado e fará a conferência das informações para validar a proposta e liberar a emissão do contrato para assinatura.
            </p>
          </div>
          <p className="text-xs text-gray-500">Você receberá atualizações no seu e-mail informado.</p>
        </div>
      ) : (
        <>
          {hasRestoredDraft && (
            <div className="mb-6 p-4 rounded-xl bg-blue-50 border border-blue-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-blue-900 shadow-2xs">
              <div className="flex items-center gap-2.5">
                <span className="w-2.5 h-2.5 rounded-full bg-blue-600 animate-pulse shrink-0" />
                <span>
                  <strong>Preenchimento recuperado:</strong> Restauramos os dados salvos automaticamente neste navegador.
                </span>
              </div>
              <button
                type="button"
                onClick={handleClearDraft}
                className="inline-flex min-h-11 items-center text-xs font-bold text-blue-700 hover:text-blue-900 underline underline-offset-2 self-start sm:self-auto cursor-pointer"
              >
                Limpar rascunho e recomeçar
              </button>
            </div>
          )}

          {isInternalDraftFlow && !cotacaoId && step >= 2 && step <= 5 && (serverDraft.lastSavedAt || serverDraft.restored) && (
            <div className="mb-6 p-3 rounded-xl bg-gray-50 border border-gray-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-gray-700">
              <span>
                {serverDraft.restored ? <strong>Rascunho retomado.</strong> : <strong>Rascunho salvo.</strong>}{' '}
                {serverDraft.lastSavedAt && (
                  <>Última gravação às {serverDraft.lastSavedAt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}. </>
                )}
                Você pode sair e continuar depois em Cotações.
              </span>
              <button
                type="button"
                onClick={handleDiscardServerDraft}
                className="inline-flex min-h-11 items-center text-xs font-bold text-gray-600 hover:text-red-700 underline underline-offset-2 self-start sm:self-auto cursor-pointer"
              >
                Descartar rascunho
              </button>
            </div>
          )}

          {/* Indicador de Passos da Esteira */}
      {(() => {
        const etapas = [
          { num: 1, label: 'Cobertura', icon: ShieldCheck },
          { num: 2, label: resolvedRamoConfig.registroProfissional ? 'Segurado' : 'Tomadora', icon: resolvedRamoConfig.registroProfissional ? FileText : Building2 },
          { num: 3, label: 'Perfil', icon: SlidersHorizontal },
          { num: 4, label: 'Declarações', icon: AlertCircle },
          { num: 5, label: 'Pagamento', icon: DollarSign },
          { num: 6, label: 'Assinatura', icon: CreditCard },
        ];
        const atual = etapas.find((e) => e.num === step) ?? etapas[0];
        return (
          <nav aria-label="Etapas da cotação" className="mb-8 border-b border-gray-200 pb-4">
            <p className="md:hidden mb-3 text-sm font-bold text-primary">
              Etapa {atual.num} de {etapas.length}: {atual.label}
            </p>
            <ol className="flex items-center">
              {etapas.map((s, i) => {
                const isCurrent = step === s.num;
                const isCompleted = step > s.num;
                const ultimo = i === etapas.length - 1;
                const bolha = (
                  <span
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold transition-colors ${
                      isCurrent
                        ? 'bg-primary text-white ring-2 ring-primary/20'
                        : isCompleted
                        ? 'bg-emerald-600 text-white'
                        : 'border border-gray-300 bg-gray-100 text-gray-600'
                    }`}
                  >
                    {isCompleted ? <Check className="h-4 w-4" aria-hidden="true" /> : s.num}
                  </span>
                );
                const rotulo = (
                  <span
                    className={`hidden md:inline text-sm ${
                      isCurrent ? 'font-bold text-primary' : isCompleted ? 'font-medium text-emerald-800' : 'font-medium text-gray-600'
                    }`}
                  >
                    {s.label}
                  </span>
                );
                return (
                  <li key={s.num} className={`flex items-center ${ultimo ? '' : 'flex-1'}`}>
                    {isCompleted ? (
                      <button
                        type="button"
                        onClick={() => {
                          setError('');
                          setStep(s.num);
                          scrollToFormTop(formTopRef.current);
                        }}
                        className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg pr-1 hover:underline"
                        aria-label={`Voltar para a etapa ${s.num}: ${s.label}`}
                      >
                        {bolha}
                        {rotulo}
                      </button>
                    ) : (
                      <span className="flex min-h-11 items-center gap-2" aria-current={isCurrent ? 'step' : undefined}>
                        {bolha}
                        {rotulo}
                      </span>
                    )}
                    {!ultimo && (
                      <span aria-hidden="true" className={`mx-2 h-px flex-1 md:mx-3 ${isCompleted ? 'bg-emerald-500' : 'bg-gray-200'}`} />
                    )}
                  </li>
                );
              })}
            </ol>
          </nav>
        );
      })()}

      {/* ================================================================== */}
      {/* PASSO 1: PLANOS E COBERTURAS DO RAMO                               */}
      {/* ================================================================== */}
      {step === 1 && (
        <div className="card space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-gray-100 pb-4">
            <div>
              <div className="flex items-center space-x-2">
                <h3 className="text-lg font-bold text-primary">1. Seleção de Plano e Cobertura</h3>
                <span className="text-xs px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold">
                  {resolvedRamoConfig.shortName || resolvedRamoConfig.name}
                </span>
              </div>
              <p className="text-xs text-gray-500 mt-0.5">
                {isClientRegistration
                  ? 'Selecione o limite de indenização desejado para sua proteção.'
                  : 'Selecione o limite de indenização desejado e aplique descontos comerciais autorizados.'}
              </p>
            </div>

            {/* Controle de Desconto Comercial */}
            <div className="flex items-center space-x-2">
              {isClientRegistration ? (
                descontoPercentual > 0 && (
                  <div className="flex items-center space-x-1.5 bg-emerald-50 border border-emerald-200 px-3 py-1.5 rounded-xl shadow-2xs">
                    <Tag className="w-3.5 h-3.5 text-emerald-600" />
                    <span className="text-xs font-bold text-emerald-800">
                      {descontoPercentual}% de desconto exclusivo já aplicado
                    </span>
                  </div>
                )
              ) : descontoPercentual > 0 ? (
                <div className="flex items-center space-x-1.5 bg-emerald-50 border border-emerald-200 pl-3 pr-1.5 py-1.5 rounded-xl shadow-2xs">
                  <span className="text-xs font-bold text-emerald-800 flex items-center space-x-1.5">
                    <Tag className="w-3.5 h-3.5 text-emerald-600" />
                    <span>{descontoPercentual}% OFF aplicado</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setIsDescontoDrawerOpen(true)}
                    className="p-1 rounded-lg text-emerald-700 hover:bg-emerald-100 transition-colors cursor-pointer"
                    title={commissionRate !== null ? 'Ajustar desconto e simular comissão' : 'Ajustar desconto'}
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDescontoPercentual(0);
                      setParcelaSel(null);
                    }}
                    className="p-1 rounded-lg text-gray-400 hover:text-rose-600 transition-colors cursor-pointer"
                    title="Remover desconto"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setIsDescontoDrawerOpen(true)}
                  className="btn btn-secondary text-xs px-3.5 py-2 flex items-center space-x-2 border-emerald-300 text-emerald-800 hover:bg-emerald-50 bg-emerald-50/40 transition-colors cursor-pointer"
                >
                  <Tag className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Aplicar Desconto (Até 40%)</span>
                </button>
              )}
            </div>
          </div>

          {/* Seletor de Categoria Profissional / Especialidade de Saúde (Grupos G1 a G8) */}
          {resolvedRamoConfig.gruposTarifarios && resolvedRamoConfig.gruposTarifarios.length > 0 && (
            <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 sm:p-5 space-y-3.5">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5">
                <div>
                  <label className="text-xs font-bold uppercase tracking-wider text-primary block">
                    {resolvedRamoConfig.gruposTarifariosLabel || 'Categoria Profissional / Especialidade de Saúde'} *
                  </label>
                  <span className="text-xs text-gray-500 font-medium">
                    Selecione a categoria de atuação para calcular a tabela de coberturas (250k, 500k e 1M).
                  </span>
                </div>
                {form.grupoTarifario && (
                  <span className="text-xs font-bold px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-800 self-start sm:self-auto border border-emerald-200">
                    Grupo Ativo: {form.grupoTarifario}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                {resolvedRamoConfig.gruposTarifarios.map((grupo) => {
                  const isSelected = form.grupoTarifario === grupo.id;
                  return (
                    <button
                      key={grupo.id}
                      type="button"
                      onClick={() => handleSelectGrupoTarifario(grupo.id)}
                      className={`text-left p-3 rounded-xl border-2 transition-all cursor-pointer flex flex-col justify-between ${
                        isSelected
                          ? 'border-emerald-600 bg-emerald-50/70 shadow-xs ring-2 ring-emerald-500/20'
                          : 'border-gray-200 bg-white hover:border-emerald-300 hover:bg-gray-50'
                      }`}
                    >
                      <div>
                        <div className="flex items-center justify-between gap-1 mb-1">
                          <span
                            className={`text-xs font-mono font-bold px-2 py-0.5 rounded ${
                              isSelected ? 'bg-emerald-600 text-white' : 'bg-gray-100 text-gray-700'
                            }`}
                          >
                            {grupo.id}
                          </span>
                          {grupo.isCirurgico && (
                            <span className="text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                              Cirúrgico
                            </span>
                          )}
                        </div>
                        <h5 className="text-xs font-bold text-gray-900 leading-snug">
                          {grupo.label.replace(/^G\d+:\s*/, '')}
                        </h5>
                        {grupo.description && (
                          <p className="text-xs text-gray-500 mt-1 leading-tight line-clamp-2">
                            {grupo.description}
                          </p>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Lista Dinâmica de Planos */}
          {loadingPlanos ? (
            <div className="py-12 text-center text-gray-500 flex flex-col items-center justify-center space-y-3">
              <Loader2 className="w-8 h-8 animate-spin text-emerald-600" />
              <p className="text-sm font-medium text-gray-600">Carregando catálogo de coberturas...</p>
            </div>
          ) : planos.length === 0 ? (
            <div className="p-8 text-center text-gray-500 border border-dashed border-gray-300 rounded-xl bg-gray-50">
              <p className="text-sm font-medium text-gray-700">Nenhum plano disponível no momento.</p>
              <button
                type="button"
                onClick={() => loadPlanos()}
                className="btn btn-secondary text-xs mt-3 cursor-pointer"
              >
                Tentar novamente
              </button>
            </div>
          ) : (
            <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
              {planos.map((plano) => {
                const isSelected = planoSel?.tipoDePlano === plano.tipoDePlano;
                const vOriginal = parseMoneyToFloat(plano.parcela);
                const indisponivel = !planoDisponivelNaGrade(plano, fontePreco, descontoGrade);
                const vDescontado = modoTabela
                  ? plano.precos?.[String(descontoGrade)]?.['1']?.total ?? 0
                  : Math.round(vOriginal * (1 - descontoPercentual / 100) * 100) / 100;
                const vCheioTabela = modoTabela ? plano.precos?.['0']?.['1']?.total ?? 0 : vOriginal;
                const maiorQtdGrade = modoTabela
                  ? Math.max(1, ...parcelasPermitidas.filter((n) => plano.precos?.[String(descontoGrade)]?.[String(n)]))
                  : 6;
                const vDescontadoFormatado = formatCurrencyBRL(vDescontado);

                return (
                  <div
                    key={plano.tipoDePlano}
                    aria-disabled={indisponivel}
                    onClick={() => {
                      if (indisponivel) return;
                      setPlanoSel(plano);
                      setParcelaSel(null);
                    }}
                    className={`border-2 rounded-xl p-5 transition-all flex flex-col justify-between ${
                      indisponivel
                        ? 'border-gray-200 bg-gray-50 opacity-60 cursor-not-allowed'
                        : 'cursor-pointer hover:-translate-y-1 hover:shadow-md'
                    } ${
                      isSelected
                        ? 'border-emerald-500 bg-emerald-50/40 shadow-sm ring-2 ring-emerald-500/20'
                        : 'border-gray-200 bg-white hover:border-gray-300'
                    }`}
                  >
                    <div>
                      <div className="flex justify-between items-start">
                        <h4 className="font-bold text-base text-gray-900">{plano.nomeExibido}</h4>
                        {descontoPercentual > 0 && (
                          <span className="text-xs font-extrabold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 tracking-tight">
                            -{descontoPercentual}%
                          </span>
                        )}
                      </div>
                      <div className="mt-2 text-2xl font-black text-emerald-600">{plano.cobertura}</div>
                      <div className="text-xs font-medium text-gray-500 mt-1 uppercase tracking-wide">
                        Limite Máximo de Indenização (LMI)
                      </div>
                    </div>

                    <div className="mt-5 border-t border-gray-100 pt-4 text-sm space-y-2">
                      <div className="flex justify-between items-center">
                        <span className="text-gray-500 text-xs font-medium">Franquia</span>
                        <span className="font-semibold text-gray-900">{plano.franquia}</span>
                      </div>
                      {indisponivel ? (
                        <p className="text-xs font-semibold text-amber-800">{AVISO_PLANO_INDISPONIVEL}</p>
                      ) : (<>
                      <div className="flex justify-between items-center">
                        <span className="text-gray-500 text-xs font-medium">Valor à vista</span>
                        {descontoGrade > 0 ? (
                          <div className="text-right flex items-baseline justify-end">
                            <span className="line-through text-gray-400 text-xs font-medium mr-2">
                              {modoTabela ? formatCurrencyBRL(vCheioTabela) : plano.parcela}
                            </span>
                            <span className="font-black text-emerald-600 text-base">
                              {vDescontadoFormatado}
                            </span>
                          </div>
                        ) : (
                          <span className="font-bold text-emerald-600">{modoTabela ? vDescontadoFormatado : plano.parcela}</span>
                        )}
                      </div>

                      {modoTabela ? (
                        maiorQtdGrade > 1 && (
                          <div className="text-xs text-gray-500 text-right font-medium">
                            ou até {maiorQtdGrade}x de {formatCurrencyBRL(plano.precos?.[String(descontoGrade)]?.[String(maiorQtdGrade)]?.parcela ?? 0)}
                          </div>
                        )
                      ) : (
                        String(plano.tipoDePlano || '').toLowerCase() !== '100k' && (
                          <div className="text-xs text-gray-500 text-right font-medium">
                            ou até 6x de aprox. {formatCurrencyBRL(vDescontado / 6)}
                          </div>
                        )
                      )}
                      </>)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-4 border-t border-gray-100">
            <div>
              {descontoPercentual > 0 ? (
                <div className="flex items-center space-x-2 text-xs text-emerald-800 bg-emerald-50 px-3 py-1.5 rounded-lg border border-emerald-200">
                  <Percent className="w-3.5 h-3.5 text-emerald-600" />
                  <span>
                    Desconto de <strong>{descontoPercentual}%</strong> aplicado a todos os planos.
                  </span>
                  {!isClientRegistration && (
                    <button
                      type="button"
                      onClick={() => setIsDescontoDrawerOpen(true)}
                      className="underline font-bold hover:text-emerald-950 ml-1 cursor-pointer"
                    >
                      {commissionRate !== null ? 'Ver Comissão' : 'Ver desconto'}
                    </button>
                  )}
                </div>
              ) : !isClientRegistration ? (
                <span className="text-xs text-gray-500">
                  Você pode aplicar até 40% de desconto comercial nesta proposta.
                </span>
              ) : null}
            </div>

            <button
              onClick={handleNext}
              disabled={!planoSel}
              className="btn btn-primary flex items-center justify-center space-x-2 cursor-pointer"
            >
              <span>Avançar</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* ================================================================== */}
      {/* PASSO 2: DADOS DO PROPONENTE / TOMADORA & ENDEREÇO                 */}
      {/* ================================================================== */}
      {step === 2 && (
        <div className="card space-y-6">
          <h3 className="text-lg font-bold text-primary">
            2. Dados do Proponente / {resolvedRamoConfig.registroProfissional ? 'Segurado' : 'Empresa Tomadora'}
          </h3>

          {/* Seletor Inteligente de Clientes (Disponível exclusivamente para corretores/vendedores no portal ou admin) */}
          {!isClientRegistration && (
            <ClienteSearchSelector
              adminSelectedPartnerId={adminSelectedPartnerId}
              publicToken={publicToken}
              productId={productId}
              ramoId={resolvedRamoConfig.ramoId}
              selectedCliente={selectedCliente}
              isRenovacaoAtiva={isRenovacaoAtiva}
              initialCpf={effectiveInitialCpf}
              autoApplyRenewal={effectiveInitialRenovacao}
              onSelectCliente={handleSelectCliente}
              onApplyRenewal={handleApplyRenewal}
              onClearSelection={handleClearClienteSelection}
            />
          )}

          {/* Bloco D&O: Sociedade Tomadora PJ */}
          {!resolvedRamoConfig.registroProfissional && (
            <div className="border-t border-gray-200 pt-6 space-y-4">
              <div className="flex items-center space-x-2 border-b border-gray-200 pb-2">
                <Building2 className="w-4 h-4 text-primary" />
                <h4 className="font-bold text-sm text-gray-900">Dados da Sociedade Tomadora (Pessoa Jurídica)</h4>
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <label className="block">
                  <span className="field-label">Razão Social da Tomadora *</span>
                  <input
                    required
                    value={form.razaoSocialTomadora}
                    onChange={(e) => updateField('razaoSocialTomadora', e.target.value)}
                    className="form-input"
                    placeholder="Razão social completa da empresa tomadora"
                  />
                </label>

                <label className="block">
                  <span className="field-label">CNPJ da Sociedade Tomadora *</span>
                  <input
                    required
                    value={form.cnpjTomadora}
                    onChange={(e) => updateField('cnpjTomadora', maskCpfCnpj(e.target.value))}
                    className="form-input"
                    placeholder="00.000.000/0000-00"
                  />
                </label>

                <label className="block">
                  <span className="field-label">Ativo Total da Sociedade</span>
                  <input
                    value={form.ativoTotal}
                    onChange={(e) => updateField('ativoTotal', formatMoneyInput(e.target.value))}
                    className="form-input"
                    placeholder="R$ 0,00"
                  />
                  <span className="text-xs text-gray-500 mt-1 block">Conforme último balanço encerrado</span>
                </label>

                <label className="block">
                  <span className="field-label">Receita Operacional Bruta Anual</span>
                  <input
                    value={form.faturamentoAnual}
                    onChange={(e) => updateField('faturamentoAnual', formatMoneyInput(e.target.value))}
                    className="form-input"
                    placeholder="R$ 0,00"
                  />
                  <span className="text-xs text-gray-500 mt-1 block">Faturamento bruto anual acumulado</span>
                </label>
              </div>
            </div>
          )}

          {/* Dados Pessoais do Representante / Profissional Segurado */}
          <div className="grid gap-5 md:grid-cols-2">
            <label className="block">
              <span className="field-label">Nome Completo *</span>
              <input
                required
                value={form.nome}
                onChange={(e) => updateField('nome', e.target.value)}
                className="form-input"
                placeholder="Nome completo do proponente"
              />
            </label>

            <label className="block">
              <span className="field-label">CPF / CNPJ *</span>
              <input
                required
                inputMode="numeric"
                value={form.cpfCnpj}
                onChange={(e) => {
                  const masked = maskCpfCnpj(e.target.value);
                  updateField('cpfCnpj', masked);
                  void buscarClientePorDocumento(masked);
                }}
                className="form-input"
                placeholder="000.000.000-00"
              />
            </label>

            <label className="block">
              <span className="field-label">E-mail Principal *</span>
              <input
                type="email"
                required
                value={form.email}
                onChange={(e) => updateField('email', e.target.value)}
                className="form-input"
                placeholder="exemplo@email.com"
              />
            </label>

            <label className="block">
              <span className="field-label">Celular / WhatsApp *</span>
              <input
                type="tel"
                inputMode="tel"
                required
                value={form.celular}
                onChange={(e) => updateField('celular', maskPhone(e.target.value))}
                className="form-input"
                placeholder="(00) 00000-0000"
              />
            </label>

            <label className="block">
              <span className="field-label">Website / Perfil Profissional (Opcional)</span>
              <input
                value={form.website || ''}
                onChange={(e) => updateField('website', e.target.value)}
                className="form-input"
                placeholder="Ex: www.clinica.med.br ou @perfil"
              />
            </label>

            {/* Conselho de Classe Dinâmico Contextualizado ao Ramo e Grupo */}
            {resolvedRamoConfig.registroProfissional && (() => {
              const grupoAtivo = resolvedRamoConfig.gruposTarifarios?.find((g) => g.id === form.grupoTarifario);
              const labelEfetivo = grupoAtivo?.registroLabel || resolvedRamoConfig.registroProfissional.label;
              const placeholderEfetivo = grupoAtivo?.registroPlaceholder || resolvedRamoConfig.registroProfissional.placeholder;
              const isDentista = form.grupoTarifario === 'G2';
              const isOutrosSaude = form.grupoTarifario === 'G1';

              return (
                <>
                  {resolvedRamoConfig.registroProfissional.ufKey ? (
                    <div className="grid grid-cols-3 gap-2">
                      <label className="block col-span-2">
                        <span className="field-label">{labelEfetivo} *</span>
                        <input
                          required={resolvedRamoConfig.registroProfissional.required}
                          value={form.registroProfissionalNumero || (form as any)[resolvedRamoConfig.registroProfissional.key] || ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            updateField('registroProfissionalNumero', val);
                            updateField(resolvedRamoConfig.registroProfissional!.key, val);
                            if (isDentista) updateField('cro', val);
                          }}
                          className="form-input"
                          placeholder={placeholderEfetivo}
                        />
                      </label>

                      <label className="block">
                        <span className="field-label">UF</span>
                        <select
                          value={form.registroProfissionalUf || (form as any)[resolvedRamoConfig.registroProfissional.ufKey] || (isDentista ? form.croUf : '') || 'SP'}
                          onChange={(e) => {
                            const val = e.target.value;
                            updateField('registroProfissionalUf', val);
                            updateField(resolvedRamoConfig.registroProfissional!.ufKey!, val);
                            if (isDentista) updateField('croUf', val);
                          }}
                          className="form-input"
                        >
                          {BRAZILIAN_UFS.map((uf) => (
                            <option key={uf} value={uf}>{uf}</option>
                          ))}
                        </select>
                      </label>
                    </div>
                  ) : (
                    <label className="block">
                      <span className="field-label">{labelEfetivo} *</span>
                      <input
                        required={resolvedRamoConfig.registroProfissional.required}
                        value={form.registroProfissionalNumero || form.oab || ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          updateField('registroProfissionalNumero', val);
                          updateField(resolvedRamoConfig.registroProfissional!.key, val);
                          updateField('oab', val);
                        }}
                        className="form-input"
                        placeholder={placeholderEfetivo}
                      />
                    </label>
                  )}

                  {/* Campo RQE (Registro de Especialista) para médicos */}
                  {resolvedRamoConfig.registroProfissional.hasRqe && !isDentista && !isOutrosSaude && (
                    <label className="block">
                      <span className="field-label">RQE - Registro de Qualificação de Especialista (Opcional)</span>
                      <input
                        value={form.rqe}
                        onChange={(e) => updateField('rqe', e.target.value)}
                        className="form-input"
                        placeholder="Ex: RQE 12345 (se houver especialidade registrada)"
                      />
                    </label>
                  )}
                </>
              );
            })()}

            <label className="block">
              <span className="field-label">Data de Nascimento *</span>
              <DateInput
                required
                value={form.dataNascto}
                onChange={(e) => updateField('dataNascto', e.target.value)}
                className="form-input"
              />
            </label>

            <label className="block">
              <span className="field-label">Início da Atividade Profissional *</span>
              <DateInput
                required
                value={form.dataAtividade}
                onChange={(e) => updateField('dataAtividade', e.target.value)}
                className="form-input"
              />
            </label>
          </div>

          {/* Endereço de Contato / Comercial */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-4 pb-1 border-b border-gray-100">
            <h3 className="text-lg font-bold text-primary">Endereço de Contato / Comercial</h3>
            {loadingCep && (
              <span className="inline-flex items-center gap-1.5 text-xs text-primary font-medium animate-pulse">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--brand-sage)]" /> Buscando endereço...
              </span>
            )}
            {cepStatus === 'success' && !loadingCep && (
              <span className="inline-flex items-center gap-1.5 text-xs text-emerald-600 font-medium">
                <CheckCircle2 className="w-3.5 h-3.5" /> Endereço localizado
              </span>
            )}
            {cepStatus === 'not_found' && !loadingCep && (
              <span className="inline-flex items-center gap-1.5 text-xs text-amber-600 font-medium">
                <AlertCircle className="w-3.5 h-3.5" /> CEP não localizado. Preencha manualmente.
              </span>
            )}
            {cepStatus === 'error' && !loadingCep && (
              <span className="inline-flex items-center gap-1.5 text-xs text-rose-600 font-medium">
                <AlertCircle className="w-3.5 h-3.5" /> Falha ao consultar CEP. Preencha manualmente.
              </span>
            )}
          </div>

          <div className="grid gap-5 md:grid-cols-3">
            <label className="block">
              <span className="field-label">CEP *</span>
              <div className="relative">
                <input
                  required
                  inputMode="numeric"
                  value={form.cep}
                  maxLength={9}
                  onChange={(e) => {
                    const val = maskCep(e.target.value);
                    updateField('cep', val);
                    const digits = val.replace(/\D/g, '');
                    if (digits.length === 8) {
                      handleCepSearch(val);
                    } else if (digits.length < 8) {
                      setCepStatus('idle');
                    }
                  }}
                  onBlur={(e) => {
                    const digits = e.target.value.replace(/\D/g, '');
                    if (digits.length === 8 && lastSearchedCepRef.current !== digits) {
                      handleCepSearch(e.target.value, true);
                    }
                  }}
                  className="form-input pr-10 font-mono"
                  placeholder="00000-000"
                />
                <div className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none flex items-center">
                  {loadingCep ? (
                    <Loader2 className="w-4 h-4 animate-spin text-[var(--brand-sage)]" />
                  ) : (
                    <Search className="w-4 h-4" />
                  )}
                </div>
              </div>
            </label>

            <label className="block md:col-span-2">
              <span className="field-label">Logradouro / Rua *</span>
              <input
                required
                value={form.logradouro}
                onChange={(e) => updateField('logradouro', e.target.value)}
                className="form-input"
                placeholder="Avenida, Rua, Praça..."
              />
            </label>

            <label className="block">
              <span className="field-label">Número *</span>
              <input
                ref={numeroInputRef}
                required
                value={form.numero}
                onChange={(e) => updateField('numero', e.target.value)}
                className="form-input"
                placeholder="Número"
              />
            </label>

            <label className="block">
              <span className="field-label">Complemento</span>
              <input
                value={form.complemento}
                onChange={(e) => updateField('complemento', e.target.value)}
                className="form-input"
                placeholder="Ex: Sala 402"
              />
            </label>

            <label className="block">
              <span className="field-label">Bairro *</span>
              <input
                required
                value={form.bairro}
                onChange={(e) => updateField('bairro', e.target.value)}
                className="form-input"
                placeholder="Bairro"
              />
            </label>

            <label className="block md:col-span-2">
              <span className="field-label">Cidade *</span>
              <input
                required
                value={form.cidade}
                onChange={(e) => updateField('cidade', e.target.value)}
                className="form-input"
                placeholder="Cidade"
              />
            </label>

            <label className="block">
              <span className="field-label">UF *</span>
              <select
                value={form.uf}
                onChange={(e) => updateField('uf', e.target.value)}
                className="form-input"
              >
                {BRAZILIAN_UFS.map((uf) => (
                  <option key={uf} value={uf}>{uf}</option>
                ))}
              </select>
            </label>
          </div>

          <div className="flex justify-between pt-4">
            <button
              onClick={handleBack}
              className="btn btn-secondary flex items-center space-x-2 cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
              <span>Voltar</span>
            </button>
            <button
              onClick={handleNext}
              className="btn btn-primary flex items-center space-x-2 cursor-pointer"
            >
              <span>Avançar</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* ================================================================== */}
      {/* PASSO 3: PERFIL & ATUAÇÃO DINÂMICA DO RAMO                         */}
      {/* ================================================================== */}
      {step === 3 && (
        <div className="card space-y-6">
          <h3 className="text-lg font-bold text-primary">3. Renovação & Perfil de Atuação</h3>
          {perfilDoCadastro && (
            <p className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-sm text-emerald-900" role="status">
              Perfil preenchido com os dados já cadastrados deste cliente. Confira antes de continuar.
            </p>
          )}

          {/* Vigência e Renovação */}
          <div className={`border-t border-gray-200 pt-6 mb-4 grid gap-5 ${form.isRenovacao === 'Sim' ? 'md:grid-cols-1' : 'md:grid-cols-2'}`}>
            <label className="block">
              <span className="field-label text-gray-900">É uma renovação de apólice anterior?</span>
              <select
                value={form.isRenovacao}
                onChange={(e) => {
                  const val = e.target.value;
                  setForm((prev) => ({
                    ...prev,
                    isRenovacao: val,
                    dataInicioVigencia:
                      val === 'Sim'
                        ? resolveDataInicioVigencia({ ...prev, isRenovacao: 'Sim' }, getTodayIsoDate())
                        : getTodayIsoDate(),
                  }));
                  if (val === 'Não') {
                    setIsRenovacaoAtiva(false);
                  } else if (selectedCliente?.renewalData?.hasPreviousPolicy) {
                    setIsRenovacaoAtiva(true);
                  }
                }}
                className="form-input mt-2"
              >
                <option value="Não">Não (Novo Seguro)</option>
                <option value="Sim">Sim (Renovação de seguro anterior)</option>
              </select>
            </label>

            {form.isRenovacao !== 'Sim' && (
              <label className="block">
                <span className="field-label text-gray-900">Data de Início da Vigência</span>
                <DateInput
                  required
                  min={getTodayIsoDate()}
                  max="2100-12-31"
                  value={form.dataInicioVigencia}
                  onChange={(e) => updateField('dataInicioVigencia', e.target.value)}
                  className="form-input mt-2"
                />
                {isVigenciaValida(form.dataInicioVigencia) && !isInicioVigenciaPermitido(form, getTodayIsoDate()) ? (
                  <span className="text-xs text-red-600 mt-1 block font-normal">
                    Seguro novo não pode começar antes de hoje ({formatDate(getTodayIsoDate())}). Só renovações aceitam data anterior.
                  </span>
                ) : isVigenciaValida(form.dataInicioVigencia) ? (
                  <span className="text-xs text-gray-500 mt-1 block font-normal">
                    Vigência anual: a partir de {formatDate(form.dataInicioVigencia)} até{' '}
                    <strong className="text-gray-700 font-semibold">
                      {formatDate(calculatePolicyExpiryDate(form.dataInicioVigencia))}
                    </strong>{' '}
                    (dia anterior do próximo ano).
                  </span>
                ) : (
                  <span className="text-xs text-red-600 mt-1 block font-normal">Informe a data completa (dia, mês e ano).</span>
                )}
              </label>
            )}
          </div>

          {/* Dados de Seguro Anterior se for Renovação */}
          {form.isRenovacao === 'Sim' && (
            <div className="space-y-4 border-b border-gray-200 pb-6">
              <h3 className="text-lg font-bold text-primary">Seguro Anterior (Últimos 2 anos)</h3>

              <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-4">
                <label className="block">
                  <span className="field-label">Seguradora Anterior *</span>
                  <input
                    required
                    value={form.seguradora}
                    onChange={(e) => updateField('seguradora', e.target.value)}
                    className="form-input"
                    placeholder="Ex: Porto Seguro, Kovr, Tokio Marine"
                  />
                </label>

                <label className="block">
                  <span className="field-label">Término da Vigência Anterior *</span>
                  <DateInput
                    required
                    value={form.vigencia}
                    onChange={(e) => {
                      const val = e.target.value;
                      setForm((prev) => ({
                        ...prev,
                        vigencia: val,
                        dataInicioVigencia: addDaysIso(val, 1) || prev.dataInicioVigencia,
                      }));
                    }}
                    className="form-input"
                  />
                  {form.vigencia && (
                    <span className="text-xs text-gray-500 mt-1 block font-normal">
                      Nova vigência: de {formatDate(inicioVigenciaEfetivo)} até {formatDate(calculatePolicyExpiryDate(inicioVigenciaEfetivo))}.
                    </span>
                  )}
                </label>

                <label className="block">
                  <span className="field-label">Limite Segurado Anterior *</span>
                  <input
                    required
                    value={form.limite}
                    onChange={(e) => updateField('limite', formatMoneyInput(e.target.value))}
                    className="form-input"
                    placeholder="R$ 0,00"
                  />
                </label>

                <label className="block">
                  <span className="field-label">Data de Retroatividade *</span>
                  <DateInput
                    required
                    value={form.dataRetroativa}
                    onChange={(e) => updateField('dataRetroativa', e.target.value)}
                    className="form-input"
                  />
                </label>
              </div>
            </div>
          )}

          {/* Card Informativo de Perfil Simplificado no Plano 100k */}
          {isPlano100k && (
            <div className="bg-emerald-50 border border-emerald-200 p-4 rounded-xl text-emerald-900 flex items-start space-x-3">
              <ShieldCheck className="w-5 h-5 text-emerald-600 flex-shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <h4 className="font-bold text-sm">Perfil Simplificado ({planoSel?.nomeExibido || 'Plano 100 Mil'})</h4>
                <p className="text-xs text-emerald-800 leading-relaxed">
                  Este plano possui contratação simplificada com isenção do preenchimento de áreas de atuação e faturamento anual.
                </p>
              </div>
            </div>
          )}

          {/* Pergunta sobre Associação a Escritório / Clínica / Hospital (Todos os planos, exceto 100k) */}
          {!isPlano100k && (() => {
            const isMed = resolvedRamoConfig.ramoId === 'rc-medicos' || (resolvedRamoConfig as any).key === 'rc-medicos';
            const assoc = resolvedRamoConfig.associacaoProfissional || (isMed ? {
              enabled: true,
              label: 'O profissional é associado a alguma clínica ou hospital? *',
              sublabel: 'Esta informação constará no contrato emitido e na apólice de seguro.',
              inputLabel: 'Nome da Clínica ou Hospital *',
              inputPlaceholder: 'Ex: Hospital São Lucas, Clínica Vida & Saúde, etc.',
              inputHelpText: 'Informe a razão social ou nome comercial da clínica, consultório ou hospital associado.',
            } : {
              enabled: true,
              label: 'O profissional é associado a algum escritório? *',
              sublabel: 'Esta informação constará no contrato emitido e na apólice de seguro.',
              inputLabel: 'Nome do Escritório *',
              inputPlaceholder: 'Ex: Albuquerque & Silveira Sociedade de Advogados',
              inputHelpText: 'Informe a razão social ou nome comercial do escritório parceiro ou associado.',
            });

            if (assoc.enabled === false) return null;

            return (
              <div className="border-t border-gray-200 pt-6 space-y-4">
                <div>
                  <span className="field-label text-gray-900 block text-sm font-semibold">
                    {assoc.label || 'O profissional é associado a algum escritório? *'}
                  </span>
                  <p className="text-xs text-gray-500 mt-0.5">
                    {assoc.sublabel || 'Esta informação constará no contrato emitido e na apólice de seguro.'}
                  </p>

                  <div role="radiogroup" aria-label={assoc.label || 'O profissional é associado a algum escritório?'} className="flex items-center gap-6 pt-3">
                    {(['Sim', 'Não'] as const).map((opcao) => (
                      <label key={opcao} className="flex min-h-11 cursor-pointer select-none items-center gap-2.5">
                        <input
                          type="radio"
                          name="associadoEscritorio"
                          value={opcao}
                          checked={form.associadoEscritorio === opcao}
                          onChange={() => {
                            updateField('associadoEscritorio', opcao);
                            if (opcao === 'Não') {
                              updateField('nomeEscritorio', '');
                              updateField('escritorioAssociado', 'Não associado');
                            }
                          }}
                          className="h-5 w-5 cursor-pointer"
                        />
                        <span className="text-sm font-medium text-gray-800">{opcao}</span>
                      </label>
                    ))}
                  </div>
                </div>

                {form.associadoEscritorio === 'Sim' && (
                  <div className="pt-3 border-t border-gray-200/80 animate-fadeIn">
                    <label className="block">
                      <span className="field-label text-gray-900 font-semibold block mb-1">
                        {assoc.inputLabel || 'Nome do Escritório *'}
                      </span>
                      <input
                        type="text"
                        required
                        value={form.nomeEscritorio || ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          updateField('nomeEscritorio', val);
                          updateField('escritorioAssociado', val);
                        }}
                        placeholder={assoc.inputPlaceholder || 'Ex: Albuquerque & Silveira Sociedade de Advogados'}
                        className="form-input"
                      />
                      <span className="text-xs text-gray-500 mt-1 block font-normal">
                        {assoc.inputHelpText || 'Informe a razão social ou nome comercial do escritório parceiro ou associado.'}
                      </span>
                    </label>
                  </div>
                )}
              </div>
            );
          })()}

          {/* Titularidade Profissional (Todos os planos, exceto 100k) */}
          {!isPlano100k && (
            <div className="border-t border-gray-200 pt-6 space-y-4">
              <label className="block">
                <span className="field-label text-gray-900 block text-sm font-semibold">
                  Titularidade do Profissional *
                </span>
                <p className="text-xs text-gray-500 mt-0.5 mb-2.5">
                  Informe o grau acadêmico ou titulação do proponente. Esta informação constará no contrato emitido.
                </p>
                <select
                  value={form.titularidadeTipo || 'Graduação'}
                  onChange={(e) => {
                    const val = e.target.value;
                    updateField('titularidadeTipo', val);
                    if (val !== 'Outro') {
                      updateField('titularidade', val);
                      updateField('titularidadeOutro', '');
                    } else {
                      updateField('titularidade', form.titularidadeOutro || '');
                    }
                  }}
                  className="form-input bg-white"
                >
                  <option value="Graduação">Graduação</option>
                  <option value="Especialização">Especialização</option>
                  <option value="Mestrado">Mestrado</option>
                  <option value="Doutorado">Doutorado</option>
                  <option value="Pós-Doutorado">Pós-Doutorado</option>
                  <option value="Outro">Outro (especificar)</option>
                </select>
              </label>

              {form.titularidadeTipo === 'Outro' && (
                <div className="pt-3 border-t border-gray-200/80 animate-fadeIn">
                  <label className="block">
                    <span className="field-label text-gray-900 font-semibold block mb-1">
                      Especifique a Titularidade *
                    </span>
                    <input
                      type="text"
                      required
                      value={form.titularidadeOutro || ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        updateField('titularidadeOutro', val);
                        updateField('titularidade', val);
                      }}
                      placeholder="Ex: Residência Médica, MBA Executivo, etc."
                      className="form-input bg-white"
                    />
                    <span className="text-xs text-gray-500 mt-1 block font-normal">
                      Descreva detalhadamente a formação, título ou especialidade complementar.
                    </span>
                  </label>
                </div>
              )}
            </div>
          )}

          {/* Faturamento Anual se aplicável e não for plano 100k */}
          {!isPlano100k && resolvedRamoConfig.hasFaturamento && (
            <div className="grid gap-5 md:grid-cols-2">
              <label className="block">
                <span className="field-label">
                  {resolvedRamoConfig.faturamentoLabel || 'Faturamento Bruto Anual'} (Últimos 12 meses) *
                </span>
                <input
                  required
                  value={form.faturamentoAntes}
                  onChange={(e) => updateField('faturamentoAntes', formatMoneyInput(e.target.value))}
                  className="form-input"
                  placeholder="R$ 0,00"
                />
              </label>

              <label className="block">
                <span className="field-label">Faturamento Estimado (Próximos 12 meses) *</span>
                <input
                  required
                  value={form.faturamentoDepois}
                  onChange={(e) => updateField('faturamentoDepois', formatMoneyInput(e.target.value))}
                  className="form-input"
                  placeholder="R$ 0,00"
                />
              </label>
            </div>
          )}

          {/* Especialidades Dinâmicas do Ramo (Oculto no Plano 100k Simplificado) */}
          {!isPlano100k && resolvedRamoConfig.especialidades && resolvedRamoConfig.especialidades.length > 0 && (
            <div>
              <span className="field-label mb-2 block text-gray-900 font-semibold">
                {resolvedRamoConfig.especialidadesLabel || 'Áreas de Atuação e Especialidades'} *
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                {resolvedRamoConfig.especialidades.map((esp) => {
                  const isChecked = form.especialidades.includes(esp.key);
                  return (
                    <label
                      key={esp.key}
                      className={`flex flex-col justify-between p-3.5 rounded-xl border transition-all cursor-pointer ${
                        isChecked
                          ? 'border-emerald-500 bg-emerald-50/40 shadow-xs'
                          : 'border-gray-200 bg-white hover:border-gray-300'
                      }`}
                    >
                      <div className="flex items-start space-x-2.5">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => handleToggleEspecialidade(esp.key)}
                          className="mt-0.5 rounded border-gray-300 text-emerald-600 focus:ring-emerald-500 h-4 w-4"
                        />
                        <div>
                          <span className="text-xs font-bold text-gray-900 block leading-snug">{esp.label}</span>
                          {esp.description && (
                            <span className="text-xs text-gray-500 block mt-0.5 leading-tight">
                              {esp.description}
                            </span>
                          )}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          {/* Switches de Pessoa Politicamente Exposta (PPE) */}
          {!isPlano100k && resolvedRamoConfig.hasPpe && (
            <div className="space-y-4 pt-2">
              <h4 className="text-base font-bold text-primary">Pessoa Politicamente Exposta (PPE)</h4>

              <div className="grid gap-5 md:grid-cols-2">
                <label className="block">
                  <span className="field-label">Você ou sua empresa ocupou cargo público relevante nos últimos 5 anos?</span>
                  <select
                    value={form.ppeCargos}
                    onChange={(e) => updateField('ppeCargos', e.target.value)}
                    className="form-input"
                  >
                    <option value="Não">Não</option>
                    <option value="Sim">Sim</option>
                  </select>
                </label>

                <label className="block">
                  <span className="field-label">Seu sócio, cônjuge ou representante legal é PPE?</span>
                  <select
                    value={form.ppeRepresenta}
                    onChange={(e) => updateField('ppeRepresenta', e.target.value)}
                    className="form-input"
                  >
                    <option value="Não">Não</option>
                    <option value="Sim">Sim</option>
                  </select>
                </label>
              </div>

              {(form.ppeCargos === 'Sim' || form.ppeRepresenta === 'Sim') && (
                <div className="bg-gray-50 border border-gray-200 p-4 rounded-xl space-y-3">
                  <span className="field-label block font-semibold text-primary">
                    Selecione as funções públicas ocupadas:
                  </span>
                  <div className="space-y-2">
                    {cargosPpe.map((cargo) => (
                      <label key={cargo.id} className="flex items-start space-x-2 cursor-pointer text-xs text-gray-700">
                        <input
                          type="checkbox"
                          checked={form.ppeCargoSelect.includes(cargo.id)}
                          onChange={() => handleTogglePpe(cargo.id)}
                          className="mt-0.5 rounded border-gray-300 text-emerald-600 focus:ring-emerald-500"
                        />
                        <span>{cargo.text}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="flex justify-between pt-4">
            <button
              onClick={handleBack}
              className="btn btn-secondary flex items-center space-x-2 cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
              <span>Voltar</span>
            </button>
            <button
              onClick={handleNext}
              className="btn btn-primary flex items-center space-x-2 cursor-pointer"
            >
              <span>Avançar</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* ================================================================== */}
      {/* PASSO 4: DECLARAÇÕES & UNDERWRITING ESPECÍFICO DO RAMO             */}
      {/* ================================================================== */}
      {step === 4 && (
        <div className="card space-y-6">
          {/* Seção Exclusiva da Área da Saúde: Processos Internos e Histórico do Termo de Adesão */}
          {resolvedRamoConfig.ramoId === 'rc-medicos' && (
            <div className="space-y-6">
              {/* 1. Processos Internos e Atendimento */}
              <div className="bg-white border border-gray-200 rounded-2xl p-5 space-y-4 shadow-2xs">
                <div className="border-b border-gray-100 pb-3">
                  <h3 className="text-base font-bold text-primary flex items-center gap-2">
                    <FileText className="w-4 h-4 text-emerald-600" />
                    Processos Internos e Atendimento (Termo de Adesão)
                  </h3>
                  <p className="text-xs text-gray-500 mt-0.5">
                    Estas informações são obrigatórias para composição do Termo de Adesão oficial da KEV Seguros.
                  </p>
                </div>

                <div className="space-y-4">
                  {/* Pergunta 1: Consentimento */}
                  <div className="p-3.5 bg-gray-50 border border-gray-200 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <p className="text-sm text-gray-800 font-medium">
                      1. Pacientes assinam termo de consentimento em procedimentos invasivos? *
                    </p>
                    <div className="inline-flex items-center gap-1.5 shrink-0 bg-gray-200/80 p-1 rounded-xl">
                      <button
                        type="button"
                        onClick={() => updateField('assinamConsentimento', 'Não')}
                        className={`min-w-[60px] min-h-10 px-3 text-xs font-semibold rounded-lg cursor-pointer ${
                          form.assinamConsentimento === 'Não' ? 'bg-white text-gray-900 shadow-xs font-bold' : 'text-gray-600 hover:text-gray-900'
                        }`}
                      >
                        Não
                      </button>
                      <button
                        type="button"
                        onClick={() => updateField('assinamConsentimento', 'Sim')}
                        className={`min-w-[60px] min-h-10 px-3 text-xs font-semibold rounded-lg cursor-pointer ${
                          form.assinamConsentimento !== 'Não' ? 'bg-emerald-600 text-white shadow-xs font-bold' : 'text-gray-600 hover:text-emerald-700'
                        }`}
                      >
                        Sim
                      </button>
                    </div>
                  </div>

                  {/* Pergunta 2: Domicílio */}
                  <div className="p-3.5 bg-gray-50 border border-gray-200 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <p className="text-sm text-gray-800 font-medium">
                      2. Há prestação de serviço em domicílio (home care)? *
                    </p>
                    <div className="inline-flex items-center gap-1.5 shrink-0 bg-gray-200/80 p-1 rounded-xl">
                      <button
                        type="button"
                        onClick={() => updateField('prestacaoDomicilio', 'Não')}
                        className={`min-w-[60px] min-h-10 px-3 text-xs font-semibold rounded-lg cursor-pointer ${
                          form.prestacaoDomicilio !== 'Sim' ? 'bg-white text-gray-900 shadow-xs font-bold' : 'text-gray-600 hover:text-gray-900'
                        }`}
                      >
                        Não
                      </button>
                      <button
                        type="button"
                        onClick={() => updateField('prestacaoDomicilio', 'Sim')}
                        className={`min-w-[60px] min-h-10 px-3 text-xs font-semibold rounded-lg cursor-pointer ${
                          form.prestacaoDomicilio === 'Sim' ? 'bg-emerald-600 text-white shadow-xs font-bold' : 'text-gray-600 hover:text-emerald-700'
                        }`}
                      >
                        Sim
                      </button>
                    </div>
                  </div>

                  {/* Pergunta 3: Gestão de Risco */}
                  <div className="p-3.5 bg-gray-50 border border-gray-200 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <p className="text-sm text-gray-800 font-medium">
                      3. Realiza auditorias e possui procedimentos para gerenciamento do próprio risco? *
                    </p>
                    <div className="inline-flex items-center gap-1.5 shrink-0 bg-gray-200/80 p-1 rounded-xl">
                      <button
                        type="button"
                        onClick={() => updateField('auditoriaRisco', 'Não')}
                        className={`min-w-[60px] min-h-10 px-3 text-xs font-semibold rounded-lg cursor-pointer ${
                          form.auditoriaRisco === 'Não' ? 'bg-white text-gray-900 shadow-xs font-bold' : 'text-gray-600 hover:text-gray-900'
                        }`}
                      >
                        Não
                      </button>
                      <button
                        type="button"
                        onClick={() => updateField('auditoriaRisco', 'Sim')}
                        className={`min-w-[60px] min-h-10 px-3 text-xs font-semibold rounded-lg cursor-pointer ${
                          form.auditoriaRisco !== 'Não' ? 'bg-emerald-600 text-white shadow-xs font-bold' : 'text-gray-600 hover:text-emerald-700'
                        }`}
                      >
                        Sim
                      </button>
                    </div>
                  </div>

                  {/* Perguntas 4 e 5: Volume de atendimentos e Prontuários */}
                  <div className="grid gap-4 md:grid-cols-2 pt-1">
                    <label className="block">
                      <span className="field-label">4. Número médio de atendimentos mensais *</span>
                      <input
                        required
                        value={form.atendimentosMensais || ''}
                        onChange={(e) => updateField('atendimentosMensais', e.target.value)}
                        className="form-input"
                        placeholder="Ex: 80 atendimentos/mês"
                      />
                    </label>

                    <label className="block">
                      <span className="field-label">5. Como são arquivadas as fichas e prontuários? *</span>
                      <select
                        value={form.arquivamentoProntuarios || 'Digital / Sistema de Prontuário Eletrônico em Nuvem'}
                        onChange={(e) => updateField('arquivamentoProntuarios', e.target.value)}
                        className="form-input"
                      >
                        <option value="Digital / Sistema de Prontuário Eletrônico em Nuvem">Digital / Sistema de Prontuário Eletrônico em Nuvem</option>
                        <option value="Físico em Arquivo Próprio e Seguro">Físico em Arquivo Próprio e Seguro</option>
                        <option value="Misto (Arquivo Físico e Prontuário Digital)">Misto (Arquivo Físico e Prontuário Digital)</option>
                      </select>
                    </label>
                  </div>
                </div>
              </div>

              {/* 2. Histórico de Reclamações e Fatos Conhecidos */}
              <div className="bg-white border border-gray-200 rounded-2xl p-5 space-y-4 shadow-2xs">
                <div className="border-b border-gray-100 pb-3">
                  <h3 className="text-base font-bold text-primary flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 text-amber-600" />
                    Histórico de Reclamações e Fatos Conhecidos
                  </h3>
                  <p className="text-xs text-gray-500 mt-0.5">
                    Declarações mandatórias do Termo de Adesão sobre sinistros passados e circunstâncias conhecidas.
                  </p>
                </div>

                <div className="space-y-4">
                  {/* Reclamação Passada */}
                  <div className={`p-4 rounded-xl border transition-all ${
                    form.houveReclamacao === 'Sim' ? 'bg-rose-50/50 border-rose-200 shadow-xs' : 'bg-gray-50 border-gray-200'
                  } space-y-3`}>
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <p className="text-sm text-gray-800 font-medium">
                        Tem conhecimento de alguma reclamação, falha na prestação dos serviços profissionais ou processo administrativo? *
                      </p>
                      <div className="inline-flex items-center gap-1.5 shrink-0 bg-gray-200/80 p-1 rounded-xl">
                        <button
                          type="button"
                          onClick={() => updateField('houveReclamacao', 'Não')}
                          className={`min-w-[60px] min-h-10 px-3 text-xs font-semibold rounded-lg cursor-pointer ${
                            form.houveReclamacao !== 'Sim' ? 'bg-white text-gray-900 shadow-xs font-bold' : 'text-gray-600 hover:text-gray-900'
                          }`}
                        >
                          Não
                        </button>
                        <button
                          type="button"
                          onClick={() => updateField('houveReclamacao', 'Sim')}
                          className={`min-w-[60px] min-h-10 px-3 text-xs font-semibold rounded-lg cursor-pointer ${
                            form.houveReclamacao === 'Sim' ? 'bg-rose-600 text-white shadow-xs font-bold' : 'text-gray-600 hover:text-rose-600'
                          }`}
                        >
                          Sim
                        </button>
                      </div>
                    </div>

                    {form.houveReclamacao === 'Sim' && (
                      <div className="pt-3 border-t border-rose-200 grid gap-3 sm:grid-cols-2 lg:grid-cols-4 animate-fadeIn">
                        <label className="block">
                          <span className="field-label text-rose-800">Data Ocorrência</span>
                          <DateInput
                            value={form.dataOcorrenciaReclamacao || ''}
                            onChange={(e) => updateField('dataOcorrenciaReclamacao', e.target.value)}
                            className="form-input text-xs"
                          />
                        </label>
                        <label className="block">
                          <span className="field-label text-rose-800">Data Reclamação</span>
                          <DateInput
                            value={form.dataReclamacao || ''}
                            onChange={(e) => updateField('dataReclamacao', e.target.value)}
                            className="form-input text-xs"
                          />
                        </label>
                        <label className="block sm:col-span-2">
                          <span className="field-label text-rose-800">Valor Indenizado / Estimado</span>
                          <input
                            value={form.valorIndenizado || ''}
                            onChange={(e) => updateField('valorIndenizado', formatMoneyInput(e.target.value))}
                            className="form-input text-xs"
                            placeholder="R$ 0,00"
                          />
                        </label>
                        <label className="block sm:col-span-2 lg:col-span-4">
                          <span className="field-label text-rose-800">Detalhes da Reclamação *</span>
                          <textarea
                            rows={2}
                            required
                            value={form.detalhesReclamacao || ''}
                            onChange={(e) => updateField('detalhesReclamacao', e.target.value)}
                            className="form-input text-xs"
                            placeholder="Descreva o procedimento, paciente, alegação e tribunal/conselho..."
                          />
                        </label>
                      </div>
                    )}
                  </div>

                  {/* Fato Futuro */}
                  <div className={`p-4 rounded-xl border transition-all ${
                    form.conhecimentoFato === 'Sim' ? 'bg-rose-50/50 border-rose-200 shadow-xs' : 'bg-gray-50 border-gray-200'
                  } space-y-3`}>
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <p className="text-sm text-gray-800 font-medium">
                        Tem conhecimento de algum fato, situação ou circunstância que possa resultar em uma reclamação futura sob a apólice? *
                      </p>
                      <div className="inline-flex items-center gap-1.5 shrink-0 bg-gray-200/80 p-1 rounded-xl">
                        <button
                          type="button"
                          onClick={() => updateField('conhecimentoFato', 'Não')}
                          className={`min-w-[60px] min-h-10 px-3 text-xs font-semibold rounded-lg cursor-pointer ${
                            form.conhecimentoFato !== 'Sim' ? 'bg-white text-gray-900 shadow-xs font-bold' : 'text-gray-600 hover:text-gray-900'
                          }`}
                        >
                          Não
                        </button>
                        <button
                          type="button"
                          onClick={() => updateField('conhecimentoFato', 'Sim')}
                          className={`min-w-[60px] min-h-10 px-3 text-xs font-semibold rounded-lg cursor-pointer ${
                            form.conhecimentoFato === 'Sim' ? 'bg-rose-600 text-white shadow-xs font-bold' : 'text-gray-600 hover:text-rose-600'
                          }`}
                        >
                          Sim
                        </button>
                      </div>
                    </div>

                    {form.conhecimentoFato === 'Sim' && (
                      <div className="pt-3 border-t border-rose-200 grid gap-3 sm:grid-cols-2 lg:grid-cols-4 animate-fadeIn">
                        <label className="block">
                          <span className="field-label text-rose-800">Data Ocorrência / Conhecimento</span>
                          <DateInput
                            value={form.dataOcorrenciaFato || ''}
                            onChange={(e) => updateField('dataOcorrenciaFato', e.target.value)}
                            className="form-input text-xs"
                          />
                        </label>
                        <label className="block">
                          <span className="field-label text-rose-800">Data Notificação</span>
                          <DateInput
                            value={form.dataReclamacaoFato || ''}
                            onChange={(e) => updateField('dataReclamacaoFato', e.target.value)}
                            className="form-input text-xs"
                          />
                        </label>
                        <label className="block sm:col-span-2">
                          <span className="field-label text-rose-800">Valor Estimado / Expectativa</span>
                          <input
                            value={form.valorEstimadoFato || ''}
                            onChange={(e) => updateField('valorEstimadoFato', formatMoneyInput(e.target.value))}
                            className="form-input text-xs"
                            placeholder="R$ 0,00"
                          />
                        </label>
                        <label className="block sm:col-span-2 lg:col-span-4">
                          <span className="field-label text-rose-800">Detalhes de Fato Gerador *</span>
                          <textarea
                            rows={2}
                            required
                            value={form.detalhesFato || ''}
                            onChange={(e) => updateField('detalhesFato', e.target.value)}
                            className="form-input text-xs"
                            placeholder="Descreva as circunstâncias, manifestação do paciente ou clínica..."
                          />
                        </label>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Questionário de Risco Dinâmico do Ramo */}
          {!isPlano100k && resolvedRamoConfig.requiresUnderwriting !== false ? (
            <div className="space-y-4">
              <h3 className="text-lg font-bold text-primary">Questionário de Risco & Underwriting</h3>
              <p className="text-xs text-gray-500">
                Responda com veracidade. Em caso de resposta afirmativa (&quot;Sim&quot;), o detalhamento circunstanciado é obrigatório.
              </p>

              <div className="space-y-4 pt-2">
                {resolvedRamoConfig.questionarioRisco.map((item) => {
                  const respostaAtual = (form[item.id] || 'Não') as string;
                  const detalheAtual = (form[item.detailKey] || '') as string;
                  const isSim = respostaAtual === 'Sim';

                  return (
                    <div
                      key={item.id}
                      className={`p-4 rounded-xl border transition-all ${
                        isSim
                          ? 'bg-rose-50/40 border-rose-200 shadow-xs'
                          : 'bg-gray-50 border-gray-200 hover:border-gray-300'
                      } space-y-3`}
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <p className="text-sm text-gray-800 font-medium leading-relaxed flex-1 min-w-0 pr-0 sm:pr-4">
                          {item.question}
                        </p>

                        <div
                          role="radiogroup"
                          aria-label={item.question}
                          className="inline-flex items-center gap-1.5 shrink-0 self-start sm:self-center bg-gray-200/80 p-1 rounded-xl border border-gray-200"
                        >
                          <button
                            type="button"
                            role="radio"
                            aria-checked={!isSim}
                            onClick={() => updateField(item.id, 'Não')}
                            className={`min-w-[64px] min-h-[44px] px-3.5 py-1.5 text-xs sm:text-sm font-semibold rounded-lg transition-all cursor-pointer flex items-center justify-center ${
                              !isSim
                                ? 'bg-white text-gray-900 shadow-xs border border-gray-200/80 font-bold'
                                : 'text-gray-600 hover:text-gray-900 hover:bg-white/50'
                            }`}
                          >
                            Não
                          </button>
                          <button
                            type="button"
                            role="radio"
                            aria-checked={isSim}
                            onClick={() => updateField(item.id, 'Sim')}
                            className={`min-w-[64px] min-h-[44px] px-3.5 py-1.5 text-xs sm:text-sm font-semibold rounded-lg transition-all cursor-pointer flex items-center justify-center ${
                              isSim
                                ? 'bg-rose-600 text-white shadow-xs font-bold'
                                : 'text-gray-600 hover:text-rose-600 hover:bg-white/50'
                            }`}
                          >
                            Sim
                          </button>
                        </div>
                      </div>

                      {isSim && (
                        <label className="block pt-2 border-t border-rose-200/70 animate-fadeIn">
                          <span className="field-label text-rose-700 font-semibold flex items-center space-x-1.5 mb-1.5">
                            <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                            <span>{item.detailLabel || 'Descreva os detalhes, datas, partes e valores envolvidos:'} *</span>
                          </span>
                          <textarea
                            required
                            rows={3}
                            value={detalheAtual}
                            onChange={(e) => updateField(item.detailKey, e.target.value)}
                            className="form-input min-h-[80px] border-rose-300 focus:border-rose-500 bg-white"
                            placeholder="Forneça os detalhes circunstanciados para análise da subscrição de riscos..."
                          />
                        </label>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="bg-emerald-50 border border-emerald-200 p-5 rounded-xl text-emerald-900 space-y-2">
              <div className="flex items-center space-x-2">
                <ShieldCheck className="w-5 h-5 text-emerald-600 flex-shrink-0" />
                <h4 className="font-bold text-sm">Declarações Simplificadas</h4>
              </div>
              <p className="text-xs text-emerald-800 leading-relaxed">
                O plano selecionado possui isenção do preenchimento do questionário detalhado de sinistralidade.
                Você pode avançar diretamente para as condições de pagamento.
              </p>
            </div>
          )}

          <div className="flex justify-between pt-4">
            <button
              onClick={handleBack}
              className="btn btn-secondary flex items-center space-x-2 cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
              <span>Voltar</span>
            </button>
            <button
              onClick={handleNext}
              className="btn btn-primary flex items-center space-x-2 cursor-pointer"
            >
              <span>Avançar</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* ================================================================== */}
      {/* PASSO 5: CONDIÇÕES DE PAGAMENTO & PARCELAMENTO                     */}
      {/* ================================================================== */}
      {step === 5 && (
        <div className="card space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-gray-100 pb-4">
            <div>
              <h3 className="text-lg font-bold text-primary">5. Condições de Pagamento</h3>
              <p className="text-xs text-gray-500 mt-0.5">Selecione a opção de parcelamento para formalizar a contratação.</p>
            </div>

            {descontoPercentual > 0 && (
              <div className="flex items-center space-x-2 bg-emerald-50 border border-emerald-200 px-3 py-1.5 rounded-xl shadow-2xs">
                <Tag className="w-3.5 h-3.5 text-emerald-700 flex-shrink-0" />
                <span className="text-xs text-emerald-900 font-semibold">
                  Desconto de <strong>{descontoPercentual}%</strong> aplicado
                </span>
                {!isClientRegistration && (
                  <button
                    type="button"
                    onClick={() => setIsDescontoDrawerOpen(true)}
                    className="text-xs font-bold text-emerald-700 hover:text-emerald-950 underline ml-1 cursor-pointer"
                  >
                    Ajustar
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Opções de Parcelamento */}
          {planoSel && (
            <div className="space-y-4">
              <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
                {getOpcoesParcelamento(planoSel).map((op) => {
                  const isParcSelected = parcelaSel?.qtd === op.qtd;
                  const valorExibe = formatCurrencyBRL(op.valor);
                  const valorTotalExibe = formatCurrencyBRL(op.valor * op.qtd);

                  return (
                    <div
                      key={op.qtd}
                      onClick={() => setParcelaSel({ qtd: op.qtd, valor: op.valor })}
                      className={`border-2 rounded-xl p-4 cursor-pointer transition-all ${
                        isParcSelected
                          ? 'border-emerald-500 bg-emerald-50/50 shadow-sm ring-2 ring-emerald-500/20'
                          : 'border-gray-200 bg-white hover:border-gray-300'
                      }`}
                    >
                      <div className="font-bold text-sm text-gray-900">
                        {op.qtd}x de {valorExibe}{' '}
                        {op.qtd === 6 && resolvedRamoConfig.ramoId !== 'rc-medicos' && (op.semJuros !== undefined ? !op.semJuros : !(modoTabela && promocaoSemJuros)) && (
                          <span className="text-xs text-amber-600 font-normal">(Juros de 2% a.m.)</span>
                        )}
                      </div>
                      <div className="text-xs text-gray-500 mt-1">
                        Total da proposta: {valorTotalExibe}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Opções de Forma de Pagamento */}
          <div className="space-y-3 pt-2 border-t border-gray-100">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
              <label className="block text-xs font-bold uppercase tracking-wider text-gray-700">
                Forma de Pagamento
              </label>
              <span className="text-xs text-gray-500">
                Boleto à vista ou com entrada + parcelas, ou cartão de crédito
              </span>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              {/* Opção 2: Boleto Bancário com Pix */}
              <div
                onClick={() => setFormaPagamento('BOLETO')}
                className={`border-2 rounded-xl p-4 cursor-pointer transition-all min-h-[44px] flex flex-col justify-between ${
                  formaPagamento === 'BOLETO'
                    ? 'border-emerald-500 bg-emerald-50/50 shadow-xs ring-2 ring-emerald-500/20'
                    : 'border-gray-200 bg-white hover:border-gray-300'
                }`}
              >
                <div>
                  <div className="w-8 h-8 rounded-lg bg-blue-100/80 text-blue-800 flex items-center justify-center mb-1.5">
                    <FileText size={16} />
                  </div>
                  <div className="font-bold text-sm text-gray-900">Boleto</div>
                  <p className="text-xs text-gray-500 mt-1 leading-relaxed">
                    À vista ou com entrada + parcelas mensais. O boleto também traz QR Code PIX.
                  </p>
                </div>
                {formaPagamento === 'BOLETO' && (
                  <div className="mt-3 flex items-center gap-1 text-xs font-semibold text-emerald-700">
                    <Check size={13} />
                    <span>Selecionado</span>
                  </div>
                )}
              </div>

              {/* Opção 4: Cartão de Crédito */}
              <div
                onClick={() => setFormaPagamento('CREDIT_CARD')}
                className={`border-2 rounded-xl p-4 cursor-pointer transition-all min-h-[44px] flex flex-col justify-between ${
                  formaPagamento === 'CREDIT_CARD'
                    ? 'border-emerald-500 bg-emerald-50/50 shadow-xs ring-2 ring-emerald-500/20'
                    : 'border-gray-200 bg-white hover:border-gray-300'
                }`}
              >
                <div>
                  <div className="w-8 h-8 rounded-lg bg-purple-100/80 text-purple-800 flex items-center justify-center mb-1.5">
                    <CreditCard size={16} />
                  </div>
                  <div className="font-bold text-sm text-gray-900">Cartão de Crédito</div>
                  <p className="text-xs text-gray-500 mt-1 leading-relaxed">
                    O cliente acessa a fatura oficial para inserir os dados do cartão de crédito com segurança.
                  </p>
                </div>
                {formaPagamento === 'CREDIT_CARD' && (
                  <div className="mt-3 flex items-center gap-1 text-xs font-semibold text-emerald-700">
                    <Check size={13} />
                    <span>Selecionado</span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Campo Opcional de Cupom — Exclusivo da venda assistida pelo vendedor */}
          {!isClientRegistration && (
            <>
              <div className="bg-gray-50 border border-gray-200 p-4 rounded-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                <div className="flex items-center space-x-2">
                  <Tag className="w-4 h-4 text-primary" />
                  <span className="text-xs font-bold text-gray-700">Cupom Promocional</span>
                </div>
                <div className="flex items-center space-x-2 w-full sm:w-auto">
                  <input
                    type="text"
                    value={cupomCode}
                    onChange={(e) => setCupomCode(e.target.value.toUpperCase())}
                    placeholder="Código do cupom"
                    disabled={cupomAplicado || (modoTabela && cupomBloqueadoPorDesconto)}
                    className="form-input text-xs py-1.5 px-3 max-w-[160px] uppercase"
                  />
                  {cupomAplicado ? (
                    <button
                      type="button"
                      onClick={handleRemoverCupom}
                      className="btn btn-secondary text-xs py-1.5 px-3 text-rose-600 hover:text-rose-700 hover:bg-rose-50 border-rose-200 cursor-pointer"
                      title="Remover cupom promocional"
                    >
                      Remover
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleValidarCupom}
                      disabled={cupomAplicado || !cupomCode.trim() || (modoTabela && cupomBloqueadoPorDesconto)}
                      className="btn btn-secondary text-xs py-1.5 px-3 cursor-pointer"
                    >
                      Validar
                    </button>
                  )}
                </div>
              </div>
              {modoTabela && cupomBloqueadoPorDesconto && (
                <p className="text-xs text-gray-500">Não é possível usar cupom junto com desconto do vendedor.</p>
              )}
              {cupomError && <p className="text-xs text-rose-600">{cupomError}</p>}
              {cupomAplicado && (
                <p className="text-xs text-emerald-700 font-semibold">
                  Cupom aplicado com sucesso: {cupomDesconto}% de desconto!
                </p>
              )}
            </>
          )}

          <div className="flex justify-between pt-4">
            <button
              onClick={handleBack}
              className="btn btn-secondary flex items-center space-x-2 cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
              <span>Voltar</span>
            </button>
            <button
              onClick={handleGerarContrato}
              disabled={loading || !planoSel || !parcelaSel}
              className="btn btn-primary flex items-center space-x-2 cursor-pointer"
            >
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Gerando Contrato no ZapSign...</span>
                </>
              ) : (
                <>
                  <span>Ir para Assinatura</span>
                  <ChevronRight className="w-4 h-4" />
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* ================================================================== */}
      {/* PASSO 6: ASSINATURA DIGITAL (ZAPSIGN) & FATURA ASAAS               */}
      {/* ================================================================== */}
      {step === 6 && (
        <div className="card space-y-6">
          <h3 className="text-lg font-bold text-primary">6. Assinatura Digital & Emissão da Fatura</h3>

          {!contratoAssinado ? (
            modoPreferenciaPagamento || statusAssinatura === 'falta_corretora' ? (
              /* ESTADO: ASSINATURA PARCIAL CONCLUÍDA — ESCOLHA DE PREFERÊNCIA DE COBRANÇA */
              <div className="space-y-6">
                {/* Header de Assinatura Parcial */}
                <div className="bg-amber-50/70 border border-amber-200 rounded-2xl p-5 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center shrink-0">
                        <Clock size={20} />
                      </div>
                      <div>
                        <h4 className="font-bold text-gray-900 text-base">
                          Assinatura do Proponente Concluída!
                        </h4>
                        <p className="text-xs text-amber-800 mt-0.5">
                          Aguardando assinatura da <strong>Corretora</strong> para formalizar a emissão da cobrança no Asaas.
                        </p>
                      </div>
                    </div>
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-900 border border-amber-300 w-fit">
                      <span>1 de 2 Assinaturas Concluídas</span>
                    </span>
                  </div>

                  {/* Detalhe dos Signatários */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
                    <div className="bg-white border border-emerald-200 rounded-xl p-3 flex items-center justify-between shadow-2xs">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <UserCheck size={16} className="text-emerald-600 shrink-0" />
                        <div className="min-w-0">
                          <span className="font-bold text-xs text-gray-900 block truncate">
                            {form.nome || 'Proponente / Segurado'}
                          </span>
                          <span className="text-xs text-gray-500 block truncate">
                            {form.email || 'Proponente'}
                          </span>
                        </div>
                      </div>
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-200 shrink-0">
                        <Check size={11} /> Assinado
                      </span>
                    </div>

                    <div className="bg-white border border-amber-200 rounded-xl p-3 flex items-center justify-between shadow-2xs">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Building2 size={16} className="text-amber-600 shrink-0" />
                        <div className="min-w-0">
                          <span className="font-bold text-xs text-gray-900 block truncate">
                            Net4Life Corretora
                          </span>
                          <span className="text-xs text-gray-500 block truncate">
                            Estipulante Coletiva
                          </span>
                        </div>
                      </div>
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-800 border border-amber-200 shrink-0">
                        <Clock size={11} /> Pendente
                      </span>
                    </div>
                  </div>

                  {/* Botão de Assinatura Direta para Corretora se houver link */}
                  {signUrlCorretora && (
                    <div className="pt-2 border-t border-amber-200/60 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <span className="text-xs text-amber-900">
                        É o corretor responsável ou administrador? Você pode assinar diretamente agora:
                      </span>
                      <a
                        href={signUrlCorretora}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn btn-secondary text-xs py-2 px-3.5 flex items-center justify-center gap-1.5 font-bold cursor-pointer shrink-0"
                      >
                        <Building2 size={14} className="text-primary" />
                        <span>Assinar</span>
                        <ExternalLink size={12} />
                      </a>
                    </div>
                  )}
                </div>

                {/* Banner de Feedback de Preferência Salva */}
                {(preferenciaSalvaComSucesso || formaPagamentoPreferida) && (
                  <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 flex items-start gap-3 text-xs text-emerald-950">
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p className="font-bold text-emerald-950 text-sm">
                        Preferência registrada com sucesso!
                      </p>
                      <p className="text-emerald-800 leading-relaxed">
                        Assim que a Corretora assinar o contrato, a sua fatura será gerada automaticamente e enviada para o seu e-mail.
                        {formaPagamentoPreferida && (
                          <span className="block mt-1 font-semibold text-emerald-900">
                            Condição registrada: {formaPagamentoPreferida === 'BOLETO'
                              ? 'Boleto / PIX'
                              : formaPagamentoPreferida === 'PIX'
                              ? 'PIX Instantâneo'
                              : formaPagamentoPreferida === 'CREDIT_CARD'
                              ? 'Cartão de Crédito'
                              : 'Fatura por E-mail'} &bull; {parcelasPreferidas || parcelaSel?.qtd || 1}x
                          </span>
                        )}
                      </p>
                    </div>
                  </div>
                )}

                {/* Seletores de Pagamento para Registro de Preferência */}
                <div className="bg-white border border-gray-200 rounded-2xl p-6 shadow-xs space-y-6">
                  <div>
                    <h4 className="text-base font-bold text-gray-900">
                      Registro de Preferência de Pagamento
                    </h4>
                    <p className="text-xs text-gray-500 mt-1">
                      Escolha a quantidade de parcelas e a forma de cobrança desejada para que o sistema emita a fatura no momento da segunda assinatura.
                    </p>
                  </div>

                  {/* Parcelamento */}
                  {planoSel && (
                    <div className="space-y-3">
                      <label className="block text-xs font-bold uppercase tracking-wider text-gray-700">
                        Opção de Parcelamento
                      </label>
                      <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
                        {getOpcoesParcelamento(planoSel).map((op) => {
                          const isParcSelected = parcelaSel?.qtd === op.qtd;
                          const valorExibe = formatCurrencyBRL(op.valor);
                          const valorTotalExibe = formatCurrencyBRL(op.valor * op.qtd);

                          return (
                            <div
                              key={op.qtd}
                              onClick={() => setParcelaSel({ qtd: op.qtd, valor: op.valor })}
                              className={`border-2 rounded-xl p-4 cursor-pointer transition-all ${
                                isParcSelected
                                  ? 'border-emerald-500 bg-emerald-50/50 shadow-sm ring-2 ring-emerald-500/20'
                                  : 'border-gray-200 bg-white hover:border-gray-300'
                              }`}
                            >
                              <div className="font-bold text-sm text-gray-900">
                                {op.qtd}x de {valorExibe}{' '}
                                {op.qtd === 6 && resolvedRamoConfig.ramoId !== 'rc-medicos' && (op.semJuros !== undefined ? !op.semJuros : !(modoTabela && promocaoSemJuros)) && (
                                  <span className="text-xs text-amber-600 font-normal">(Juros de 2% a.m.)</span>
                                )}
                              </div>
                              <div className="text-xs text-gray-500 mt-1">
                                Total: {valorTotalExibe}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Forma de Pagamento */}
                  <div className="space-y-3 pt-3 border-t border-gray-100">
                    <label className="block text-xs font-bold uppercase tracking-wider text-gray-700">
                      Forma de Cobrança Preferencial
                    </label>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {/* Boleto / PIX */}
                      <div
                        onClick={() => setFormaPagamento('BOLETO')}
                        className={`border-2 rounded-xl p-4 cursor-pointer transition-all min-h-[44px] flex flex-col justify-between ${
                          formaPagamento === 'BOLETO'
                            ? 'border-emerald-500 bg-emerald-50/50 shadow-xs ring-2 ring-emerald-500/20'
                            : 'border-gray-200 bg-white hover:border-gray-300'
                        }`}
                      >
                        <div>
                          <div className="w-8 h-8 rounded-lg bg-blue-100/80 text-blue-800 flex items-center justify-center mb-1.5">
                            <FileText size={16} />
                          </div>
                          <div className="font-bold text-sm text-gray-900">Boleto</div>
                          <p className="text-xs text-gray-500 mt-1 leading-relaxed">
                            À vista ou com entrada + parcelas mensais. O boleto também traz QR Code PIX.
                          </p>
                        </div>
                        {formaPagamento === 'BOLETO' && (
                          <div className="mt-3 flex items-center gap-1 text-xs font-semibold text-emerald-700">
                            <Check size={13} />
                            <span>Selecionado</span>
                          </div>
                        )}
                      </div>

                      {/* Cartão de Crédito */}
                      <div
                        onClick={() => setFormaPagamento('CREDIT_CARD')}
                        className={`border-2 rounded-xl p-4 cursor-pointer transition-all min-h-[44px] flex flex-col justify-between ${
                          formaPagamento === 'CREDIT_CARD'
                            ? 'border-emerald-500 bg-emerald-50/50 shadow-xs ring-2 ring-emerald-500/20'
                            : 'border-gray-200 bg-white hover:border-gray-300'
                        }`}
                      >
                        <div>
                          <div className="w-8 h-8 rounded-lg bg-purple-100/80 text-purple-800 flex items-center justify-center mb-1.5">
                            <CreditCard size={16} />
                          </div>
                          <div className="font-bold text-sm text-gray-900">Cartão de Crédito</div>
                          <p className="text-xs text-gray-500 mt-1 leading-relaxed">
                            O cliente recebe a fatura para inserir os dados do cartão de crédito com segurança.
                          </p>
                        </div>
                        {formaPagamento === 'CREDIT_CARD' && (
                          <div className="mt-3 flex items-center gap-1 text-xs font-semibold text-emerald-700">
                            <Check size={13} />
                            <span>Selecionado</span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Ações da Preferência */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-4 border-t border-gray-100">
                    <button
                      type="button"
                      onClick={() => setModoPreferenciaPagamento(false)}
                      className="btn btn-secondary text-xs py-2.5 px-4 flex items-center justify-center gap-1.5 cursor-pointer min-h-[44px]"
                    >
                      <span>Ver Minuta / Painel ZapSign</span>
                    </button>

                    <div className="flex flex-col sm:flex-row items-center gap-2">
                      <button
                        type="button"
                        onClick={handleVerificarAssinatura}
                        disabled={verificandoAssinatura}
                        className="btn btn-secondary text-xs py-2.5 px-4 flex items-center justify-center gap-2 cursor-pointer w-full sm:w-auto min-h-[44px]"
                        title="Verificar se a Corretora já assinou no ZapSign"
                      >
                        {verificandoAssinatura ? (
                          <Loader2 size={13} className="animate-spin text-primary" />
                        ) : (
                          <Clock size={13} className="text-amber-600" />
                        )}
                        <span>{verificandoAssinatura ? 'Verificando...' : 'Verificar se Corretora Assinou'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleSalvarPreferenciaPagamento}
                        disabled={salvandoPreferencia}
                        className="btn btn-primary text-xs py-2.5 px-5 flex items-center justify-center gap-2 cursor-pointer w-full sm:w-auto shadow-sm font-bold min-h-[44px]"
                      >
                        {salvandoPreferencia && <Loader2 size={14} className="animate-spin" />}
                        <span>{preferenciaSalvaComSucesso ? 'Atualizar Preferência' : 'Salvar Preferência de Pagamento'}</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              /* ESTADO: AGUARDANDO ASSINATURA INICIAL */
              <div className="space-y-4">
                {(() => {
                  const isDuplaAssinatura = totalAssinaturas === 2 || Boolean(signUrlCorretora) || resolvedRamoConfig.ramoId === 'rc-medicos';
                  const urlProponente = signUrlProponente || signUrl || '';

                  return (
                    <>
                      <p className="text-sm text-gray-700">
                        {isDuplaAssinatura
                          ? 'A proposta foi gerada via ZapSign e necessita de 2 assinaturas (Proponente e Corretora). Utilize os links abaixo para assinar ou compartilhar:'
                          : 'A proposta foi gerada via ZapSign. Realize a assinatura digital pelo quadro abaixo ou envie o link diretamente para o cliente:'}
                      </p>

                      {signUrl ? (
                        isDuplaAssinatura ? (
                          /* CONTRATOS COM 2 ASSINATURAS: MOSTRA OS 2 LINKS, BOTÃO COPIAR APENAS DO PROPONENTE (SEM IFRAME) */
                          <div className="space-y-4">
                            {/* 1. Link de Assinatura do Proponente (Cliente) com Botão Copiar */}
                            <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-4 sm:p-5 space-y-3">
                              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                <div className="flex items-center gap-2.5">
                                  <div className="w-9 h-9 rounded-lg bg-emerald-100 text-emerald-800 flex items-center justify-center shrink-0">
                                    <UserCheck size={18} />
                                  </div>
                                  <div>
                                    <span className="text-xs font-bold uppercase tracking-wider text-emerald-950 block">
                                      1. Assinatura do Proponente (Cliente / Segurado)
                                    </span>
                                    <span className="text-xs text-emerald-800 block">
                                      {form.nome || 'Proponente'} {form.email ? `· ${form.email}` : ''}
                                    </span>
                                  </div>
                                </div>
                                {urlProponente && (
                                  <a
                                    href={urlProponente}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="btn btn-primary text-xs py-2 px-3.5 inline-flex items-center justify-center gap-1.5 font-semibold shrink-0 cursor-pointer shadow-xs min-h-[44px]"
                                  >
                                    <span>Assinar como Proponente</span>
                                    <ExternalLink size={13} />
                                  </a>
                                )}
                              </div>

                              <p className="text-xs text-gray-600">
                                Copie o link abaixo para enviar ao segurado por WhatsApp ou e-mail, ou abra em nova aba para assinar agora:
                              </p>

                              <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                                <div className="flex items-center gap-2 flex-1">
                                  <input
                                    type="text"
                                    readOnly
                                    value={urlProponente}
                                    onClick={(e) => (e.target as HTMLInputElement).select()}
                                    className="form-input text-xs font-mono bg-white text-gray-800 py-2.5 px-3 select-all flex-1 border border-gray-300 rounded-lg focus:outline-none"
                                  />
                                  <button
                                    type="button"
                                    onClick={handleCopySignUrl}
                                    className="btn btn-primary py-2.5 px-4 text-xs flex items-center gap-1.5 whitespace-nowrap cursor-pointer shadow-xs font-semibold min-h-[44px]"
                                    title="Copiar link de assinatura do Proponente"
                                  >
                                    {copiedSignUrl ? <Check size={14} className="text-emerald-300" /> : <Copy size={14} />}
                                    <span>{copiedSignUrl ? 'Copiado!' : 'Copiar Link'}</span>
                                  </button>
                                </div>
                                {cotacaoId && (
                                  <EnviarPropostaEmailButton
                                    cotacaoId={cotacaoId}
                                    clientName={form.nome}
                                    clientEmail={form.email}
                                    valor={planoSel?.parcela}
                                    cobertura={planoSel?.cobertura}
                                    label="Enviar por E-mail"
                                  />
                                )}
                              </div>
                            </div>

                            {/* 2. Link de Assinatura da Corretora (SEM botão de copiar) */}
                            <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-4 sm:p-5 space-y-3">
                              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                <div className="flex items-center gap-2.5">
                                  <div className="w-9 h-9 rounded-lg bg-amber-100 text-amber-900 flex items-center justify-center shrink-0">
                                    <Building2 size={18} />
                                  </div>
                                  <div>
                                    <span className="text-xs font-bold uppercase tracking-wider text-amber-950 block">
                                      2. Assinatura da Corretora
                                    </span>
                                    <span className="text-xs text-amber-800 block">
                                      Estipulante Coletiva / Corretora Responsável
                                    </span>
                                  </div>
                                </div>
                                {signUrlCorretora && (
                                  <a
                                    href={signUrlCorretora}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="btn btn-secondary text-xs py-2 px-3.5 inline-flex items-center justify-center gap-1.5 font-bold shrink-0 cursor-pointer shadow-2xs border border-amber-300 min-h-[44px]"
                                  >
                                    <Building2 size={14} className="text-primary" />
                                    <span>Assinar</span>
                                    <ExternalLink size={13} />
                                  </a>
                                )}
                              </div>

                              <p className="text-xs text-amber-900">
                                A Corretora recebeu notificação automática por e-mail para assinar. O corretor responsável ou administrador também pode formalizar a assinatura clicando no botão acima.
                              </p>
                            </div>
                          </div>
                        ) : (
                          /* CONTRATOS COM 1 ASSINATURA: MANTÉM O CARD + IFRAME */
                          <>
                            {/* Card com Link Copiável do ZapSign para Envio ao Cliente */}
                            <div className="bg-emerald-50/50 border border-emerald-200 rounded-xl p-4 space-y-2.5">
                              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                <span className="text-xs font-bold uppercase tracking-wider text-primary flex items-center gap-1.5">
                                  <FileText size={14} className="text-primary" />
                                  Link de Assinatura do Cliente (ZapSign)
                                </span>
                                <a
                                  href={signUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-xs text-primary hover:underline inline-flex items-center gap-1 font-semibold"
                                >
                                  Abrir em nova aba <ExternalLink size={12} />
                                </a>
                              </div>
                              <p className="text-xs text-gray-600">
                                Copie o link abaixo para enviar ao segurado por WhatsApp ou e-mail, ou conclua a assinatura no quadro interativo a seguir:
                              </p>
                              <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                                <div className="flex items-center gap-2 flex-1">
                                  <input
                                    type="text"
                                    readOnly
                                    value={signUrl}
                                    onClick={(e) => (e.target as HTMLInputElement).select()}
                                    className="form-input text-xs font-mono bg-white text-gray-800 py-2 px-3 select-all flex-1 border border-gray-300 rounded-lg focus:outline-none"
                                  />
                                  <button
                                    type="button"
                                    onClick={handleCopySignUrl}
                                    className="btn btn-primary py-2 px-3.5 text-xs flex items-center gap-1.5 whitespace-nowrap cursor-pointer shadow-xs font-semibold"
                                  >
                                    {copiedSignUrl ? <Check size={14} className="text-emerald-300" /> : <Copy size={14} />}
                                    <span>{copiedSignUrl ? 'Copiado!' : 'Copiar Link'}</span>
                                  </button>
                                </div>
                                {cotacaoId && (
                                  <EnviarPropostaEmailButton
                                    cotacaoId={cotacaoId}
                                    clientName={form.nome}
                                    clientEmail={form.email}
                                    valor={planoSel?.parcela}
                                    cobertura={planoSel?.cobertura}
                                    label="Enviar por E-mail"
                                  />
                                )}
                              </div>
                            </div>

                            <div className="border border-gray-200 rounded-xl overflow-hidden bg-white h-[520px]">
                              <iframe
                                src={signUrl}
                                className="w-full h-full border-0"
                                allow="geolocation; camera"
                                title="ZapSign Assinatura Digital"
                              />
                            </div>
                          </>
                        )
                      ) : (
                        <div className="py-12 text-center text-gray-500">
                          <Loader2 className="w-8 h-8 animate-spin text-emerald-600 mx-auto mb-2" />
                          <p className="text-sm">Carregando painel de assinatura...</p>
                        </div>
                      )}
                    </>
                  );
                })()}

                <div className="flex flex-col md:flex-row md:justify-between items-center gap-4 bg-gray-50 border border-gray-200 p-4 rounded-xl">
                  <span className="text-xs text-gray-500">
                    Após concluir a assinatura acima, clique em &quot;Verificar Assinatura&quot; para liberar a fatura de pagamento.
                  </span>
                  <div className="flex items-center gap-2">
                    {statusAssinatura === 'falta_corretora' && (
                      <button
                        type="button"
                        onClick={() => setModoPreferenciaPagamento(true)}
                        className="btn btn-secondary text-xs py-2 px-3 flex items-center space-x-1.5 cursor-pointer min-h-[44px]"
                      >
                        <CreditCard size={14} className="text-primary" />
                        <span>Registrar Preferência de Pagamento</span>
                      </button>
                    )}
                    <button
                      onClick={handleVerificarAssinatura}
                      disabled={verificandoAssinatura}
                      className="btn btn-primary text-sm whitespace-nowrap flex items-center space-x-2 cursor-pointer min-h-[44px]"
                    >
                      {verificandoAssinatura && <Loader2 className="w-4 h-4 animate-spin" />}
                      <span>{verificandoAssinatura ? 'Verificando...' : 'Verificar Assinatura'}</span>
                    </button>
                  </div>
                </div>
              </div>
            )
          ) : (
            <div className="space-y-6">
              <div className="bg-emerald-50 border border-emerald-200 p-5 rounded-xl flex items-start space-x-4">
                <Check className="w-6 h-6 text-emerald-600 flex-shrink-0 mt-1" />
                <div>
                  <h4 className="font-bold text-gray-900 text-base">Assinatura Digital Concluída</h4>
                  <p className="text-sm text-gray-700 mt-1">
                    A proposta foi devidamente assinada e o documento legal foi registrado.
                  </p>
                </div>
              </div>

              {linkPagamento ? (
                <div className="space-y-6">
                  <div className="bg-white border border-gray-200 rounded-2xl p-6 shadow-xs space-y-6">
                    {/* Cabeçalho do Card */}
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-gray-100 pb-5">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                            Fatura Emitida com Sucesso
                          </span>
                        </div>
                        <h3 className="text-xl font-bold text-gray-900 pt-1">
                          Pagamento do Seguro
                        </h3>
                        <p className="text-xs text-gray-500">
                          Gateway Oficial Asaas &bull; Suporte a PIX Instantâneo e Boleto Bancário
                        </p>
                      </div>

                      {checkoutId && (
                        <div className="text-left sm:text-right bg-gray-50 sm:bg-transparent p-3 sm:p-0 rounded-lg sm:rounded-none border sm:border-0 border-gray-100">
                          <span className="text-xs text-gray-400 block font-medium">Checkout ID</span>
                          <span className="text-xs font-mono font-bold text-gray-800">{checkoutId}</span>
                        </div>
                      )}
                    </div>

                    {/* Resumo da Cobrança */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div className="bg-gray-50 border border-gray-200 rounded-xl p-4">
                        <span className="text-xs text-gray-500 block font-medium">Data de Vencimento</span>
                        <span className="text-base font-bold text-gray-900 mt-1 block">
                          {formatDateDisplay(paymentDueDate) || 'A definir'}
                        </span>
                      </div>
                      <div className="bg-gray-50 border border-gray-200 rounded-xl p-4">
                        <span className="text-xs text-gray-500 block font-medium">Condição Selecionada</span>
                        <span className="text-base font-bold text-gray-900 mt-1 block">
                          {parcelaSel ? `${parcelaSel.qtd}x de ${formatCurrencyBRL(parcelaSel.valor)}` : 'À vista'}
                        </span>
                      </div>
                      <div className="bg-gray-50 border border-gray-200 rounded-xl p-4">
                        <span className="text-xs text-gray-500 block font-medium">Forma de Pagamento</span>
                        <span className="text-base font-bold text-primary mt-1 block">
                          {formaPagamento === 'CREDIT_CARD' ? 'Cartão de Crédito' : 'Boleto'}
                        </span>
                      </div>
                    </div>

                    {/* Copiar Link Rápido */}
                    <div className="space-y-2 bg-gray-50 border border-gray-200 rounded-xl p-4">
                      <label className="text-xs font-semibold text-gray-700 block">
                        Link Oficial da Fatura:
                      </label>
                      <div className="flex flex-col sm:flex-row items-stretch gap-2">
                        <input
                          type="text"
                          readOnly
                          value={linkPagamento}
                          onClick={(e) => (e.target as HTMLInputElement).select()}
                          className="form-input text-xs font-mono bg-white text-gray-800 py-2.5 px-3 select-all flex-1 border border-gray-300 rounded-lg focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={handleCopyPaymentUrl}
                          className="btn btn-secondary py-2.5 px-4 text-xs flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer font-semibold"
                        >
                          {copiedPaymentUrl ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}
                          <span>{copiedPaymentUrl ? 'Link Copiado!' : 'Copiar Link'}</span>
                        </button>
                      </div>
                      <p className="text-xs text-gray-500">
                        Você pode copiar e enviar este link diretamente ao segurado via WhatsApp ou e-mail.
                      </p>
                    </div>

                    {/* Aviso de Segurança e Conexão Bancária */}
                    <div className="bg-emerald-50/70 border border-emerald-200 p-4 rounded-xl flex items-start gap-3 text-xs text-emerald-900">
                      <ShieldCheck className="w-5 h-5 text-emerald-700 flex-shrink-0 mt-0.5" />
                      <div className="space-y-1">
                        <p className="font-semibold text-emerald-950">
                          Ambiente Seguro Certificado Asaas
                        </p>
                        <p className="text-emerald-800 leading-relaxed">
                          Por diretrizes de segurança bancária do Asaas, o ambiente de pagamento oficial é aberto em uma página segura com suporte a PIX QR Code instantâneo, código Copia e Cola e emissão de Boleto Bancário registrado.
                        </p>
                      </div>
                    </div>

                    {/* Botões de Ação */}
                    <div className="flex flex-col sm:flex-row gap-3 pt-2">
                      <a
                        href={linkPagamento}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn btn-primary flex items-center justify-center space-x-2 text-sm w-full sm:w-auto py-3 px-6 shadow-sm cursor-pointer"
                      >
                        <ExternalLink className="w-4 h-4" />
                        <span>Abrir Fatura e Pagar no Asaas</span>
                      </a>

                      {!publicToken && (
                        <button
                          onClick={() => {
                            router.push('/portal/cotacoes');
                            router.refresh();
                          }}
                          className="btn btn-secondary text-sm w-full sm:w-auto py-3 px-5 cursor-pointer"
                        >
                          Voltar para Cotações
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center py-8 space-y-4">
                  {paymentBlockedReason ? (
                    <div className="bg-amber-50 border border-amber-200 p-6 rounded-2xl max-w-lg w-full text-center space-y-3">
                      <div className="w-10 h-10 rounded-full bg-amber-100 text-amber-700 flex items-center justify-center mx-auto">
                        <AlertCircle className="w-5 h-5" />
                      </div>
                      <h4 className="font-bold text-amber-900 text-base">Emissão de Cobrança Retida</h4>
                      <p className="text-xs text-amber-800 leading-relaxed">
                        {paymentBlockedReason}
                      </p>
                      <div className="pt-2">
                        <button
                          type="button"
                          disabled
                          className="btn btn-secondary text-xs px-4 py-2 opacity-60 cursor-not-allowed w-full sm:w-auto"
                          title="Apenas administradores podem liberar cobranças com data de vigência anterior à data atual."
                        >
                          Emissão Bloqueada para Parceiro
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
                      <p className="text-sm text-gray-700">Aguardando emissão da fatura no Asaas...</p>
                      <button
                        type="button"
                        onClick={handleGerarPagamento}
                        disabled={gerandoPagamento}
                        className="btn btn-secondary text-xs px-4 py-2 mt-1 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {gerandoPagamento ? 'Emitindo fatura...' : 'Tentar emitir fatura novamente'}
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Drawer Slide-over de Desconto Comercial e Simulação de Comissão (Exclusivo para vendedor) */}
      {!isClientRegistration && (
        <DescontoDrawer
          isOpen={isDescontoDrawerOpen}
          onClose={() => setIsDescontoDrawerOpen(false)}
          descontoPercentual={descontoPercentual}
          onChangeDesconto={(val) => {
            setDescontoPercentual(val);
            setParcelaSel(null);
          }}
          planoSel={planoSel}
          planos={planos}
          onSelectPlano={(p) => {
            setPlanoSel(p);
            setParcelaSel(null);
          }}
          commissionRate={commissionRate}
          fontePreco={fontePreco}
          descontosDisponiveis={descontosDisponiveis}
          parcelasPermitidas={parcelasPermitidas}
          descontoTravado={modoTabela && descontoTravado}
          cupomDesconto={cupomDesconto}
        />
      )}

      {/* Modal de Assinatura Parcial (Proponente assinou, falta Corretora) */}
      <ModalAssinaturaParcial
        isOpen={modalParcialAberto}
        onClose={() => setModalParcialAberto(false)}
        onRegistrarPreferencia={() => {
          setModalParcialAberto(false);
          setModoPreferenciaPagamento(true);
        }}
        proponenteNome={form.nome}
        proponenteEmail={form.email}
        signUrlCorretora={signUrlCorretora}
      />
        </>
      )}
    </div>
  );
}
