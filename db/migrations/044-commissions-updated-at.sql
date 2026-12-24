-- O estorno de comissão (reembolso e inadimplência BR-031) grava commissions.updated_at,
-- mas a coluna nunca foi criada. Sem ela o UPDATE falha e o cancelamento não conclui.
ALTER TABLE commissions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
