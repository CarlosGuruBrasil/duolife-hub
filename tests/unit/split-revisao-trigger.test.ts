import { describe, it, expect } from 'vitest';
import fs from 'node:fs';

const src = fs.readFileSync('src/lib/triggers/dispatcher.ts', 'utf8');

describe('gatilho padrão SPLIT_EM_REVISAO', () => {
  it('está nos gatilhos padrão, com os dois destinatários combinados', () => {
    expect(src).toContain("event_type: 'SPLIT_EM_REVISAO'");
    expect(src).toContain("template_id: 'split_em_revisao'");
    expect(src).toContain('supervisor@worknetseguros.com.br');
    expect(src).toContain('marketing@net4life.com.br');
  });
});
