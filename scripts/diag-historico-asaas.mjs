// Diagnóstico SOMENTE LEITURA: mede o histórico de cobranças Asaas recuperável via webhook_events.
// Uso: node scripts/diag-historico-asaas.mjs   (ou DATABASE_URL=... node scripts/diag-historico-asaas.mjs)
import fs from 'fs';
const env = fs.readFileSync('.env.local','utf8');
const url = (process.env.DATABASE_URL || env.match(/^DATABASE_URL=(.*)$/m)[1]).trim().replace(/^["']|["']$/g,'');
const { default: postgres } = await import(process.cwd()+'/node_modules/postgres/src/index.js');
const sql = postgres(url, { max: 1, idle_timeout: 5, connect_timeout: 15 });
try {
  await sql.begin('read only', async (tx) => {
    const a = await tx`SELECT provider, event_type, COUNT(*)::int n, MIN(created_at)::date de, MAX(created_at)::date ate FROM webhook_events GROUP BY 1,2 ORDER BY 1,3 DESC`;
    console.table(a);
    const b = await tx`SELECT COUNT(DISTINCT payload->'payment'->>'id')::int cobrancas_unicas,
      COUNT(DISTINCT payload->'payment'->>'externalReference')::int ext_refs
      FROM webhook_events WHERE LOWER(provider)='asaas'`;
    console.table(b);
    const c = await tx`SELECT COUNT(DISTINCT w.payload->'payment'->>'id')::int ausentes_no_banco
      FROM webhook_events w
      WHERE LOWER(w.provider)='asaas' AND w.payload->'payment'->>'id' IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM payment_installments pi WHERE pi.external_payment_id = w.payload->'payment'->>'id')
        AND NOT EXISTS (SELECT 1 FROM payment_orders po WHERE po.external_payment_id = w.payload->'payment'->>'id')`;
    console.table(c);
    const d = await tx`SELECT jsonb_object_keys(payload) k, COUNT(*)::int FROM webhook_events WHERE LOWER(provider)='asaas' GROUP BY 1`;
    console.table(d);
  });
} catch (e) { console.error('ERRO:', e.message); }
await sql.end();
