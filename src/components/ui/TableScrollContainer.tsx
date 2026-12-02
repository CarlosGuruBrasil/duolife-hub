'use client';

import React from 'react';

interface TableScrollContainerProps {
  children: React.ReactNode;
  className?: string;
  minWidth?: string;
}

/** Rolagem só horizontal, quando a tabela não couber. A página rola na vertical. */
export function TableScrollContainer({ children, className = '' }: TableScrollContainerProps) {
  return <div className={`relative w-full overflow-x-auto custom-scrollbar ${className}`}>{children}</div>;
}

export default TableScrollContainer;
