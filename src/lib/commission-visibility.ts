// Regra: comissão só é vista por usuário da corretora e por corretor autônomo
// (parceiro que não está cadastrado dentro de uma corretora). Corretor/parceiro
// vinculado a uma corretora NÃO vê comissão. Sem dependência de Next ou banco.
export function canViewCommission(access: {
  isCorretoraUser: boolean;
  isInternal?: boolean;
  corretoraId: string | null;
}): boolean {
  return Boolean(access.isInternal || access.isCorretoraUser || !access.corretoraId);
}
