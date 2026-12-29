import { beforeEach, describe, expect, it, vi } from 'vitest';

// Colunas reais de signature_documents em produção (consultadas em 28/12/2026).
const COLUNAS_REAIS = new Set([
  'id', 'cotacao_id', 'client_id', 'provider', 'external_document_id', 'template_id', 'sign_url',
  'signed_file_url', 'status', 'signed_at', 'last_event_type', 'raw_payload', 'created_at', 'updated_at',
  'deadline_at',
]);

type Chamada = { texto: string; valores: unknown[] };
const chamadas: Chamada[] = [];
let documentoAnterior: Record<string, unknown> | undefined;

// Imita o Postgres: coluna inexistente em signature_documents vira o mesmo erro da produção.
const sqlMock = vi.fn((strings: TemplateStringsArray, ...valores: unknown[]) => {
  const texto = strings.join('?');
  chamadas.push({ texto, valores });

  const insert = texto.match(/INSERT INTO signature_documents\s*\(([^)]*)\)/);
  if (insert) {
    for (const coluna of insert[1].split(',').map((c) => c.trim()).filter(Boolean)) {
      if (!COLUNAS_REAIS.has(coluna)) {
        return Promise.reject(new Error(`column "${coluna}" of relation "signature_documents" does not exist`));
      }
    }
  }
  if (/FROM signature_documents/.test(texto) && /SELECT/.test(texto)) {
    const selecionadas = texto.split(/FROM signature_documents/)[0].replace(/[\s\S]*SELECT/, '');
    for (const coluna of selecionadas.split(',').map((c) => c.trim()).filter(Boolean)) {
      if (!COLUNAS_REAIS.has(coluna)) {
        return Promise.reject(new Error(`column "${coluna}" does not exist`));
      }
    }
    return Promise.resolve(documentoAnterior ? [documentoAnterior] : []);
  }
  return Promise.resolve([]);
});

vi.mock('@/lib/pg', () => ({ sql: (...args: unknown[]) => (sqlMock as any)(...args) }));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/system-settings', () => ({
  getZapSignConfig: async () => ({
    baseUrl: 'https://zapsign.test/api/v1',
    apiToken: 'token-de-teste',
    isSandbox: true,
    templateOficial: 'tpl-oficial',
    template100k: 'tpl-100k',
    templateRenovacao: 'tpl-renov',
  }),
}));
vi.mock('@/lib/pricing', () => ({
  calcularPrecoServidor: async () => ({ valorTotal: 516.67, valorParcela: 516.67, qtdParcelas: 1 }),
  precoEmissaoParams: () => ({}),
}));
vi.mock('@/lib/worksystem-sync', () => ({
  NET4LIFE_CORRETORA_ID: 'corretora_net4life_001',
  NET4LIFE_PARTNER_IDS: [],
  notifyWorkSystemEvent: vi.fn(),
}));

import { generateRcContract } from '@/lib/rc-service';

const fetchMock = vi.fn();
const cotacao = (extra: Record<string, unknown> = {}) => ({
  id: 'cot-1',
  client_id: 'cli-1',
  partner_id: 'partner_net4life_master',
  product_id: 'prod-rc-001',
  status: 'rascunho',
  client_name: 'Fulano de Tal',
  client_cpf_cnpj: '11144477735',
  premio_calculado: 516.67,
  client_data: JSON.stringify({ tipoDePlano: '100k', parcela: 1 }),
  ...extra,
});

describe('generateRcContract — gravação no banco', () => {
  beforeEach(() => {
    chamadas.length = 0;
    sqlMock.mockClear();
    documentoAnterior = undefined;
    fetchMock.mockReset().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ token: 'doc-1', status: 'pending', signers: [{ sign_url: 'https://zapsign.test/sign/1' }] }),
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  it('gera o contrato e registra o documento só com colunas que existem na tabela', async () => {
    const r = await generateRcContract(cotacao());

    expect(r).toMatchObject({ ok: true, docToken: 'doc-1', signUrl: 'https://zapsign.test/sign/1', status: 'contrato_gerado' });
    const insert = chamadas.find((c) => /INSERT INTO signature_documents/.test(c.texto))!;
    expect(insert.valores).toContain('doc-1');
    expect(insert.valores).toContain('cot-1');
  });

  it('repetir o pedido com contrato válido devolve o mesmo contrato, sem criar outro na ZapSign', async () => {
    documentoAnterior = { status: 'pending', deadline_at: null };
    const r = await generateRcContract(
      cotacao({
        status: 'contrato_gerado',
        client_data: JSON.stringify({ tipoDePlano: '100k', contratoToken: 'doc-1', signUrl: 'https://zapsign.test/sign/1' }),
      }),
    );

    expect(r).toMatchObject({ ok: true, docToken: 'doc-1', signUrl: 'https://zapsign.test/sign/1' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('contrato com prazo vencido é refeito', async () => {
    documentoAnterior = { status: 'pending', deadline_at: new Date(Date.now() - 86_400_000).toISOString() };
    const r = await generateRcContract(
      cotacao({
        status: 'contrato_gerado',
        client_data: JSON.stringify({ tipoDePlano: '100k', contratoToken: 'doc-antigo', signUrl: 'https://zapsign.test/sign/0' }),
      }),
    );

    expect(r).toMatchObject({ ok: true, docToken: 'doc-1' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
