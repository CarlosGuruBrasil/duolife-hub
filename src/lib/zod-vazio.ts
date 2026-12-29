import { z } from 'zod';

/**
 * Campo opcional de formulário: texto vazio (ou só espaços) vale como "não informado", e o valor atual é mantido.
 * Preenchido, segue a regra do schema (ex.: tamanho mínimo, e-mail válido).
 */
export function opcionalSeVazio<T extends z.ZodType>(schema: T) {
  return z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), schema.optional());
}
