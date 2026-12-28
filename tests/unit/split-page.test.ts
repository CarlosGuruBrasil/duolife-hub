import { describe, it, expect } from 'vitest';
import {
  destinationKindLabel,
  walletStatusBadge,
  readinessMessage,
  tableStatusLabel,
  reviewReasonLabel,
  formatBRL,
} from '@/lib/split/ui-helpers';

describe('ui-helpers do split', () => {
  it('rótulo de destino por kind, com o nome da carteira quando for carteira', () => {
    expect(destinationKindLabel('issuer')).toBe('Fica na conta da Duolife');
    expect(destinationKindLabel('sale_corretora')).toBe('Corretora da venda');
    expect(destinationKindLabel('sale_partner')).toBe('Parceiro da venda');
    expect(destinationKindLabel('wallet', 'KEV')).toBe('Carteira: KEV');
    expect(destinationKindLabel('wallet')).toBe('Carteira cadastrada');
  });

  it('selo por status da carteira', () => {
    expect(walletStatusBadge('formato_ok')).toMatchObject({ text: 'Formato válido', tone: 'neutral' });
    expect(walletStatusBadge('subconta_verificada')).toMatchObject({ text: 'Subconta verificada no Asaas', tone: 'ok' });
    expect(walletStatusBadge('subconta_verificada', 'KEV').text).toBe('Subconta verificada no Asaas: KEV');
    expect(walletStatusBadge('confirmada')).toMatchObject({ text: 'Confirmada', tone: 'ok' });
    expect(walletStatusBadge(null)).toMatchObject({ text: 'Sem carteira', tone: 'warn' });
  });

  it('mensagem de prontidão', () => {
    expect(readinessMessage(true, [])).toBe('Pronta para ligar.');
    expect(readinessMessage(false, ['A', 'B'])).toBe('Faltam 2 itens antes de ligar.');
    expect(readinessMessage(false, ['A'])).toBe('Falta 1 item antes de ligar.');
  });

  it('rótulos de status de tabela e motivo de revisão', () => {
    expect(tableStatusLabel('draft')).toBe('Rascunho');
    expect(tableStatusLabel('published')).toBe('Publicada');
    expect(tableStatusLabel('archived')).toBe('Arquivada');
    expect(reviewReasonLabel('split_recusado')).toContain('recusou');
    expect(reviewReasonLabel('qualquer')).toBe('qualquer');
  });

  it('formata reais', () => {
    expect(formatBRL(1200.02).replace(/\s/g, ' ')).toBe('R$ 1.200,02');
  });
});

describe('motivo vindo do webhook', () => {
  it('eventos PAYMENT_SPLIT_* viram aviso legível', async () => {
    const { reviewReasonLabel } = await import('@/lib/split/ui-helpers');
    expect(reviewReasonLabel('PAYMENT_SPLIT_DIVERGENCE_BLOCK (split abc)')).toContain('Aviso do Asaas');
  });
});

import { splitActivity } from '@/lib/split/ui-helpers';
describe('splitActivity', () => {
  it('sem carteira ⇒ inativo', () => {
    expect(splitActivity({ hasWallet: false, globalOn: true, anyTableOn: true })).toMatchObject({ label: 'Split inativo', tone: 'off' });
  });
  it('carteira + chave geral desligada ⇒ inativo (aviso)', () => {
    expect(splitActivity({ hasWallet: true, globalOn: false, anyTableOn: true })).toMatchObject({ label: 'Split inativo', tone: 'warn' });
  });
  it('carteira + chave geral ligada + nenhuma tabela ligada ⇒ inativo (aviso)', () => {
    expect(splitActivity({ hasWallet: true, globalOn: true, anyTableOn: false })).toMatchObject({ label: 'Split inativo', tone: 'warn' });
  });
  it('carteira + chave geral + tabela ligada ⇒ ativo', () => {
    expect(splitActivity({ hasWallet: true, globalOn: true, anyTableOn: true })).toMatchObject({ label: 'Split ativo', tone: 'ok' });
  });
  it('não conseguiu conferir ⇒ não afirma que está ativo', () => {
    expect(splitActivity({ hasWallet: true, globalOn: null, anyTableOn: true }).label).toBe('Carteira cadastrada');
  });
});
