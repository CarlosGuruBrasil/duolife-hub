'use client';

import { useState } from 'react';
import { CreditCard, Edit, Plus, Receipt } from 'lucide-react';
import {
  GerenciarCobrancaAsaasModal,
  CobrancaAsaasInitialData,
} from './GerenciarCobrancaAsaasModal';
import { useRouter } from 'next/navigation';

interface GerenciarCobrancaButtonProps {
  cotacaoId: string;
  clientName?: string;
  initialData?: CobrancaAsaasInitialData;
  mode?: 'create' | 'edit';
  variant?: 'card' | 'table' | 'icon' | 'outline';
  label?: string;
  onSuccess?: () => void;
}

export function GerenciarCobrancaButton({
  cotacaoId,
  clientName,
  initialData,
  mode = 'create',
  variant = 'card',
  label,
  onSuccess,
}: GerenciarCobrancaButtonProps) {
  const [isOpen, setIsOpen] = useState(false);
  const router = useRouter();

  function handleSuccess() {
    if (onSuccess) {
      onSuccess();
    }
    router.refresh();
  }

  const defaultLabel =
    label || (mode === 'edit' ? 'Editar Cobrança' : 'Gerar Cobrança Asaas');

  return (
    <>
      {variant === 'card' && (
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          className={`act ${mode === 'edit' ? 'act-secondary' : 'act-primary'}`}
          title={defaultLabel}
        >
          {mode === 'edit' ? <Edit size={14} /> : <Receipt size={14} />}
          <span>{defaultLabel}</span>
        </button>
      )}

      {variant === 'outline' && (
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          className="act act-secondary"
          title={defaultLabel}
        >
          {mode === 'edit' ? <Edit size={13} /> : <Plus size={13} />}
          <span>{defaultLabel}</span>
        </button>
      )}

      {variant === 'table' && (
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          className={`inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-lg transition-colors cursor-pointer border shadow-2xs min-h-[36px] ${
            mode === 'edit'
              ? 'text-amber-800 bg-amber-50 hover:bg-amber-100 border-amber-300'
              : 'text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border-emerald-300'
          }`}
          title={defaultLabel}
        >
          {mode === 'edit' ? <Edit size={12} /> : <Receipt size={12} />}
          <span>{defaultLabel}</span>
        </button>
      )}

      {variant === 'icon' && (
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          className="p-1.5 rounded-lg text-gray-500 hover:text-amber-700 hover:bg-amber-50 transition-colors cursor-pointer min-h-[36px] min-w-[36px] flex items-center justify-center"
          title={defaultLabel}
          aria-label={defaultLabel}
        >
          {mode === 'edit' ? <Edit size={14} /> : <Plus size={14} />}
        </button>
      )}

      <GerenciarCobrancaAsaasModal
        cotacaoId={cotacaoId}
        clientName={clientName}
        initialData={initialData}
        mode={mode}
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        onSuccess={handleSuccess}
      />
    </>
  );
}
