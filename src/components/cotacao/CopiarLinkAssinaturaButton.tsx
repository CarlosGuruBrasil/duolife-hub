'use client';

import { useState } from 'react';
import { Copy, Check } from 'lucide-react';

interface CopiarLinkAssinaturaButtonProps {
  signUrl: string;
  tone?: 'amber' | 'purple';
  label?: string;
  className?: string;
}

export function CopiarLinkAssinaturaButton({ signUrl, label = 'Copiar Link de Assinatura', className = 'act act-primary' }: CopiarLinkAssinaturaButtonProps) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(signUrl);
    } catch {
      // Fallback para navegadores sem Clipboard API (ou contexto não seguro)
      const el = document.createElement('textarea');
      el.value = signUrl;
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      className={className}
      title="Copiar link de assinatura para enviar ao cliente"
    >
      {copied ? <Check size={14} className="shrink-0" /> : <Copy size={14} className="shrink-0" />}
      <span>{copied ? 'Link copiado' : label}</span>
    </button>
  );
}
