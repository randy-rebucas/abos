-- POS security (Milestone 4a, ADR-012, ADR-022). Per-terminal invoice, return and Z numbers come
-- from app_pos_next() and never reset; insert triggers make every sale, return and Z reading use the
-- number just issued in the same transaction, so numbers are gap-free and never reused. Sales and
-- their lines, payments, returns, cash movements and Z readings are insert-only; a sale can be voided
-- once, and a cash session closed once. POS rows are visible per branch (app_pos_visible).
--> statement-breakpoint
-- Branch-scoped visibility: members who can see the branch, and support staff with a live grant.
CREATE FUNCTION app_pos_visible(p_branch uuid) RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT app_branch_visible(p_branch) OR app_support_active() $$
--> statement-breakpoint
-- Issues the next invoice, return or Z number for a terminal. The row lock serializes a terminal.
CREATE FUNCTION app_pos_next(p_terminal uuid, p_kind text) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := app_tenant_id();
  v_branch uuid;
  v_status text;
  v_next bigint;
BEGIN
  IF v_tenant IS NULL OR app_membership_id() IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  IF NOT app_feature_enabled(v_tenant, 'pos') THEN
    RAISE EXCEPTION 'feature_not_in_plan' USING ERRCODE = 'AB000';
  END IF;
  IF NOT app_has_permission(CASE p_kind WHEN 'invoice' THEN 'pos.sell' WHEN 'return' THEN 'pos.refund'
                                        WHEN 'z' THEN 'pos.z_reading' END) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  SELECT t.branch_id, t.status INTO v_branch, v_status FROM pos_terminals t
  WHERE t.id = p_terminal AND t.tenant_id = v_tenant;
  IF NOT FOUND OR NOT app_branch_visible(v_branch) THEN
    RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'terminal';
  END IF;
  IF v_status <> 'active' AND p_kind <> 'z' THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'terminal retired';
  END IF;
  INSERT INTO pos_terminal_sequences (tenant_id, terminal_id, kind, last_value) VALUES (v_tenant, p_terminal, p_kind, 1)
  ON CONFLICT (terminal_id, kind) DO UPDATE SET last_value = pos_terminal_sequences.last_value + 1
  RETURNING last_value INTO v_next;
  RETURN v_next;
END $$
--> statement-breakpoint
-- The number on a new sale, return or Z reading must be the one just issued for its terminal.
CREATE FUNCTION app_pos_check_number(p_terminal uuid, p_kind text, p_no bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pos_terminal_sequences q
                 WHERE q.terminal_id = p_terminal AND q.kind = p_kind AND q.last_value = p_no) THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = p_kind || ' number not issued';
  END IF;
