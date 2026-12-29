import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { GET as getCep } from '../../app/api/cep/[cep]/route';
import { getClientIp, rateLimit } from '@/lib/rate-limit';

describe('Task 8: Rate Limiting e Cache de CEP e Endpoints Públicos (VULN-09, VULN-11)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('1. getClientIp com mitigação de Spoofing (VULN-11)', () => {
    const req = (headers: Record<string, string>) => new NextRequest('http://localhost:3000/api/test', { headers });

    it('sem Cloudflare na frente, ignora cf-connecting-ip forjado e usa o último IP do x-forwarded-for (o que o proxy acrescentou)', () => {
      expect(getClientIp(req({ 'cf-connecting-ip': '9.9.9.9', 'x-forwarded-for': '1.1.1.1, 203.0.113.195' }))).toBe('203.0.113.195');
    });

    it('um cliente que forja x-forwarded-for não muda o IP que o proxy viu', () => {
      expect(getClientIp(req({ 'x-forwarded-for': '6.6.6.6, 7.7.7.7, 198.51.100.42' }))).toBe('198.51.100.42');
    });

    it('com TRUST_CLOUDFLARE=true, usa cf-connecting-ip', () => {
      vi.stubEnv('TRUST_CLOUDFLARE', 'true');
      try {
        expect(getClientIp(req({ 'cf-connecting-ip': '203.0.113.195', 'x-forwarded-for': '1.1.1.1, 2.2.2.2' }))).toBe('203.0.113.195');
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('sem nenhum cabeçalho, cai no endereço local', () => {
      expect(getClientIp(req({}))).toBe('127.0.0.1');
    });
  });

  describe('1b. Limitador de tentativas ao encher o armazenamento', () => {
    it('não zera o contador de quem já estourou o limite quando o armazenamento enche', () => {
      for (let i = 0; i < 4; i++) rateLimit('login:vitima', 3, 60_000);
      expect(rateLimit('login:vitima', 3, 60_000).ok).toBe(false);
      for (let i = 0; i < 10_050; i++) rateLimit(`ruido:${i}`, 5, 60_000);
      expect(rateLimit('login:vitima', 3, 60_000).ok).toBe(false);
    });
  });

  describe('2. Rate limiting no endpoint de CEP (/api/cep/[cep])', () => {
    it('deve retornar 429 Too Many Requests quando exceder o limite de requisicoes por IP', async () => {
      const ip = '192.0.2.77';

      // Dispara 35 requisições rápidas para o mesmo IP
      let lastResponse: any = null;
      for (let i = 0; i < 35; i++) {
        const req = new NextRequest(`http://localhost:3000/api/cep/01310100`, {
          headers: { 'x-forwarded-for': ip },
        });
        lastResponse = await getCep(req, { params: Promise.resolve({ cep: '01310100' }) });
      }

      expect(lastResponse.status).toBe(429);
      const data = await lastResponse.json();
      expect(data.error).toMatch(/muitas tentativas|aguarde/i);
    });
  });

  describe('3. Cache in-memory de CEPs consultados', () => {
    it('deve responder a segunda consulta do mesmo CEP a partir do cache sem chamar provedores externos', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      const req1 = new NextRequest(`http://localhost:3000/api/cep/01001000`, {
        headers: { 'x-forwarded-for': '192.0.2.88' },
      });

      // Mock da resposta do ViaCEP
      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            cep: '01001-000',
            logradouro: 'Praça da Sé',
            complemento: 'lado ímpar',
            bairro: 'Sé',
            localidade: 'São Paulo',
            uf: 'SP',
          }),
          { status: 200 }
        )
      );

      const res1 = await getCep(req1, { params: Promise.resolve({ cep: '01001000' }) });
      expect(res1.status).toBe(200);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Segunda consulta para o mesmo CEP (deve vir do cache em memória)
      const req2 = new NextRequest(`http://localhost:3000/api/cep/01001000`, {
        headers: { 'cf-connecting-ip': '192.0.2.89' },
      });
      const res2 = await getCep(req2, { params: Promise.resolve({ cep: '01001000' }) });
      expect(res2.status).toBe(200);

      // Fetch NÃO deve ter sido chamado novamente!
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });
  });
});
