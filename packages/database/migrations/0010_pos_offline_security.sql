-- POS offline (Milestone 4b, ADR-023). A terminal that sells offline takes its invoice numbers from
-- blocks issued in advance by app_pos_allocate_block(), which advances the same per-terminal counter,
-- so numbers stay unique and ascending. Numbers that will never be used are cancelled explicitly.
-- Offline sales may arrive after their cash session closed; they are recorded and raise an exception.
--> statement-breakpoint
CREATE FUNCTION app_pos_allocate_block(p_terminal uuid, p_size integer) RETURNS uuid LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := app_tenant_id();
  v_branch uuid;
  v_status text;
  v_offline boolean;
  v_end bigint;
  v_id uuid;
BEGIN
  IF v_tenant IS NULL OR app_membership_id() IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  IF NOT app_feature_enabled(v_tenant, 'pos') THEN
    RAISE EXCEPTION 'feature_not_in_plan' USING ERRCODE = 'AB000';
  END IF;
  IF NOT app_has_permission('pos.sell') THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000'; END IF;
  IF p_size IS NULL OR p_size < 1 OR p_size > 5000 THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'block size';
  END IF;
  SELECT t.branch_id, t.status, t.offline_enabled INTO v_branch, v_status, v_offline FROM pos_terminals t
  WHERE t.id = p_terminal AND t.tenant_id = v_tenant;
  IF NOT FOUND OR NOT app_branch_visible(v_branch) THEN
    RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'terminal';
  END IF;
  IF v_status <> 'active' OR NOT v_offline THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'terminal does not sell offline';
  END IF;
  INSERT INTO pos_terminal_sequences (tenant_id, terminal_id, kind, last_value)
  VALUES (v_tenant, p_terminal, 'invoice', p_size)
  ON CONFLICT (terminal_id, kind) DO UPDATE SET last_value = pos_terminal_sequences.last_value + p_size
  RETURNING last_value INTO v_end;
  INSERT INTO pos_invoice_blocks (tenant_id, terminal_id, start_no, end_no, issued_by)
  VALUES (v_tenant, p_terminal, v_end - p_size + 1, v_end, app_user_id())
  RETURNING id INTO v_id;
  RETURN v_id;
END $$
--> statement-breakpoint
-- Sales on an offline terminal carry a number from one of its blocks, not cancelled; on other
-- terminals the number just issued. An offline sale may land in its session after the close.
CREATE OR REPLACE FUNCTION app_guard_sale_insert() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
DECLARE
  v_offline_terminal boolean;
BEGIN
  SELECT t.offline_enabled INTO v_offline_terminal FROM pos_terminals t WHERE t.id = NEW.terminal_id;
  IF v_offline_terminal THEN
    IF NOT EXISTS (SELECT 1 FROM pos_invoice_blocks b WHERE b.terminal_id = NEW.terminal_id
                   AND NEW.invoice_no BETWEEN b.start_no AND b.end_no)
       OR EXISTS (SELECT 1 FROM pos_number_cancellations c WHERE c.terminal_id = NEW.terminal_id
                  AND NEW.invoice_no BETWEEN c.from_no AND c.to_no) THEN
      RAISE EXCEPTION 'number_unavailable' USING ERRCODE = 'AB000';
    END IF;
  ELSE
    IF NEW.offline THEN
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'terminal does not sell offline';
    END IF;
    PERFORM app_pos_check_number(NEW.terminal_id, 'invoice', NEW.invoice_no);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM cash_sessions s JOIN pos_terminals t ON t.id = s.terminal_id
                 WHERE s.id = NEW.session_id AND s.terminal_id = NEW.terminal_id
                   AND (s.status = 'open' OR NEW.offline)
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
-- Only numbers issued in a block and not on any sale or earlier cancellation can be cancelled.
CREATE FUNCTION app_guard_number_cancellation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
BEGIN
  IF (SELECT coalesce(sum(least(b.end_no, NEW.to_no) - greatest(b.start_no, NEW.from_no) + 1), 0)
      FROM pos_invoice_blocks b WHERE b.terminal_id = NEW.terminal_id
        AND b.end_no >= NEW.from_no AND b.start_no <= NEW.to_no) <> NEW.to_no - NEW.from_no + 1
     OR EXISTS (SELECT 1 FROM sales s WHERE s.terminal_id = NEW.terminal_id
                AND s.invoice_no BETWEEN NEW.from_no AND NEW.to_no)
     OR EXISTS (SELECT 1 FROM pos_number_cancellations c WHERE c.terminal_id = NEW.terminal_id
                AND c.from_no <= NEW.to_no AND c.to_no >= NEW.from_no) THEN
    RAISE EXCEPTION 'number_unavailable' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER pos_number_cancellations_insert_guard BEFORE INSERT ON pos_number_cancellations
  FOR EACH ROW EXECUTE FUNCTION app_guard_number_cancellation()
