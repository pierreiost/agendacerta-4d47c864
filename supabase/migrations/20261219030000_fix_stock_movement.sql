-- Corrige erro "function public.adjust_product_stock(...) is not unique"
-- Remove todas as sobrecargas de adjust_product_stock e recria create_stock_movement
-- de forma autossuficiente (sem depender de adjust_product_stock).
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN ('adjust_product_stock', 'create_stock_movement')
  LOOP
    EXECUTE format('DROP FUNCTION IF EXISTS %s CASCADE', r.sig);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.create_stock_movement(
  p_venue_id uuid,
  p_product_id uuid,
  p_type text,
  p_reason text,
  p_quantity integer,
  p_unit_cost numeric DEFAULT NULL,
  p_reference_id text DEFAULT NULL,
  p_reference_type text DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_current_stock integer;
  v_new_balance integer;
  v_movement_id uuid;
  v_allow_negative boolean;
BEGIN
  IF p_quantity IS NULL OR p_quantity < 0 THEN
    RAISE EXCEPTION 'Quantidade inválida';
  END IF;

  SELECT stock_quantity INTO v_current_stock
  FROM products
  WHERE id = p_product_id AND venue_id = p_venue_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Produto não encontrado';
  END IF;

  SELECT COALESCE(allow_negative_stock, false) INTO v_allow_negative
  FROM venues
  WHERE id = p_venue_id;

  IF p_type = 'IN' THEN
    v_new_balance := v_current_stock + p_quantity;
  ELSIF p_type = 'OUT' THEN
    v_new_balance := v_current_stock - p_quantity;
  ELSIF p_type = 'ADJUSTMENT' THEN
    v_new_balance := p_quantity;
  ELSE
    RAISE EXCEPTION 'Tipo de movimentação inválido: %', p_type;
  END IF;

  IF v_new_balance < 0 AND NOT v_allow_negative THEN
    RAISE EXCEPTION 'Estoque insuficiente. Saldo atual: %, Solicitado: %', v_current_stock, p_quantity;
  END IF;

  INSERT INTO stock_movements (venue_id, product_id, type, reason, quantity, unit_cost, reference_id, reference_type, notes, balance_after, created_by)
  VALUES (p_venue_id, p_product_id, p_type, p_reason, p_quantity, p_unit_cost, NULLIF(p_reference_id, '')::uuid, p_reference_type, p_notes, v_new_balance, p_user_id)
  RETURNING id INTO v_movement_id;

  UPDATE products SET stock_quantity = v_new_balance, updated_at = now()
  WHERE id = p_product_id;

  RETURN jsonb_build_object('id', v_movement_id, 'balance_after', v_new_balance);
END;
$$;
