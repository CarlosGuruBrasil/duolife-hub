// ponytail: defesa contra colunas jsonb que deveriam ser objeto mas chegam deformadas.
// Causa (gravação `${JSON.stringify(x)}::jsonb` com postgres.js): o valor é codificado duas vezes e
// vira string; um `col || ${...}::jsonb` sobre isso vira array de strings. Formatos reais em produção:
//   objeto | string(objeto) | string(array de strings) | array de strings(objeto)
// Normaliza todos para objeto; array = mescla dos elementos em ordem (o último vence, como `||`).
const MAX_DEPTH = 6;

function normalize(value: unknown, depth: number): Record<string, unknown> {
  if (depth > MAX_DEPTH) return {};
  if (typeof value === 'string') {
    if (!value.trim()) return {};
    try {
      return normalize(JSON.parse(value), depth + 1);
    } catch {
      return {};
    }
  }
  if (Array.isArray(value)) {
    return value.reduce<Record<string, unknown>>(
      (acc, item) => Object.assign(acc, normalize(item, depth + 1)),
      {}
    );
  }
  if (value && typeof value === 'object') return value as Record<string, unknown>;
  return {};
}

export function parseJsonbField<T extends Record<string, unknown>>(value: unknown): T {
  return normalize(value, 0) as T;
}
