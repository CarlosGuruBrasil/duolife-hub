import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { opcionalSeVazio } from '@/lib/zod-vazio';

const schema = z.object({
  telefone: opcionalSeVazio(z.string().trim().min(8)),
  email: opcionalSeVazio(z.string().trim().email()),
});

describe('opcionalSeVazio', () => {
  it('vazio ou só espaços vira "não informado" (campo some do resultado)', () => {
    const r = schema.parse({ telefone: '', email: '   ' });
    expect(r.telefone).toBeUndefined();
    expect(r.email).toBeUndefined();
  });
  it('ausente continua válido', () => {
    expect(schema.parse({})).toEqual({});
  });
  it('preenchido segue a regra do schema', () => {
    expect(schema.safeParse({ telefone: '123' }).success).toBe(false);
    expect(schema.safeParse({ email: 'invalido' }).success).toBe(false);
    expect(schema.parse({ telefone: '47 99999-0000', email: 'a@b.com' })).toEqual({ telefone: '47 99999-0000', email: 'a@b.com' });
  });
});
