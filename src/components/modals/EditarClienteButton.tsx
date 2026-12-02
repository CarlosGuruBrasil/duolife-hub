'use client';

import React, { useState } from 'react';
import { Pencil } from 'lucide-react';
import EditarClienteModal, { type EditarClienteModalProps } from './EditarClienteModal';

export interface EditarClienteButtonProps {
  cliente: EditarClienteModalProps['cliente'];
  onSuccess?: () => void;
  className?: string;
  variant?: 'primary' | 'outline' | 'ghost' | 'icon';
  size?: 'sm' | 'md';
  children?: React.ReactNode;
}

export default function EditarClienteButton({
  cliente,
  onSuccess,
  className = '',
  variant = 'outline',
  size = 'md',
  children,
}: EditarClienteButtonProps) {
  const [isOpen, setIsOpen] = useState(false);




  return (
    <>
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className={className.split(' ').includes('act') ? className : `act ${variant === 'primary' ? 'act-primary' : variant === 'ghost' || variant === 'icon' ? 'act-link' : 'act-secondary'} ${size === 'sm' ? 'act-sm' : ''} ${className}`}
        title="Editar Dados do Cliente"
      >
        {children ? (
          children
        ) : variant === 'icon' ? (
          <Pencil className="w-4 h-4" />
        ) : (
          <>
            <Pencil className="w-4 h-4 text-gray-500 group-hover:text-gray-700" />
            <span>Editar Cliente</span>
          </>
        )}
      </button>

      {isOpen && (
        <EditarClienteModal
          isOpen={isOpen}
          onClose={() => setIsOpen(false)}
          onSuccess={onSuccess}
          cliente={cliente}
        />
      )}
    </>
  );
}
