'use client';

import React, { useState } from 'react';
import { ArrowRightLeft } from 'lucide-react';
import TransferirParceiroModal from './TransferirParceiroModal';

export interface TransferirParceiroCotacaoButtonProps {
  cotacaoId: string;
  cotacaoTitle?: string;
  currentPartner?: {
    id?: string | null;
    name?: string | null;
    userName?: string | null;
    isActive?: boolean;
  };
  onSuccess?: () => void;
  className?: string;
  variant?: 'primary' | 'outline' | 'ghost' | 'icon';
  size?: 'sm' | 'md';
  children?: React.ReactNode;
}

export default function TransferirParceiroCotacaoButton({
  cotacaoId,
  cotacaoTitle = 'Cotação',
  currentPartner,
  onSuccess,
  className = '',
  variant = 'outline',
  size = 'md',
  children,
}: TransferirParceiroCotacaoButtonProps) {
  const [isOpen, setIsOpen] = useState(false);




  return (
    <>
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className={className.split(' ').includes('act') ? className : `act ${variant === 'primary' ? 'act-primary' : variant === 'ghost' || variant === 'icon' ? 'act-link' : 'act-secondary'} ${size === 'sm' ? 'act-sm' : ''} ${className}`}
        title={variant === 'icon' ? 'Mudar Parceiro / Corretor Responsável' : undefined}
      >
        {children ? (
          children
        ) : variant === 'icon' ? (
          <ArrowRightLeft className="w-4 h-4" />
        ) : (
          <>
            <ArrowRightLeft className="w-4 h-4 text-gray-500" />
            <span>Mudar parceiro</span>
          </>
        )}
      </button>

      {isOpen && (
        <TransferirParceiroModal
          isOpen={isOpen}
          onClose={() => setIsOpen(false)}
          onSuccess={onSuccess}
          tipo="cotacao"
          targetId={cotacaoId}
          targetTitle={cotacaoTitle}
          currentPartner={currentPartner}
        />
      )}
    </>
  );
}
