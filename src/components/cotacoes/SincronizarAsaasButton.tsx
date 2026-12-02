'use client';

import React, { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { ModalSincronizarAsaas } from '@/components/modals/ModalSincronizarAsaas';

export function SincronizarAsaasButton() {
  const [isModalOpen, setIsModalOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setIsModalOpen(true)}
        className="act act-secondary"
        title="Sincronizar cotações com o Asaas sem disparar e-mails"
      >
        <RefreshCw size={15} strokeWidth={2.2} className="text-[var(--primary)]" />
        <span>Sincronizar Asaas</span>
      </button>

      <ModalSincronizarAsaas
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
      />
    </>
  );
}

export default SincronizarAsaasButton;
