-- Migração 037: Preferências de avisos de fatura por vendedor (partner_users)
--
-- A régua de inadimplência (runDelinquencyScan) avisa o vendedor responsável pela proposta
-- sobre parcelas a vencer e vencidas. Estas colunas permitem habilitar/desabilitar cada aviso
-- individualmente por vendedor. Padrão TRUE: preserva o comportamento atual.
--
-- Quando desabilitado, nenhum e-mail da equipe (vendedor ou e-mail principal da corretora)
-- é enviado para aquela parcela; o aviso ao cliente (gatilhos com destinatário CLIENTE) continua.

ALTER TABLE partner_users
  ADD COLUMN IF NOT EXISTS notify_invoice_due_soon BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE partner_users
  ADD COLUMN IF NOT EXISTS notify_invoice_overdue BOOLEAN NOT NULL DEFAULT true;
