-- Migração 040: carga da planilha oficial do RC Advogados como RASCUNHO da tabela de preços
--
-- Fonte: RC ADV NOVA DUOLIFE_DESCONTOS_10_20_30_40_FORMATADOS IA corrigida.xlsx
-- Cria uma versão em rascunho (não publicada, não atribuída): nada no sistema passa a usá-la. A publicação é feita
-- pelo administrador na tela /admin/produtos/[id]/tabela-de-precos.
-- Valores exatamente como na planilha (D-B): preço de tabela em centavos e percentuais com 4 casas, sem recalcular.
-- Idempotente (chave: produto + source_ref). Se o produto prod-rc-001 não existir, não faz nada.
-- Parcelas: 1x–4x sem juros (2x–4x = preço ÷ n); 6x com 2% a.m. (juros a partir de 5 parcelas); não existe 5x.

DO $$
DECLARE
  tid TEXT := gen_random_uuid()::text;
  ver INTEGER;
  pid TEXT;
  tier_id TEXT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM products WHERE id = 'prod-rc-001') THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM price_tables WHERE product_id = 'prod-rc-001' AND source_ref = 'RC ADV NOVA DUOLIFE_DESCONTOS_10_20_30_40_FORMATADOS IA corrigida.xlsx') THEN
    RETURN;
  END IF;

  SELECT COALESCE(max(version), 0) + 1 INTO ver FROM price_tables WHERE product_id = 'prod-rc-001';

  INSERT INTO price_tables (id, product_id, version, name, status, iof_rate, interest_month, interest_from_installments,
                            interest_party, max_installments, allowed_installments, source_type, source_ref, created_by)
  VALUES (tid, 'prod-rc-001', ver, 'RC Advogados — planilha oficial 18/12', 'draft', 0.0738, 0.02, 5,
          NULL, 6, '{1,2,3,4,6}', 'spreadsheet', 'RC ADV NOVA DUOLIFE_DESCONTOS_10_20_30_40_FORMATADOS IA corrigida.xlsx', 'migration:040');

  INSERT INTO price_parties (price_table_id, party_code, label, method, payee_kind, sort_order) VALUES
    (tid, 'kev', 'KEV', 'pct_of_price', 'insurer', 1),
    (tid, 'broker', 'Corretor', 'pct_of_price', 'sale_corretora', 2),
    (tid, 'estipulante', 'Estipulante', 'pct_of_price', 'company', 3),
    (tid, 'adm', 'ADM (resto)', 'residual', 'company', 4);
  UPDATE price_tables SET interest_party = 'adm' WHERE id = tid;

  INSERT INTO price_plans (price_table_id, plan_code, display_name, coverage, deductible, list_price, max_installments, sort_order) VALUES
    (tid, '100k', 'Plano 100 Mil', 100000, 1000, 516.67, 1, 1),
    (tid, '300k', 'Plano 300 Mil', 300000, 3000, 1200.00, NULL, 2),
    (tid, '500k', 'Plano 500 Mil', 500000, 3000, 1451.67, NULL, 3),
    (tid, '1mi', '1 Milhão', 1000000, 3000, 2033.33, NULL, 4),
    (tid, '1.5mi', '1.5 Milhões', 1500000, 3000, 2660.00, NULL, 5),
    (tid, '2mi', '2 Milhões', 2000000, 3000, 3331.67, NULL, 6),
    (tid, '3mi', '3 Milhões', 3000000, 3000, 4336.67, NULL, 7);

  INSERT INTO price_tiers (price_table_id, discount_pct) VALUES (tid, 0) RETURNING id INTO tier_id;
  INSERT INTO price_tier_rates (price_table_id, tier_id, party_code, from_installments, rate) VALUES
    (tid, tier_id, 'kev', 1, 0.4139),
    (tid, tier_id, 'broker', 1, 0.3073),
    (tid, tier_id, 'estipulante', 1, 0.1304),
    (tid, tier_id, 'kev', 5, 0.3859),
    (tid, tier_id, 'broker', 5, 0.2869),
    (tid, tier_id, 'estipulante', 5, 0.1874);

  INSERT INTO price_tiers (price_table_id, discount_pct) VALUES (tid, 10) RETURNING id INTO tier_id;
  INSERT INTO price_tier_rates (price_table_id, tier_id, party_code, from_installments, rate) VALUES
    (tid, tier_id, 'kev', 1, 0.4593),
    (tid, tier_id, 'broker', 1, 0.2887),
    (tid, tier_id, 'estipulante', 1, 0.1118),
    (tid, tier_id, 'kev', 5, 0.4287),
    (tid, tier_id, 'broker', 5, 0.2695),
    (tid, tier_id, 'estipulante', 5, 0.1674);

  INSERT INTO price_tiers (price_table_id, discount_pct) VALUES (tid, 20) RETURNING id INTO tier_id;
  INSERT INTO price_tier_rates (price_table_id, tier_id, party_code, from_installments, rate) VALUES
    (tid, tier_id, 'kev', 1, 0.5167),
    (tid, tier_id, 'broker', 1, 0.2608),
    (tid, tier_id, 'estipulante', 1, 0.0931),
    (tid, tier_id, 'kev', 5, 0.4824),
    (tid, tier_id, 'broker', 5, 0.2434),
    (tid, tier_id, 'estipulante', 5, 0.1507);

  INSERT INTO price_tiers (price_table_id, discount_pct) VALUES (tid, 30) RETURNING id INTO tier_id;
  INSERT INTO price_tier_rates (price_table_id, tier_id, party_code, from_installments, rate) VALUES
    (tid, tier_id, 'kev', 1, 0.5908),
    (tid, tier_id, 'broker', 1, 0.2049),
    (tid, tier_id, 'estipulante', 1, 0.0838),
    (tid, tier_id, 'kev', 5, 0.5513),
    (tid, tier_id, 'broker', 5, 0.1913),
    (tid, tier_id, 'estipulante', 5, 0.1417);

  INSERT INTO price_tiers (price_table_id, discount_pct) VALUES (tid, 40) RETURNING id INTO tier_id;
  INSERT INTO price_tier_rates (price_table_id, tier_id, party_code, from_installments, rate) VALUES
    (tid, tier_id, 'kev', 1, 0.6889),
    (tid, tier_id, 'broker', 1, 0.1397),
    (tid, tier_id, 'estipulante', 1, 0.0652),
    (tid, tier_id, 'kev', 5, 0.6431),
    (tid, tier_id, 'broker', 5, 0.1304),
    (tid, tier_id, 'estipulante', 5, 0.1213);

END $$;
