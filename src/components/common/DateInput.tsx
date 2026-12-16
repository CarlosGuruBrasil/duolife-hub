'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Calendar } from 'lucide-react';
import { brDigitadoParaIso, isoParaBr, mascaraDataBr } from '@/lib/date-filters';

type Props = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange'> & {
  value?: string | null;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
};

/**
 * Campo de data sempre em dd/mm/aaaa, independente do idioma do navegador.
 * `value` e `e.target.value` continuam em aaaa-mm-dd, como no <input type="date">.
 * Só avisa a tela quando a data está completa ou o campo foi limpo.
 */
export function DateInput({ value, onChange, onBlur, min, max, className, disabled, readOnly, ...props }: Props) {
  const iso = String(value || '').slice(0, 10);
  const [texto, setTexto] = useState(isoParaBr(iso));
  const [saiu, setSaiu] = useState(false);
  const campo = useRef<HTMLInputElement>(null);
  const calendario = useRef<HTMLInputElement>(null);

  useEffect(() => setTexto(isoParaBr(iso)), [iso]);

  // Mantém a validação nativa dos formulários (data inválida ou fora de min/max).
  useEffect(() => {
    const data = brDigitadoParaIso(texto);
    let erro = '';
    if (texto && !data) erro = 'Informe uma data válida no formato dd/mm/aaaa.';
    else if (data && min && data < String(min)) erro = `A data mínima é ${isoParaBr(String(min))}.`;
    else if (data && max && data > String(max)) erro = `A data máxima é ${isoParaBr(String(max))}.`;
    campo.current?.setCustomValidity(erro);
  }, [texto, min, max]);

  const avisar = (novo: string) =>
    onChange({ target: { value: novo } } as React.ChangeEvent<HTMLInputElement>);

  const invalida = saiu && texto !== '' && !brDigitadoParaIso(texto);
  const larga = /(^|\s)(w-full|form-input)(\s|$)/.test(className || '');

  return (
    <span className={`relative ${larga ? 'block w-full' : 'inline-block'}`}>
      <input
        {...props}
        ref={campo}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder="dd/mm/aaaa"
        maxLength={10}
        size={14}
        disabled={disabled}
        readOnly={readOnly}
        className={className}
        aria-invalid={invalida || undefined}
        onFocus={(e) => {
          setSaiu(false);
          props.onFocus?.(e);
        }}
        style={{ ...props.style, paddingRight: '2.25rem' }}
        value={texto}
        onChange={(e) => {
          const novo = mascaraDataBr(e.target.value);
          setTexto(novo);
          const data = brDigitadoParaIso(novo);
          if (data) avisar(data);
          else if (!novo) avisar('');
        }}
        onBlur={(e) => {
          setSaiu(true);
          // Saiu do campo com data incompleta: não deixa o valor antigo valendo escondido.
          if (texto !== isoParaBr(iso) && !brDigitadoParaIso(texto) && iso) {
            avisar('');
            setTexto('');
          }
          onBlur?.(e);
        }}
      />
      {invalida && (
        <span role="alert" className="block text-xs font-normal text-red-600">
          Data inválida
        </span>
      )}
      <button
        type="button"
        tabIndex={-1}
        aria-label="Abrir calendário"
        disabled={disabled || readOnly}
        onClick={() => calendario.current?.showPicker()}
        className="absolute right-2 top-[0.6rem] text-gray-400 hover:text-gray-600"
      >
        <Calendar className="h-3.5 w-3.5" />
      </button>
      <input
        ref={calendario}
        type="date"
        tabIndex={-1}
        aria-hidden="true"
        value={iso}
        min={min}
        max={max}
        onChange={(e) => {
          setTexto(isoParaBr(e.target.value));
          avisar(e.target.value);
        }}
        className="pointer-events-none absolute bottom-0 right-0 h-0 w-0 opacity-0"
      />
    </span>
  );
}
