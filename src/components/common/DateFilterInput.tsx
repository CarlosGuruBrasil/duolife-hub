'use client';

import React from 'react';
import { DateInput } from './DateInput';

type Props = Omit<React.ComponentProps<typeof DateInput>, 'onChange'> & {
  onCommit: (valor: string) => void;
};

/** Campo de data dos filtros: só aplica data completa (ou campo limpo). */
export function DateFilterInput({ onCommit, ...props }: Props) {
  return <DateInput {...props} onChange={(e) => onCommit(e.target.value)} />;
}
