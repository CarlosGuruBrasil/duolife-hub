-- Migração 040: unicidade das cotações criadas pelo WhatsApp
--
-- A rota POST /api/internal/rc/quotes (source 'whatsapp') é idempotente por external_ref
-- ('whatsapp:' + chave). A checagem antes do INSERT não impede duas requisições simultâneas
-- de criarem duas cotações; este índice único parcial garante no banco que existe no máximo
-- uma cotação por chave. Aditivo: não afeta cotações com external_ref de outras origens.
CREATE UNIQUE INDEX IF NOT EXISTS cotacoes_whatsapp_external_ref
  ON cotacoes (external_ref)
  WHERE external_ref LIKE 'whatsapp:%';

-- Leads criados pelo WhatsApp (PUT /api/internal/rc/leads) são idempotentes por
-- external_id ('whatsapp:' + ticketId). O índice único parcial sustenta o upsert
-- ON CONFLICT e impede lead duplicado em requisições simultâneas. Aditivo: leads de
-- outras origens (wix, duolife) não entram no predicado.
CREATE UNIQUE INDEX IF NOT EXISTS leads_whatsapp_external
  ON leads (source_system, external_id)
  WHERE source_system = 'whatsapp';
