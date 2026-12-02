'use client';

import React, { useState } from 'react';
import { Pencil } from 'lucide-react';
import EditarPropostaModal, { type EditarPropostaModalProps } from './EditarPropostaModal';

export interface EditarPropostaButtonProps {
  cotacao: EditarPropostaModalProps['cotacao'];
  readOnlyFinancials?: boolean;
  podeCorrigirFinanceiro?: boolean;
  initialTab?: 'cliente' | 'proposta' | 'escritorio' | 'risco';
  onSuccess?: () => void;
  className?: string;
  variant?: 'primary' | 'outline' | 'ghost' | 'icon';
  size?: 'sm' | 'md';
  children?: React.ReactNode;
}

export default function EditarPropostaButton({
  cotacao,
  readOnlyFinancials,
  podeCorrigirFinanceiro,
  initialTab,
  onSuccess,
  className = '',
  variant = 'outline',
  size = 'md',
  children,
}: EditarPropostaButtonProps) {
  const [isOpen, setIsOpen] = useState(false);




  return (
    <>
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className={className.split(' ').includes('act') ? className : `act ${variant === 'primary' ? 'act-primary' : variant === 'ghost' || variant === 'icon' ? 'act-link' : 'act-secondary'} ${size === 'sm' ? 'act-sm' : ''} ${className}`}
        title="Editar Proposta / Cotação"
      >
        {children ? (
          children
        ) : variant === 'icon' ? (
          <Pencil className="w-4 h-4" />
        ) : (
          <>
            <Pencil className="w-4 h-4 text-gray-500 group-hover:text-gray-700" />
            <span>Editar proposta</span>
          </>
        )}
      </button>

      {isOpen && (
        <EditarPropostaModal
          isOpen={isOpen}
          onClose={() => setIsOpen(false)}
          onSuccess={onSuccess}
          cotacao={cotacao}
          readOnlyFinancials={readOnlyFinancials}
          podeCorrigirFinanceiro={podeCorrigirFinanceiro}
          initialTab={initialTab}
        />
      )}
    </>
  );
}
