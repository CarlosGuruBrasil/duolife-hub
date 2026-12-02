'use client';

import React, { useState } from 'react';
import { ArrowRightLeft } from 'lucide-react';
import TransferirParceiroModal from './TransferirParceiroModal';

export interface TransferirParceiroClienteButtonProps {
  clienteId: string;
  clienteNome?: string;
  currentPartner?: {
    id?: string | null;
    name?: string | null;
    userName?: string | null;
    isActive?: boolean;
  };
  totalQuotesCount?: number;
  onSuccess?: () => void;
  className?: string;
  variant?: 'primary' | 'outline' | 'ghost' | 'icon';
  size?: 'sm' | 'md';
  children?: React.ReactNode;
}

export default function TransferirParceiroClienteButton({
  clienteId,
  clienteNome = 'Cliente',
  currentPartner,
  totalQuotesCount = 1,
  onSuccess,
  className = '',
  variant = 'outline',
  size = 'md',
  children,
}: TransferirParceiroClienteButtonProps) {
  const [isOpen, setIsOpen] = useState(false);




  return (
    <>
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className={className.split(' ').includes('act') ? className : `act ${variant === 'primary' ? 'act-primary' : variant === 'ghost' || variant === 'icon' ? 'act-link' : 'act-secondary'} ${size === 'sm' ? 'act-sm' : ''} ${className}`}
        title={variant === 'icon' ? 'Mudar Parceiro da Carteira deste Cliente' : undefined}
      >
        {children ? (
          children
        ) : variant === 'icon' ? (
          <ArrowRightLeft className="w-4 h-4" />
        ) : (
          <>
            <ArrowRightLeft className="w-4 h-4 text-gray-500" />
            <span>Mudar Parceiro da Carteira</span>
          </>
        )}
      </button>

      {isOpen && (
        <TransferirParceiroModal
          isOpen={isOpen}
          onClose={() => setIsOpen(false)}
          onSuccess={onSuccess}
          tipo="cliente"
          targetId={clienteId}
          targetTitle={`Cliente: ${clienteNome}`}
          currentPartner={currentPartner}
          totalQuotesCount={totalQuotesCount}
        />
      )}
    </>
  );
}