END $$
--> statement-breakpoint
-- A sale belongs to an open session of its terminal, and to the terminal's branch and warehouse.
CREATE FUNCTION app_guard_sale_insert() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM app_pos_check_number(NEW.terminal_id, 'invoice', NEW.invoice_no);
  IF NOT EXISTS (SELECT 1 FROM cash_sessions s JOIN pos_terminals t ON t.id = s.terminal_id
                 WHERE s.id = NEW.session_id AND s.terminal_id = NEW.terminal_id AND s.status = 'open'
                   AND t.branch_id = NEW.branch_id AND t.warehouse_id = NEW.warehouse_id
                   AND s.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'session_required' USING ERRCODE = 'AB000';
  END IF;
  IF NEW.status <> 'completed' THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'a new sale is completed';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER sales_insert_guard BEFORE INSERT ON sales FOR EACH ROW EXECUTE FUNCTION app_guard_sale_insert()
--> statement-breakpoint
-- The only change to a sale is voiding it once; nothing else on it ever changes.
CREATE FUNCTION app_guard_sale_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_void text[] := ARRAY['status', 'voided_at', 'voided_by', 'void_reason'];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'sales are never deleted' USING ERRCODE = 'AB000'; END IF;
  IF OLD.status <> 'completed' OR NEW.status <> 'voided' OR NEW.voided_at IS NULL OR NEW.void_reason IS NULL
     OR (to_jsonb(NEW) - v_void) <> (to_jsonb(OLD) - v_void) THEN
    RAISE EXCEPTION 'sale_not_voidable' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER sales_update_guard BEFORE UPDATE OR DELETE ON sales FOR EACH ROW EXECUTE FUNCTION app_guard_sale_update()
--> statement-breakpoint
CREATE FUNCTION app_guard_sale_return_insert() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM app_pos_check_number(NEW.terminal_id, 'return', NEW.return_no);
  IF NOT EXISTS (SELECT 1 FROM cash_sessions s JOIN pos_terminals t ON t.id = s.terminal_id
                 WHERE s.id = NEW.session_id AND s.terminal_id = NEW.terminal_id AND s.status = 'open'
                   AND t.branch_id = NEW.branch_id AND t.warehouse_id = NEW.warehouse_id
                   AND s.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'session_required' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER sale_returns_insert_guard BEFORE INSERT ON sale_returns FOR EACH ROW EXECUTE FUNCTION app_guard_sale_return_insert()
--> statement-breakpoint
-- A Z reading closes the day only when no session is open on the terminal.
CREATE FUNCTION app_guard_z_reading_insert() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM app_pos_check_number(NEW.terminal_id, 'z', NEW.z_no);
  IF EXISTS (SELECT 1 FROM cash_sessions s WHERE s.terminal_id = NEW.terminal_id AND s.status = 'open') THEN
    RAISE EXCEPTION 'session_open' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER z_readings_insert_guard BEFORE INSERT ON z_readings FOR EACH ROW EXECUTE FUNCTION app_guard_z_reading_insert()
--> statement-breakpoint
-- A cash session is opened once and closed once; its opening never changes.
CREATE FUNCTION app_guard_cash_session() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_close text[] := ARRAY['status', 'closed_by', 'closed_at', 'expected_cash', 'counted_cash', 'note'];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'cash sessions are never deleted' USING ERRCODE = 'AB000'; END IF;
  IF OLD.status <> 'open' OR NEW.status <> 'closed' OR (to_jsonb(NEW) - v_close) <> (to_jsonb(OLD) - v_close) THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'cash session already closed';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER cash_sessions_guard BEFORE UPDATE OR DELETE ON cash_sessions FOR EACH ROW EXECUTE FUNCTION app_guard_cash_session()
--> statement-breakpoint
CREATE TRIGGER sale_lines_append_only BEFORE UPDATE OR DELETE ON sale_lines FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER sale_payments_append_only BEFORE UPDATE OR DELETE ON sale_payments FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER sale_returns_append_only BEFORE UPDATE OR DELETE ON sale_returns FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER sale_return_lines_append_only BEFORE UPDATE OR DELETE ON sale_return_lines FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER cash_movements_append_only BEFORE UPDATE OR DELETE ON cash_movements FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER z_readings_append_only BEFORE UPDATE OR DELETE ON z_readings FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER pos_settings_touch BEFORE UPDATE ON pos_settings FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER pos_terminals_touch BEFORE UPDATE ON pos_terminals FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER promotions_touch BEFORE UPDATE ON promotions FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_post_movement(
  p_variant uuid, p_warehouse uuid, p_lot uuid, p_type text, p_quantity numeric,
  p_unit_cost bigint, p_in_value bigint,
  p_source_type text, p_source_id uuid, p_source_line_id uuid
) RETURNS TABLE (m_id uuid, m_value bigint, m_unit_cost bigint, m_on_hand_after numeric, m_value_after bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := app_tenant_id();
  v_perm text;
  v_types text[];
  v_track boolean;
  v_kind text;
  v_sku text;
  v_on_hand numeric;
  v_value bigint;
  v_last bigint;
  v_reorder numeric;
  v_lot_on_hand numeric;
  v_mv_value bigint;
  v_unit bigint;
  v_id uuid;
  v_source_ok boolean;
BEGIN
  IF v_tenant IS NULL OR app_membership_id() IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  CASE p_source_type
    WHEN 'stock_adjustment' THEN v_perm := 'inventory.adjust'; v_types := ARRAY['opening', 'adjustment'];
      SELECT EXISTS (SELECT 1 FROM stock_adjustments d WHERE d.id = p_source_id AND d.tenant_id = v_tenant) INTO v_source_ok;
    WHEN 'stock_count' THEN v_perm := 'inventory.adjust'; v_types := ARRAY['count'];
      SELECT EXISTS (SELECT 1 FROM stock_counts d WHERE d.id = p_source_id AND d.tenant_id = v_tenant) INTO v_source_ok;
    WHEN 'stock_transfer' THEN v_perm := 'inventory.transfer'; v_types := ARRAY['transfer_out', 'transfer_in', 'transfer_shortage'];
      SELECT EXISTS (SELECT 1 FROM stock_transfers d WHERE d.id = p_source_id AND d.tenant_id = v_tenant) INTO v_source_ok;
    WHEN 'goods_receipt' THEN v_perm := 'procurement.receive'; v_types := ARRAY['receipt'];
      SELECT EXISTS (SELECT 1 FROM goods_receipts d WHERE d.id = p_source_id AND d.tenant_id = v_tenant) INTO v_source_ok;
    WHEN 'purchase_return' THEN v_perm := 'procurement.receive'; v_types := ARRAY['purchase_return'];
      SELECT EXISTS (SELECT 1 FROM purchase_returns d WHERE d.id = p_source_id AND d.tenant_id = v_tenant) INTO v_source_ok;
    WHEN 'sale' THEN
      v_perm := CASE WHEN p_type = 'sale_void' THEN 'pos.void' ELSE 'pos.sell' END; v_types := ARRAY['sale', 'sale_void'];
      SELECT EXISTS (SELECT 1 FROM sales d WHERE d.id = p_source_id AND d.tenant_id = v_tenant) INTO v_source_ok;
    WHEN 'sale_return' THEN v_perm := 'pos.refund'; v_types := ARRAY['sale_return'];
      SELECT EXISTS (SELECT 1 FROM sale_returns d WHERE d.id = p_source_id AND d.tenant_id = v_tenant) INTO v_source_ok;
    ELSE RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'unknown source type';
  END CASE;
  IF NOT app_has_permission(v_perm) THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000'; END IF;
  -- POS sales move stock under the pos feature; every other source needs inventory.
  IF (p_source_type IN ('sale', 'sale_return') AND NOT app_feature_enabled(v_tenant, 'pos'))
     OR (p_source_type NOT IN ('sale', 'sale_return') AND NOT app_feature_enabled(v_tenant, 'inventory'))
     OR (p_source_type IN ('goods_receipt', 'purchase_return') AND NOT app_feature_enabled(v_tenant, 'procurement')) THEN
    RAISE EXCEPTION 'feature_not_in_plan' USING ERRCODE = 'AB000';
  END IF;
  IF NOT (p_type = ANY (v_types)) OR NOT v_source_ok THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'movement does not match its source';
  END IF;
  IF p_quantity IS NULL OR p_quantity = 0 OR p_quantity <> round(p_quantity, 3) THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'quantity';
  END IF;

  SELECT p.track_expiry, p.kind, v.sku INTO v_track, v_kind, v_sku
  FROM product_variants v JOIN products p ON p.id = v.product_id AND p.tenant_id = v.tenant_id
  WHERE v.id = p_variant AND v.tenant_id = v_tenant;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'variant'; END IF;
  IF v_kind <> 'product' THEN RAISE EXCEPTION 'not_stockable' USING ERRCODE = 'AB000', DETAIL = v_sku; END IF;
  IF NOT EXISTS (SELECT 1 FROM warehouses w WHERE w.id = p_warehouse AND w.tenant_id = v_tenant) THEN
    RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'warehouse';
  END IF;
  IF v_track AND p_lot IS NULL THEN RAISE EXCEPTION 'lot_required' USING ERRCODE = 'AB000', DETAIL = v_sku; END IF;
  IF NOT v_track AND p_lot IS NOT NULL THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'this product does not track lots';
  END IF;
  IF p_lot IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM stock_lots l WHERE l.id = p_lot AND l.tenant_id = v_tenant AND l.variant_id = p_variant) THEN
    RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'lot';
  END IF;

  INSERT INTO inventory_balances (tenant_id, variant_id, warehouse_id) VALUES (v_tenant, p_variant, p_warehouse)
  ON CONFLICT (variant_id, warehouse_id) DO NOTHING;
  SELECT b.on_hand, b.value, b.last_unit_cost, b.reorder_level INTO v_on_hand, v_value, v_last, v_reorder
  FROM inventory_balances b WHERE b.variant_id = p_variant AND b.warehouse_id = p_warehouse FOR UPDATE;

  IF p_quantity > 0 THEN
    v_mv_value := coalesce(p_in_value, round(p_quantity * coalesce(
      p_unit_cost, CASE WHEN v_on_hand > 0 THEN round(v_value / v_on_hand) END, v_last, 0)));
    IF v_mv_value < 0 THEN RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'value'; END IF;
  ELSE
    IF v_on_hand + p_quantity < 0 THEN
      RAISE EXCEPTION 'insufficient_stock' USING ERRCODE = 'AB000', DETAIL = v_sku;
    END IF;
    v_mv_value := CASE WHEN v_on_hand + p_quantity = 0 THEN -v_value
                       ELSE -round(v_value * (-p_quantity) / v_on_hand) END;
  END IF;
  v_unit := round(abs(v_mv_value) / abs(p_quantity));

  IF p_lot IS NOT NULL THEN
    INSERT INTO inventory_lot_balances (tenant_id, lot_id, warehouse_id, variant_id)
    VALUES (v_tenant, p_lot, p_warehouse, p_variant) ON CONFLICT (lot_id, warehouse_id) DO NOTHING;
    SELECT lb.on_hand INTO v_lot_on_hand FROM inventory_lot_balances lb
    WHERE lb.lot_id = p_lot AND lb.warehouse_id = p_warehouse FOR UPDATE;
    IF v_lot_on_hand + p_quantity < 0 THEN
      RAISE EXCEPTION 'insufficient_stock' USING ERRCODE = 'AB000', DETAIL = v_sku;
    END IF;
    UPDATE inventory_lot_balances lb SET on_hand = lb.on_hand + p_quantity, updated_at = now()
    WHERE lb.lot_id = p_lot AND lb.warehouse_id = p_warehouse;
  END IF;

  UPDATE inventory_balances b
  SET on_hand = v_on_hand + p_quantity, value = v_value + v_mv_value,
      last_unit_cost = CASE WHEN p_quantity > 0 THEN v_unit ELSE b.last_unit_cost END
  WHERE b.variant_id = p_variant AND b.warehouse_id = p_warehouse;

  INSERT INTO inventory_movements (tenant_id, variant_id, warehouse_id, lot_id, type, quantity, value, unit_cost,
    on_hand_after, value_after, source_type, source_id, source_line_id, actor_user_id)
  VALUES (v_tenant, p_variant, p_warehouse, p_lot, p_type, p_quantity, v_mv_value, v_unit,
    v_on_hand + p_quantity, v_value + v_mv_value, p_source_type, p_source_id, p_source_line_id, app_user_id())
  RETURNING id INTO v_id;

  IF p_quantity < 0 AND v_reorder IS NOT NULL AND v_on_hand > v_reorder AND v_on_hand + p_quantity <= v_reorder THEN
    INSERT INTO outbox_events (tenant_id, type, payload) VALUES (v_tenant, 'inventory.low_stock',
      jsonb_build_object('variantId', p_variant, 'warehouseId', p_warehouse,
        'onHand', v_on_hand + p_quantity, 'reorderLevel', v_reorder));
  END IF;

  RETURN QUERY SELECT v_id, v_mv_value, v_unit, v_on_hand + p_quantity, v_value + v_mv_value;
END $$
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_pos_visible(uuid), app_pos_next(uuid, text) TO abos_app
--> statement-breakpoint
GRANT SELECT ON pos_settings, pos_terminals, pos_terminal_sequences, cash_sessions, cash_movements, promotions,
  sales, sale_lines, sale_payments, sale_returns, sale_return_lines, z_readings TO abos_app
--> statement-breakpoint
GRANT INSERT, UPDATE ON pos_settings, pos_terminals, promotions, cash_sessions TO abos_app
--> statement-breakpoint
GRANT INSERT ON cash_movements, sales, sale_lines, sale_payments, sale_returns, sale_return_lines, z_readings TO abos_app
--> statement-breakpoint
GRANT UPDATE (status, voided_at, voided_by, void_reason) ON sales TO abos_app
--> statement-breakpoint
ALTER TABLE pos_settings ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY pos_settings_select ON pos_settings FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY pos_settings_insert ON pos_settings FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('pos.manage') AND app_has_feature('pos'))
--> statement-breakpoint
CREATE POLICY pos_settings_update ON pos_settings FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('pos.manage') AND app_has_feature('pos')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('pos.manage') AND app_has_feature('pos'))
--> statement-breakpoint
ALTER TABLE pos_terminals ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY pos_terminals_select ON pos_terminals FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY pos_terminals_insert ON pos_terminals FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('pos.manage') AND app_has_feature('pos'))
--> statement-breakpoint
CREATE POLICY pos_terminals_update ON pos_terminals FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('pos.manage') AND app_has_feature('pos')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('pos.manage') AND app_has_feature('pos'))
--> statement-breakpoint
ALTER TABLE pos_terminal_sequences ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY pos_terminal_sequences_select ON pos_terminal_sequences FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
ALTER TABLE promotions ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY promotions_select ON promotions FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY promotions_insert ON promotions FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('pos.manage') AND app_has_feature('pos'))
--> statement-breakpoint
CREATE POLICY promotions_update ON promotions FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('pos.manage') AND app_has_feature('pos')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('pos.manage') AND app_has_feature('pos'))
--> statement-breakpoint
ALTER TABLE cash_sessions ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY cash_sessions_select ON cash_sessions FOR SELECT USING (tenant_id = app_tenant_id() AND app_pos_visible(branch_id))
--> statement-breakpoint
CREATE POLICY cash_sessions_insert ON cash_sessions FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('pos.sell') AND app_has_feature('pos') AND app_branch_visible(branch_id))
--> statement-breakpoint
CREATE POLICY cash_sessions_update ON cash_sessions FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('pos.sell') AND app_has_feature('pos') AND app_branch_visible(branch_id)) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('pos.sell') AND app_has_feature('pos') AND app_branch_visible(branch_id))
--> statement-breakpoint
ALTER TABLE cash_movements ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY cash_movements_select ON cash_movements FOR SELECT USING (tenant_id = app_tenant_id() AND EXISTS (SELECT 1 FROM cash_sessions p WHERE p.id = session_id))
--> statement-breakpoint
CREATE POLICY cash_movements_insert ON cash_movements FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('pos.sell') AND app_has_feature('pos'))
--> statement-breakpoint
ALTER TABLE sales ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY sales_select ON sales FOR SELECT USING (tenant_id = app_tenant_id() AND app_pos_visible(branch_id))
--> statement-breakpoint
CREATE POLICY sales_insert ON sales FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('pos.sell') AND app_has_feature('pos') AND app_branch_visible(branch_id))
--> statement-breakpoint
CREATE POLICY sales_update ON sales FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('pos.void') AND app_has_feature('pos') AND app_branch_visible(branch_id)) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('pos.void') AND app_has_feature('pos') AND app_branch_visible(branch_id))
--> statement-breakpoint
ALTER TABLE sale_lines ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY sale_lines_select ON sale_lines FOR SELECT USING (tenant_id = app_tenant_id() AND EXISTS (SELECT 1 FROM sales p WHERE p.id = sale_id))
--> statement-breakpoint
CREATE POLICY sale_lines_insert ON sale_lines FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('pos.sell') AND app_has_feature('pos'))
--> statement-breakpoint
ALTER TABLE sale_payments ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY sale_payments_select ON sale_payments FOR SELECT USING (tenant_id = app_tenant_id() AND EXISTS (SELECT 1 FROM sales p WHERE p.id = sale_id))
--> statement-breakpoint
CREATE POLICY sale_payments_insert ON sale_payments FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('pos.sell') AND app_has_feature('pos'))
--> statement-breakpoint
ALTER TABLE sale_returns ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY sale_returns_select ON sale_returns FOR SELECT USING (tenant_id = app_tenant_id() AND app_pos_visible(branch_id))
--> statement-breakpoint
CREATE POLICY sale_returns_insert ON sale_returns FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('pos.refund') AND app_has_feature('pos') AND app_branch_visible(branch_id))
--> statement-breakpoint
ALTER TABLE sale_return_lines ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY sale_return_lines_select ON sale_return_lines FOR SELECT USING (tenant_id = app_tenant_id() AND EXISTS (SELECT 1 FROM sale_returns p WHERE p.id = return_id))
--> statement-breakpoint
CREATE POLICY sale_return_lines_insert ON sale_return_lines FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('pos.refund') AND app_has_feature('pos'))
--> statement-breakpoint
ALTER TABLE z_readings ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY z_readings_select ON z_readings FOR SELECT USING (tenant_id = app_tenant_id() AND app_pos_visible(branch_id))
--> statement-breakpoint
CREATE POLICY z_readings_insert ON z_readings FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('pos.z_reading') AND app_has_feature('pos') AND app_branch_visible(branch_id))