--> statement-breakpoint
-- An exception is resolved once; nothing else on it changes.
CREATE FUNCTION app_guard_pos_exception() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_resolve text[] := ARRAY['status', 'resolution', 'note', 'resolved_by', 'resolved_at'];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'exceptions are never deleted' USING ERRCODE = 'AB000'; END IF;
  IF OLD.status <> 'open' OR NEW.status <> 'resolved' OR (to_jsonb(NEW) - v_resolve) <> (to_jsonb(OLD) - v_resolve) THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'exception already resolved';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER pos_exceptions_guard BEFORE UPDATE OR DELETE ON pos_exceptions
  FOR EACH ROW EXECUTE FUNCTION app_guard_pos_exception()
--> statement-breakpoint
CREATE TRIGGER pos_invoice_blocks_append_only BEFORE UPDATE OR DELETE ON pos_invoice_blocks FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER pos_number_cancellations_append_only BEFORE UPDATE OR DELETE ON pos_number_cancellations FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER e_journal_files_append_only BEFORE UPDATE OR DELETE ON e_journal_files FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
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
  -- A shortfall from an offline sale is taken from stock later by whoever reconciles it.
  IF NOT (app_has_permission(v_perm)
          OR (p_source_type = 'sale' AND p_type = 'sale' AND app_has_permission('pos.reconcile'))) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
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
GRANT EXECUTE ON FUNCTION app_pos_allocate_block(uuid, integer) TO abos_app
--> statement-breakpoint
GRANT SELECT ON pos_invoice_blocks, pos_number_cancellations, pos_exceptions, e_journal_files TO abos_app
--> statement-breakpoint
GRANT INSERT ON pos_number_cancellations, pos_exceptions, e_journal_files TO abos_app
--> statement-breakpoint
GRANT UPDATE (status, resolution, note, resolved_by, resolved_at) ON pos_exceptions TO abos_app
--> statement-breakpoint
ALTER TABLE pos_invoice_blocks ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY pos_invoice_blocks_select ON pos_invoice_blocks FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
ALTER TABLE pos_number_cancellations ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY pos_number_cancellations_select ON pos_number_cancellations FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY pos_number_cancellations_insert ON pos_number_cancellations FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('pos.manage') AND app_has_feature('pos'))
--> statement-breakpoint
ALTER TABLE pos_exceptions ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY pos_exceptions_select ON pos_exceptions FOR SELECT USING (tenant_id = app_tenant_id() AND app_pos_visible(branch_id))
--> statement-breakpoint
CREATE POLICY pos_exceptions_insert ON pos_exceptions FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('pos.sell') AND app_has_feature('pos') AND app_branch_visible(branch_id))
--> statement-breakpoint
CREATE POLICY pos_exceptions_update ON pos_exceptions FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('pos.reconcile') AND app_has_feature('pos') AND app_branch_visible(branch_id)) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('pos.reconcile') AND app_has_feature('pos') AND app_branch_visible(branch_id))
--> statement-breakpoint
ALTER TABLE e_journal_files ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY e_journal_files_select ON e_journal_files FOR SELECT USING (tenant_id = app_tenant_id() AND app_pos_visible(branch_id))
--> statement-breakpoint
CREATE POLICY e_journal_files_insert ON e_journal_files FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND (app_has_permission('pos.read') OR app_has_permission('pos.z_reading')) AND app_has_feature('pos')
    AND app_branch_visible(branch_id))
