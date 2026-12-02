'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { RefreshCw, Loader2 } from 'lucide-react';
import { toast } from '@/components/ui/toast';

interface VerificarZapSignButtonProps {
  id: string;
  variant?: 'card' | 'outline' | 'compact';
  label?: string;
}

export function VerificarZapSignButton({
  id,
  variant = 'outline',
  label,
}: VerificarZapSignButtonProps) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);

  async function handleVerificar(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();

    setLoading(true);
    try {
      const res = await fetch(`/api/portal/cotacoes/${id}/verificar-assinatura`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });

      const body = await res.json().catch(() => ({}));

      if (!res.ok || !body.ok) {
        toast.error(body.error || 'Erro ao consultar ZapSign. Verifique a chave de API ou se o documento ainda existe.');
        return;
      }

      if (body.assinado) {
        if (body.totalAssinaturas === 1) {
          toast.success('Contrato confirmado como 100% ASSINADO pelo cliente no ZapSign!');
        } else {
          toast.success('Contrato confirmado como 100% ASSINADO por ambas as partes no ZapSign!');
        }
      } else if (body.totalAssinaturas === 1) {
        toast.warning('O contrato ainda consta como PENDENTE da assinatura do cliente no ZapSign.');
      } else if (body.statusAssinatura === 'falta_corretora') {
        toast.warning('O Proponente já assinou! Falta a assinatura da Corretora.');
      } else if (body.statusAssinatura === 'falta_cliente') {
        toast.warning('A Corretora já assinou! Falta a assinatura do Proponente.');
      } else {
        toast.warning('O contrato ainda consta como PENDENTE de assinatura no ZapSign.');
      }
      setTimeout(() => {
        router.refresh();
      }, 1000);
    } catch {
      toast.error('Erro de comunicação ao tentar verificar assinatura no ZapSign.');
    } finally {
      setLoading(false);
    }
  }

  if (variant === 'card') {
    return (
      <button
        onClick={handleVerificar}
        disabled={loading}
        className="act act-secondary"
        title="Consultar status atualizado no ZapSign"
      >
        {loading ? (
          <>
            <Loader2 size={13} className="animate-spin" />
            <span>Consultando ZapSign...</span>
          </>
        ) : (
          <>
            <RefreshCw size={13} />
            <span>{label || 'Verificar Assinatura Agora'}</span>
          </>
        )}
      </button>
    );
  }

  if (variant === 'compact') {
    return (
      <button
        onClick={handleVerificar}
        disabled={loading}
        className="act act-link"
        title="Sincronizar status com o ZapSign"
      >
        {loading ? (
          <>
            <Loader2 size={11} className="animate-spin" />
            <span>Verificando...</span>
          </>
        ) : (
          <>
            <RefreshCw size={11} />
            <span>{label || 'Sincronizar ZapSign'}</span>
          </>
        )}
      </button>
    );
  }

  return (
    <button
      onClick={handleVerificar}
      disabled={loading}
      className="act act-secondary"
      title="Sincronizar status com o ZapSign"
    >
      {loading ? (
        <>
          <Loader2 size={13} className="animate-spin" />
          <span>Consultando ZapSign...</span>
        </>
      ) : (
        <>
          <RefreshCw size={13} />
          <span>{label || 'Verificar Status ZapSign'}</span>
        </>
      )}
    </button>
  );
}
