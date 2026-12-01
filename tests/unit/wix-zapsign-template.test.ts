import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import {
  determinarTemplateZapSignNet4Life,
  montarVariaveisTemplateZapSign,
} from '@/lib/zapsign-template-service';
import { DEFAULT_ZAPSIGN_TEMPLATES } from '@/lib/system-settings';

const {
  mockSql,
  mockAuthenticateWixRequest,
  mockGetZapSignConfig,
  mockCancelarDocumentoZapSign,
} = vi.hoisted(() => {
  const sqlFn: any = vi.fn();
  sqlFn.unsafe = vi.fn();
  sqlFn.json = (val: any) => JSON.stringify(val);

  return {
    mockSql: sqlFn,
    mockAuthenticateWixRequest: vi.fn(),
    mockGetZapSignConfig: vi.fn(),
    mockCancelarDocumentoZapSign: vi.fn(),
  };
});

vi.mock('@/lib/pg', () => ({
  sql: mockSql,
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('@/lib/wix-integration-auth', () => ({
  authenticateWixRequest: mockAuthenticateWixRequest,
}));

vi.mock('@/lib/system-settings', () => ({
  getZapSignConfig: mockGetZapSignConfig,
  sanitizeApiToken: (t: string) => t,
  DEFAULT_ZAPSIGN_TEMPLATES: {
    OFICIAL: '0ba7013e-3550-4f1d-92d8-2582810a3a9e',
    PLANO_100K: '22efcc24-aa53-4c84-9946-e81ef2e0c197',
    RENOVACAO: '3718fe53-33f1-47c6-80c3-d7adccc09db7',
  },
}));

vi.mock('@/lib/zapsign-direct-docs', () => ({
  cancelarDocumentoZapSign: mockCancelarDocumentoZapSign,
  criarDocumentoZapSignDireto: vi.fn(),
}));

import { POST } from '../../app/api/v1/integracao/wix/cotacoes/[id]/gerar-contrato/route';

describe('Resolução de Modelos e Variáveis ZapSign Net4Life', () => {
  it('deve selecionar o Template 100k para propostas novas de 100 mil', () => {
    const res = determinarTemplateZapSignNet4Life({
      tipo: '100k',
      cobertura: '100.000,00',
      isRenovacao: 'Não',
    });
    expect(res.templateId).toBe(DEFAULT_ZAPSIGN_TEMPLATES.PLANO_100K);
    expect(res.tipoContrato).toBe('100k');
    expect(res.is100k).toBe(true);
    expect(res.isRenovacao).toBe(false);
  });

  it('deve selecionar o Template Renovação para proposta 100k com renovação ativa', () => {
    const res = determinarTemplateZapSignNet4Life({
      tipo: '100k',
      renovacao: true,
    });
    expect(res.templateId).toBe(DEFAULT_ZAPSIGN_TEMPLATES.RENOVACAO);
    expect(res.tipoContrato).toBe('100k_renovacao');
    expect(res.isRenovacao).toBe(true);
  });

  it('deve selecionar o Template Oficial (300k até 3mm) para proposta 300k com renovação ativa', () => {
    const res = determinarTemplateZapSignNet4Life({
      tipo: '300k',
      isRenovacao: 'Sim',
    });
    expect(res.templateId).toBe(DEFAULT_ZAPSIGN_TEMPLATES.OFICIAL);
    expect(res.tipoContrato).toBe('oficial');
    expect(res.isRenovacao).toBe(true);
    expect(res.is100k).toBe(false);
  });

  it.each(['300k', '500k', '1mi', '1.5mi', '2mi', '3mi'])(
    'deve selecionar o Template Oficial para o plano %s em renovação (nunca o de renovação)',
    (tipo) => {
      const res = determinarTemplateZapSignNet4Life({
        tipo,
        valorCobertura: tipo === '300k' ? 'R$ 300.000,00' : undefined,
        renovacao: true,
      });
      expect(res.templateId).toBe(DEFAULT_ZAPSIGN_TEMPLATES.OFICIAL);
      expect(res.tipoContrato).toBe('oficial');
      expect(res.isRenovacao).toBe(true);
    }
  );

  it('deve selecionar o Template Oficial Padrão para 300k/500k/1mi novo', () => {
    const res = determinarTemplateZapSignNet4Life({
      tipo: '300k',
      cobertura: '300.000,00',
      isRenovacao: 'Não',
    });
    expect(res.templateId).toBe(DEFAULT_ZAPSIGN_TEMPLATES.OFICIAL);
    expect(res.tipoContrato).toBe('oficial');
    expect(res.isRenovacao).toBe(false);
  });

  it('deve montar variáveis com dados higienizados e endereço formatado', () => {
    const cotacao = {
      id: 'cot_123',
      client_name: 'Carlos Augusto Duarte',
      client_cpf_cnpj: '03545174905',
      client_email: 'carlosad1981@gmail.com',
      client_phone: '48984148790',
      premio_final: 310,
    };

    const clientData = {
      dataNascto: '1981-11-08',
      logradouro: 'Servidão Inácia de Medeiros',
      numero: '52',
      bairro: 'Córrego Grande',
      cidade: 'Florianópolis',
      uf: 'SC',
      cep: '88037-065',
      oab: '34567',
      dataAtividade: '2020-11-03',
      associadoEscritorio: 'Não',
      faturamentoAntes: 'R$ 200.000,00',
      faturamentoDepois: 'R$ 300.000,00',
    };

    const { variaveis, dataArray } = montarVariaveisTemplateZapSign(clientData, cotacao);

    expect(variaveis.nome).toBe('Carlos Augusto Duarte');
    expect(variaveis.cpf).toBe('035.451.749-05');
    expect(variaveis.email).toBe('carlosad1981@gmail.com');
    expect(variaveis.oab).toBe('34567');
    expect(variaveis.dataNascto).toBe('08/11/1981');
    expect(variaveis.inicioProfissional).toBe('03/11/2020');
    expect(variaveis.escritorio).toBe('Não associado');
    expect(variaveis.faturamentoAntes).toBe('R$ 200.000,00');
    expect(variaveis.faturamentoDepois).toBe('R$ 300.000,00');
    expect(variaveis.endereco).toContain('Servidão Inácia de Medeiros, nº 52');
    expect(variaveis.lgpd).toBe('X');

    // Verifica que nenhum item no dataArray possui valor nulo ou undefined
    for (const item of dataArray) {
      expect(typeof item.de).toBe('string');
      expect(typeof item.para).toBe('string');
      expect(item.para).not.toBe('null');
      expect(item.para).not.toBe('undefined');
    }
  });

  it('deve formatar CPF e celular do proponente na minuta', () => {
    const { variaveis } = montarVariaveisTemplateZapSign(
      { tipo: '300k', isRenovacao: 'Não' },
      {
        id: 'cot_fmt',
        client_name: 'Kirk Lauschner',
        client_cpf_cnpj: '98192450953',
        client_phone: '4984142529',
        premio_final: 720,
      }
    );

    expect(variaveis.cpf).toBe('981.924.509-53');
    expect(variaveis.celular).toBe('(49) 8414-2529');
  });

  it('deve exibir o período da apólice anterior (término coletado no formulário)', () => {
    const { variaveis } = montarVariaveisTemplateZapSign(
      {
        tipo: '300k',
        isRenovacao: 'Sim',
        dataInicioVigencia: '2026-11-18T15:00:00.000Z',
        vigencia: '2026-11-17T15:00:00.000Z',
        vigenciaAnterior: '2026-11-17T15:00:00.000Z',
        dataRetroativa: '2025-11-18T15:00:00.000Z',
      },
      {
        id: 'cot_ren',
        client_name: 'Kirk Lauschner',
        client_cpf_cnpj: '98192450953',
        premio_final: 720,
      }
    );

    // {{vigencia}} segue com o período novo (é o único ponto do contrato com as datas);
    // o período anterior fica em vigencia_apolice_atual para as minutas corrigidas.
    expect(variaveis.vigencia).toBe('18/11/2026 a 17/11/2027 (1 ano)');
    expect(variaveis.vigencia_apolice_atual).toBe('18/11/2025 a 17/11/2026');
    expect(variaveis.vigencia_anterior).toBe('18/11/2025 a 17/11/2026');
    expect(variaveis.inicio_vigencia).toBe('18/11/2026');
    expect(variaveis.fim_vigencia).toBe('17/11/2027');
  });

  it('não deve sobrepor a apólice anterior ao início da nova vigência', () => {
    const { variaveis } = montarVariaveisTemplateZapSign(
      {
        tipo: '1mi',
        isRenovacao: 'Sim',
        dataInicioVigencia: '2026-12-12T15:00:00.000Z',
        // cliente informou o próprio início da nova apólice como término da anterior
        vigenciaAnterior: '2026-12-12T15:00:00.000Z',
      },
      {
        id: 'cot_ren2',
        client_name: 'Maycky Fernando Zeni',
        client_cpf_cnpj: '92363296915',
        premio_final: 1220,
      }
    );

    expect(variaveis.vigencia_apolice_atual).toBe('12/12/2025 a 11/12/2026');
  });

  it('deve marcar a vigência anterior como não informada quando não houver data', () => {
    const { variaveis } = montarVariaveisTemplateZapSign(
      { tipo: '100k', isRenovacao: 'Sim' },
      {
        id: 'cot_ren3',
        client_name: 'Sem Data',
        client_cpf_cnpj: '03545174905',
        premio_final: 310,
      }
    );

    expect(variaveis.vigencia_apolice_atual).toBe('Não informada');
    // Minuta de renovação: a linha órfã "{{franquia}} {{premio}}" fica em branco.
    expect(variaveis.premio.trim()).toBe('');
    expect(variaveis.franquia.trim()).toBe('');
  });
});

describe('POST /api/v1/integracao/wix/cotacoes/[id]/gerar-contrato', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthenticateWixRequest.mockResolvedValue({ authorized: true });
    mockGetZapSignConfig.mockResolvedValue({
      apiToken: 'fake_zapsign_token',
      baseUrl: 'https://api.zapsign.com.br/api/v1',
      isSandbox: true,
      templateOficial: '0ba7013e-3550-4f1d-92d8-2582810a3a9e',
      template100k: '22efcc24-aa53-4c84-9946-e81ef2e0c197',
      templateRenovacao: '3718fe53-33f1-47c6-80c3-d7adccc09db7',
    });
  });

  it('deve rejeitar se não autorizado pela autenticação Wix', async () => {
    mockAuthenticateWixRequest.mockResolvedValueOnce({
      authorized: false,
      response: Response.json({ error: 'Não autorizado' }, { status: 401 }),
    });

    const req = new NextRequest('http://localhost:3000/api/v1/integracao/wix/cotacoes/cot_123/gerar-contrato', {
      method: 'POST',
      body: JSON.stringify({}),
    });

    const res = await POST(req, { params: Promise.resolve({ id: 'cot_123' }) });
    expect(res.status).toBe(401);
  });

  it('deve gerar contrato via modelo ZapSign (tokens) para proposta do Wix e gravar no banco', async () => {
    const mockCotacao = {
      id: 'cot_wix_999',
      client_name: 'Carlos Augusto Duarte',
      client_cpf_cnpj: '03545174905',
      client_email: 'carlosad1981@gmail.com',
      client_phone: '48984148790',
      premio_final: 310,
      status: 'rascunho',
      client_data: {
        tipo: '100k',
        parcela: 1,
      },
    };

    mockSql.mockImplementation((strings: any) => {
      const query = Array.isArray(strings) ? strings.join('') : String(strings);
      if (query.includes('FROM cotacoes WHERE id =')) {
        return [mockCotacao];
      }
      if (query.includes('FROM signature_documents')) {
        return []; // Nenhum documento existente
      }
      return [];
    });

    let capturedPayload: any = null;
    const globalFetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any, init: any) => {
      if (String(url).includes('/models/create-doc/')) {
        capturedPayload = JSON.parse(init.body);
        return {
          ok: true,
          text: async () => JSON.stringify({
            token: 'zap_doc_token_wix_789',
            signers: [{ sign_url: 'https://app.zapsign.com.br/verificar/wix_789' }],
          }),
        } as any;
      }
      return { ok: true, text: async () => '{}' } as any;
    });

    const req = new NextRequest('http://localhost:3000/api/v1/integracao/wix/cotacoes/cot_wix_999/gerar-contrato', {
      method: 'POST',
      body: JSON.stringify({}),
    });

    const res = await POST(req, { params: Promise.resolve({ id: 'cot_wix_999' }) });
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.docToken).toBe('zap_doc_token_wix_789');
    expect(body.signUrl).toBe('https://app.zapsign.com.br/verificar/wix_789');
    expect(body.status).toBe('contrato_gerado');

    // Verifica que o payload enviado à ZapSign utilizou o Template 100k e enviou tokens
    expect(capturedPayload).not.toBeNull();
    expect(capturedPayload.template_id).toBe('22efcc24-aa53-4c84-9946-e81ef2e0c197');
    expect(capturedPayload.signer_name).toBe('Carlos Augusto Duarte');
    expect(capturedPayload.data).toBeDefined();
    expect(Array.isArray(capturedPayload.data)).toBe(true);

    // Garante que NENHUM base64_pdf foi enviado
    expect(capturedPayload.base64_pdf).toBeUndefined();

    globalFetchSpy.mockRestore();
  });

  it('deixa em branco a linha órfã "{{franquia}} {{premio}}" das minutas publicadas', () => {
    const dadosRenovacao = {
      tipo: '300k',
      isRenovacao: 'Sim',
      dataInicioVigencia: '2026-11-18T15:00:00.000Z',
      vigenciaAnterior: '2026-11-17T15:00:00.000Z',
      seguradora: 'KOVR',
      limite: 'R$ 100.000,00',
    };
    const cotacao = {
      id: 'cot_compat',
      client_name: 'Kirk Lauschner',
      client_cpf_cnpj: '98192450953',
      premio_final: 720,
    };

    const oficial = montarVariaveisTemplateZapSign(dadosRenovacao, cotacao, {
      templateId: '0ba7013e-3550-4f1d-92d8-2582810a3a9e',
    }).variaveis;
    expect(oficial.vigencia).toBe('18/11/2026 a 17/11/2027 (1 ano)');
    expect(oficial.vigencia_apolice_atual).toBe('18/11/2025 a 17/11/2026');
    expect(oficial.franquia.trim()).toBe('');
    expect(oficial.premio.trim()).toBe('');
    // a franquia real do plano continua disponível
    expect(oficial.planoFranquia).not.toBe('');

    const renovacao = montarVariaveisTemplateZapSign(dadosRenovacao, cotacao, {
      templateId: '3718fe53-33f1-47c6-80c3-d7adccc09db7',
    }).variaveis;
    expect(renovacao.franquia.trim()).toBe('');
    expect(renovacao.premio.trim()).toBe('');

    // Minuta de 100k não tem a linha órfã: a franquia continua no corpo do contrato.
    const plano100k = montarVariaveisTemplateZapSign(
      { ...dadosRenovacao, tipo: '100k' },
      cotacao,
      { templateId: '22efcc24-aa53-4c84-9946-e81ef2e0c197' }
    ).variaveis;
    expect(plano100k.franquia).not.toBe('');
  });

  it('não imprime a string "null" gravada em campos antigos do cadastro', () => {
    const { variaveis } = montarVariaveisTemplateZapSign(
      {
        tipo: '100k',
        logradouro: 'Rua das Palmeiras',
        numero: '110',
        complemento: 'null',
        bairro: 'Centro',
        cidade: 'Florianópolis',
        uf: 'SC',
        cep: '88010-000',
      },
      {
        id: 'cot_null',
        client_name: 'Cliente Legado',
        client_cpf_cnpj: '03545174905',
        premio_final: 310,
      }
    );

    expect(variaveis.complemento).toBe('');
    expect(variaveis.endereco).not.toContain('null');
    expect(variaveis.endereco).toContain('Rua das Palmeiras');
  });
});
