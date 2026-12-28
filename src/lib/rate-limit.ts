// In-memory store com limpeza automática periódica e proteção contra estouro de memória (OOM).
// Em cluster/múltiplas instâncias, troque por Redis (ioredis / upstash).
const store = new Map<string, { count: number; reset: number }>();
const MAX_STORE_SIZE = 10_000;
const CLEANUP_INTERVAL_MS = 60_000;
let lastCleanup = Date.now();

function purgeExpired(now: number) {
  for (const [k, v] of store.entries()) {
    if (now > v.reset) {
      store.delete(k);
    }
  }
  // Se ainda estiver no limite ou acima após expiração (ataque DoS maciço), abre espaço só para o excedente.
  // Sai primeiro quem tem menos tentativas (o ruído); quem já estourou o limite fica, senão bastaria encher o
  // armazenamento para zerar o contador e voltar a tentar senhas. Empate: o mais antigo (ordem de inserção).
  if (store.size >= MAX_STORE_SIZE) {
    // Folga de 10% para não reordenar o armazenamento inteiro a cada requisição nova.
    const toDelete = store.size - MAX_STORE_SIZE + 1 + Math.floor(MAX_STORE_SIZE / 10);
    const porTentativas = [...store.entries()].sort((a, b) => a[1].count - b[1].count);
    for (let i = 0; i < toDelete; i++) store.delete(porTentativas[i][0]);
  }
}

export function rateLimit(key: string, limit: number, windowMs: number): { ok: boolean; retryAfter: number } {
  const now = Date.now();

  // Executa expurgo se o intervalo decorreu ou o tamanho atingiu o teto
  if (now - lastCleanup > CLEANUP_INTERVAL_MS || store.size >= MAX_STORE_SIZE) {
    purgeExpired(now);
    lastCleanup = now;
  }

  const entry = store.get(key);

  if (!entry || now > entry.reset) {
    store.set(key, { count: 1, reset: now + windowMs });
    return { ok: true, retryAfter: 0 };
  }

  entry.count++;
  if (entry.count > limit) {
    return { ok: false, retryAfter: Math.ceil((entry.reset - now) / 1000) };
  }

  return { ok: true, retryAfter: 0 };
}

export function rateLimitResponse(retryAfter: number) {
  return Response.json(
    { error: 'Muitas tentativas. Aguarde antes de tentar novamente.' },
    { status: 429, headers: { 'Retry-After': String(retryAfter) } }
  );
}

/**
 * IP de quem chamou. O servidor fica direto atrás do proxy do Coolify (sem Cloudflare), então só vale o que
 * o próprio proxy acrescentou: o ÚLTIMO endereço de x-forwarded-for. O que vem antes, e o cf-connecting-ip,
 * o cliente escreve como quiser. Com Cloudflare na frente, defina TRUST_CLOUDFLARE=true para usar o
 * cf-connecting-ip, que o Cloudflare sobrescreve.
 */
export function getClientIp(req: Request | { headers: Headers }): string {
  const headers = req.headers;
  if (process.env.TRUST_CLOUDFLARE === 'true') {
    const cfIp = headers.get('cf-connecting-ip')?.trim();
    if (cfIp) return cfIp;
  }
  const forwarded = headers.get('x-forwarded-for');
  if (forwarded) {
    const parts = forwarded.split(',').map((p) => p.trim()).filter(Boolean);
    const last = parts[parts.length - 1];
    if (last) return last;
  }
  const realIp = headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;
  return '127.0.0.1';
}
