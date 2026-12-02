'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { RefreshCw, Loader2, CreditCard } from 'lucide-react';
import { toast } from '@/components/ui/toast';

interface SincronizarAsaasButtonProps {
  id: string;
  isAdmin?: boolean;
  variant?: 'card' | 'outline' | 'compact';
  label?: string;
  onSuccess?: () => void;
}

export function SincronizarAsaasButton({
  id,
  isAdmin = false,
  variant = 'outline',
  label,
  onSuccess,
}: SincronizarAsaasButtonProps) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);

  async function handleSincronizar(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();

    setLoading(true);
    try {
      const endpoint = isAdmin
        ? `/api/admin/cotacoes/${id}/sincronizar-asaas`
        : `/api/portal/cotacoes/${id}/sincronizar-asaas`;

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });

      const body = await res.json().catch(() => ({}));

      if (!res.ok || !body.ok) {
        toast.error(body.error || 'Erro ao sincronizar cobranças com o Asaas. Verifique a chave de API.');
        return;
      }

      if (body.anachronicPurged) {
        toast.info(body.message || 'Cobrança antiga histórica desvinculada com sucesso! A cotação foi restaurada para emissão da cobrança correta.');
        if (onSuccess) {
          onSuccess();
        }
        router.refresh();
      } else if (body.paid) {
        toast.success(`Pagamento CONFIRMADO no Asaas! Cotação atualizada para ${body.statusAfter?.toUpperCase() || 'APROVADA'}.`);
        if (onSuccess) {
          onSuccess();
        }
        router.refresh();
      } else if (body.chargesFound > 0) {
        toast.warning(`Foram localizadas ${body.chargesFound} cobrança(s) no Asaas, porém nenhuma consta como paga/confirmada.`);
        if (onSuccess) {
          onSuccess();
        }
        router.refresh();
      } else {
        toast.info('Nenhuma cobrança localizada no Asaas para este cliente ou cotação.');
        if (onSuccess) {
          onSuccess();
        }
        router.refresh();
      }
    } catch {
      toast.error('Erro de comunicação ao tentar sincronizar com o Asaas.');
    } finally {
      setLoading(false);
    }
  }

  if (variant === 'card') {
    return (
      <button
        type="button"
        onClick={handleSincronizar}
        disabled={loading}
        className="act act-secondary"
        title="Consultar pagamentos e cartão de crédito no Asaas"
      >
        {loading ? (
          <>
            <Loader2 size={13} className="animate-spin" />
            <span>Consultando Asaas...</span>
          </>
        ) : (
          <>
            <RefreshCw size={13} />
            <span>{label || 'Sincronizar Pagamento Asaas'}</span>
          </>
        )}
      </button>
    );
  }

  if (variant === 'compact') {
    return (
      <button
        type="button"
        onClick={handleSincronizar}
        disabled={loading}
        className="act act-link"
        title="Sincronizar situação de pagamento com o Asaas"
      >
        {loading ? (
          <>
            <Loader2 size={12} className="animate-spin text-primary" />
            <span>Sincronizando...</span>
          </>
        ) : (
          <>
            <RefreshCw size={12} className="text-primary" />
            <span>{label || 'Sincronizar Asaas'}</span>
          </>
        )}
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={handleSincronizar}
      disabled={loading}
      className="act act-secondary"
      title="Sincronizar pagamentos e cartão de crédito no Asaas"
    >
      {loading ? (
        <>
          <Loader2 size={13} className="animate-spin text-primary" />
          <span>Consultando Asaas...</span>
        </>
      ) : (
        <>
          <RefreshCw size={13} className="text-primary" />
          <span>{label || 'Sincronizar Asaas'}</span>
        </>
      )}
    </button>
  );
}
