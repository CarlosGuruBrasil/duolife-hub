export type BadgeTone = 'ok' | 'neutral' | 'warn';

export function destinationKindLabel(kind: string, walletLabel?: string | null): string {
  switch (kind) {
    case 'issuer': return 'Fica na conta da Duolife';
    case 'sale_corretora': return 'Corretora da venda';
    case 'sale_partner': return 'Parceiro da venda';
    case 'wallet': return walletLabel ? `Carteira: ${walletLabel}` : 'Carteira cadastrada';
    default: return kind;
  }
}

export function walletStatusBadge(status: string | null | undefined, subaccountName?: string | null): { text: string; tone: BadgeTone } {
  switch (status) {
    case 'formato_ok': return { text: 'Formato válido', tone: 'neutral' };
    case 'subconta_verificada':
      return { text: subaccountName ? `Subconta verificada no Asaas: ${subaccountName}` : 'Subconta verificada no Asaas', tone: 'ok' };
    case 'confirmada': return { text: 'Confirmada', tone: 'ok' };
    default: return { text: 'Sem carteira', tone: 'warn' };
  }
}

export function readinessMessage(ready: boolean, issues: string[]): string {
  if (ready) return 'Pronta para ligar.';
  const n = issues.length;
  return n === 1 ? 'Falta 1 item antes de ligar.' : `Faltam ${n} itens antes de ligar.`;
}

export function tableStatusLabel(status: string): string {
  return ({ draft: 'Rascunho', published: 'Publicada', archived: 'Arquivada' } as Record<string, string>)[status] ?? status;
}

export function reviewReasonLabel(reason: string | null | undefined): string {
  const map: Record<string, string> = {
    split_recusado: 'O Asaas recusou o split; a cobrança foi emitida sem repasse.',
    resultado_incerto: 'Resultado incerto: não sabemos se o Asaas aplicou o split.',
    divergencia: 'O Asaas avisou divergência no repasse.',
  };
  if (reason && map[reason]) return map[reason];
  if (reason?.startsWith('PAYMENT_SPLIT_')) return `Aviso do Asaas sobre o repasse: ${reason}`;
  return reason || '—';
}

export function formatBRL(v: number): string {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v);
}

export type SplitActivity = { label: string; detail: string; tone: 'ok' | 'warn' | 'off' };

/** O split vale para uma corretora/parceiro só com carteira cadastrada, chave geral ligada e alguma tabela ligada. */
export function splitActivity(i: { hasWallet: boolean; globalOn: boolean | null; anyTableOn: boolean | null }): SplitActivity {
  if (!i.hasWallet) return { label: 'Split inativo', detail: 'Sem carteira cadastrada.', tone: 'off' };
  if (i.globalOn === false) return { label: 'Split inativo', detail: 'Carteira cadastrada, mas a chave geral do split está desligada.', tone: 'warn' };
  if (i.anyTableOn === false) return { label: 'Split inativo', detail: 'Carteira cadastrada, mas nenhuma tabela de preços está com split ligado.', tone: 'warn' };
  if (i.globalOn === null || i.anyTableOn === null) return { label: 'Carteira cadastrada', detail: 'Não foi possível conferir se o split está ligado.', tone: 'warn' };
  return { label: 'Split ativo', detail: 'Carteira cadastrada, chave geral ligada e há tabela com split ligado.', tone: 'ok' };
}
