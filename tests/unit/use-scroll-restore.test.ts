import { describe, it, expect, vi } from 'vitest';

vi.mock('next/navigation', () => ({ usePathname: () => '/admin/parceiros' }));
vi.mock('react', async (orig) => ({ ...(await orig<typeof import('react')>()), useEffect: vi.fn(), useRef: (v: unknown) => ({ current: v }) }));

import { chaveDaTela } from '@/components/common/useScrollRestore';

describe('chaveDaTela', () => {
  it('inclui o caminho e os filtros, para cada filtro lembrar a sua posição', () => {
    expect(chaveDaTela('/admin/parceiros', '')).toBe('scroll:/admin/parceiros');
    expect(chaveDaTela('/admin/parceiros', '?status=pending')).toBe('scroll:/admin/parceiros?status=pending');
    expect(chaveDaTela('/admin/parceiros', '?status=pending')).not.toBe(chaveDaTela('/admin/parceiros', ''));
  });
});
