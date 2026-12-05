-- Milestone 3: inventory and procurement security (ADR-003, ADR-004, ADR-021). The stock ledger
-- (inventory_movements) and its balances are written only by app_post_movement(), which checks the
-- tenant, membership, permission and plan itself (it is SECURITY DEFINER and so bypasses RLS).
-- Document tables use RLS like every tenant table: members read, the permission and plan feature write.

CREATE FUNCTION app_can(p_permission text, p_feature text) RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT app_has_permission(p_permission) AND app_has_feature(p_feature) $$
--> statement-breakpoint
-- Document numbers: PREFIX-000001, one sequence per tenant and kind, gap-free within a committed run.
CREATE FUNCTION app_next_number(p_kind text, p_prefix text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := app_tenant_id();
  v_next bigint;
BEGIN
  IF v_tenant IS NULL OR app_membership_id() IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  IF p_kind !~ '^[a-z_]{1,40}$' OR p_prefix !~ '^[A-Z]{2,5}$' THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000';
  END IF;
  INSERT INTO document_sequences (tenant_id, kind, last_value) VALUES (v_tenant, p_kind, 1)
  ON CONFLICT (tenant_id, kind) DO UPDATE SET last_value = document_sequences.last_value + 1
  RETURNING last_value INTO v_next;
  RETURN p_prefix || '-' || lpad(v_next::text, 6, '0');
END $$
--> statement-breakpoint
-- The single writer of the product stock ledger (ADR-004, ADR-021). Posts one movement and keeps
-- the balance and lot balance in step, in the caller's transaction:
--   * stock added (quantity > 0) is valued at p_in_value, else quantity x p_unit_cost, else
--     quantity x the current average cost, else the last cost, else zero;
--   * stock removed is valued at the weighted average cost; removing all of it removes all its value;
--   * stock never goes below zero, per variant and warehouse and per lot (insufficient_stock);
--   * a lot is required exactly when the product tracks expiry; services hold no stock.
-- The balance row is locked FOR UPDATE, so concurrent postings for one variant and warehouse queue.
CREATE FUNCTION app_post_movement(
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
    ELSE RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'unknown source type';
  END CASE;
  IF NOT app_has_permission(v_perm) THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000'; END IF;
  IF NOT app_feature_enabled(v_tenant, 'inventory')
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
GRANT EXECUTE ON FUNCTION app_can(text, text), app_next_number(text, text),
  app_post_movement(uuid, uuid, uuid, text, numeric, bigint, bigint, text, uuid, uuid) TO abos_app
--> statement-breakpoint
-- Insert-only records: the ledger, posted adjustments and purchase returns.
CREATE TRIGGER inventory_movements_append_only BEFORE UPDATE OR DELETE ON inventory_movements
  FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER stock_adjustments_append_only BEFORE UPDATE OR DELETE ON stock_adjustments
  FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER purchase_returns_append_only BEFORE UPDATE OR DELETE ON purchase_returns
  FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER purchase_return_lines_append_only BEFORE UPDATE OR DELETE ON purchase_return_lines
  FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
-- A lot's variant, code and expiry never change once stock refers to it.
CREATE FUNCTION app_guard_lot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'stock_lots is append-only' USING ERRCODE = 'AB000'; END $$
--> statement-breakpoint
CREATE TRIGGER stock_lots_append_only BEFORE UPDATE OR DELETE ON stock_lots
  FOR EACH ROW EXECUTE FUNCTION app_guard_lot()
--> statement-breakpoint
-- Grants. No direct writes to movements, balances (beyond reorder settings), lot balances or sequences.
GRANT SELECT ON stock_lots, inventory_balances, inventory_lot_balances, inventory_movements, stock_adjustments,
  stock_transfers, stock_transfer_lines, stock_counts, stock_count_lines, suppliers, supplier_products,
  purchase_orders, purchase_order_lines, shipments, shipment_documents, supplier_invoices, goods_receipts,
  goods_receipt_lines, goods_receipt_charges, purchase_returns, purchase_return_lines TO abos_app
--> statement-breakpoint
GRANT INSERT ON stock_lots, stock_adjustments, purchase_returns, purchase_return_lines TO abos_app
--> statement-breakpoint
GRANT INSERT (tenant_id, variant_id, warehouse_id, reorder_level, reorder_quantity),
  UPDATE (reorder_level, reorder_quantity) ON inventory_balances TO abos_app
--> statement-breakpoint
GRANT INSERT, UPDATE ON stock_transfers, stock_counts, suppliers, purchase_orders, shipments, supplier_invoices,
  goods_receipts TO abos_app
--> statement-breakpoint
GRANT INSERT, UPDATE, DELETE ON stock_transfer_lines, stock_count_lines, supplier_products, purchase_order_lines,
  goods_receipt_lines, goods_receipt_charges TO abos_app
--> statement-breakpoint
GRANT INSERT, DELETE ON shipment_documents TO abos_app
--> statement-breakpoint
-- Stock: members read (the API asks for inventory.read); writes go through app_post_movement.
--> statement-breakpoint
ALTER TABLE stock_lots ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY stock_lots_select ON stock_lots FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY stock_lots_insert ON stock_lots FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND (app_has_permission('inventory.adjust') OR app_has_permission('inventory.transfer') OR app_has_permission('procurement.receive')) AND app_has_feature('inventory'))
--> statement-breakpoint
ALTER TABLE inventory_balances ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY inventory_balances_select ON inventory_balances FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY inventory_balances_insert ON inventory_balances FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('inventory.adjust') AND app_has_feature('inventory'))
--> statement-breakpoint
CREATE POLICY inventory_balances_update ON inventory_balances FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('inventory.adjust') AND app_has_feature('inventory')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('inventory.adjust') AND app_has_feature('inventory'))
--> statement-breakpoint
ALTER TABLE inventory_lot_balances ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY inventory_lot_balances_select ON inventory_lot_balances FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
ALTER TABLE inventory_movements ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY inventory_movements_select ON inventory_movements FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
ALTER TABLE document_sequences ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY document_sequences_select ON document_sequences FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
ALTER TABLE stock_adjustments ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY stock_adjustments_select ON stock_adjustments FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY stock_adjustments_insert ON stock_adjustments FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('inventory.adjust') AND app_has_feature('inventory'))
--> statement-breakpoint
ALTER TABLE stock_transfers ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY stock_transfers_select ON stock_transfers FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY stock_transfers_insert ON stock_transfers FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('inventory.transfer') AND app_has_feature('inventory'))
--> statement-breakpoint
CREATE POLICY stock_transfers_update ON stock_transfers FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('inventory.transfer') AND app_has_feature('inventory')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('inventory.transfer') AND app_has_feature('inventory'))
--> statement-breakpoint
ALTER TABLE stock_transfer_lines ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY stock_transfer_lines_select ON stock_transfer_lines FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY stock_transfer_lines_insert ON stock_transfer_lines FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('inventory.transfer') AND app_has_feature('inventory'))
--> statement-breakpoint
CREATE POLICY stock_transfer_lines_update ON stock_transfer_lines FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('inventory.transfer') AND app_has_feature('inventory')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('inventory.transfer') AND app_has_feature('inventory'))
--> statement-breakpoint
CREATE POLICY stock_transfer_lines_delete ON stock_transfer_lines FOR DELETE USING (tenant_id = app_tenant_id() AND app_has_permission('inventory.transfer') AND app_has_feature('inventory'))
--> statement-breakpoint
ALTER TABLE stock_counts ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY stock_counts_select ON stock_counts FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY stock_counts_insert ON stock_counts FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('inventory.adjust') AND app_has_feature('inventory'))
--> statement-breakpoint
CREATE POLICY stock_counts_update ON stock_counts FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('inventory.adjust') AND app_has_feature('inventory')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('inventory.adjust') AND app_has_feature('inventory'))
--> statement-breakpoint
ALTER TABLE stock_count_lines ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY stock_count_lines_select ON stock_count_lines FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY stock_count_lines_insert ON stock_count_lines FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('inventory.adjust') AND app_has_feature('inventory'))
--> statement-breakpoint
CREATE POLICY stock_count_lines_update ON stock_count_lines FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('inventory.adjust') AND app_has_feature('inventory')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('inventory.adjust') AND app_has_feature('inventory'))
--> statement-breakpoint
CREATE POLICY stock_count_lines_delete ON stock_count_lines FOR DELETE USING (tenant_id = app_tenant_id() AND app_has_permission('inventory.adjust') AND app_has_feature('inventory'))
--> statement-breakpoint
-- Procurement: members read (the API asks for procurement.read).
--> statement-breakpoint
ALTER TABLE suppliers ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY suppliers_select ON suppliers FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY suppliers_insert ON suppliers FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('suppliers.manage') AND app_has_feature('procurement'))
--> statement-breakpoint
CREATE POLICY suppliers_update ON suppliers FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('suppliers.manage') AND app_has_feature('procurement')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('suppliers.manage') AND app_has_feature('procurement'))
--> statement-breakpoint
ALTER TABLE supplier_products ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY supplier_products_select ON supplier_products FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY supplier_products_insert ON supplier_products FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('suppliers.manage') AND app_has_feature('procurement'))
--> statement-breakpoint
CREATE POLICY supplier_products_update ON supplier_products FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('suppliers.manage') AND app_has_feature('procurement')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('suppliers.manage') AND app_has_feature('procurement'))
--> statement-breakpoint
CREATE POLICY supplier_products_delete ON supplier_products FOR DELETE USING (tenant_id = app_tenant_id() AND app_has_permission('suppliers.manage') AND app_has_feature('procurement'))
--> statement-breakpoint
ALTER TABLE purchase_orders ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY purchase_orders_select ON purchase_orders FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY purchase_orders_insert ON purchase_orders FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('procurement.manage') AND app_has_feature('procurement'))
--> statement-breakpoint
CREATE POLICY purchase_orders_update ON purchase_orders FOR UPDATE USING (tenant_id = app_tenant_id() AND (app_has_permission('procurement.manage') OR app_has_permission('procurement.approve') OR app_has_permission('procurement.receive')) AND app_has_feature('procurement')) WITH CHECK (tenant_id = app_tenant_id() AND (app_has_permission('procurement.manage') OR app_has_permission('procurement.approve') OR app_has_permission('procurement.receive')) AND app_has_feature('procurement'))
--> statement-breakpoint
ALTER TABLE purchase_order_lines ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY purchase_order_lines_select ON purchase_order_lines FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY purchase_order_lines_insert ON purchase_order_lines FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('procurement.manage') AND app_has_feature('procurement'))
--> statement-breakpoint
CREATE POLICY purchase_order_lines_update ON purchase_order_lines FOR UPDATE USING (tenant_id = app_tenant_id() AND (app_has_permission('procurement.manage') OR app_has_permission('procurement.receive')) AND app_has_feature('procurement')) WITH CHECK (tenant_id = app_tenant_id() AND (app_has_permission('procurement.manage') OR app_has_permission('procurement.receive')) AND app_has_feature('procurement'))
--> statement-breakpoint
CREATE POLICY purchase_order_lines_delete ON purchase_order_lines FOR DELETE USING (tenant_id = app_tenant_id() AND app_has_permission('procurement.manage') AND app_has_feature('procurement'))
--> statement-breakpoint
ALTER TABLE shipments ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY shipments_select ON shipments FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY shipments_insert ON shipments FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND (app_has_permission('procurement.manage') OR app_has_permission('procurement.receive')) AND app_has_feature('procurement'))
--> statement-breakpoint
CREATE POLICY shipments_update ON shipments FOR UPDATE USING (tenant_id = app_tenant_id() AND (app_has_permission('procurement.manage') OR app_has_permission('procurement.receive')) AND app_has_feature('procurement')) WITH CHECK (tenant_id = app_tenant_id() AND (app_has_permission('procurement.manage') OR app_has_permission('procurement.receive')) AND app_has_feature('procurement'))
--> statement-breakpoint
ALTER TABLE shipment_documents ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY shipment_documents_select ON shipment_documents FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY shipment_documents_insert ON shipment_documents FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND (app_has_permission('procurement.manage') OR app_has_permission('procurement.receive')) AND app_has_feature('procurement'))
--> statement-breakpoint
CREATE POLICY shipment_documents_delete ON shipment_documents FOR DELETE USING (tenant_id = app_tenant_id() AND (app_has_permission('procurement.manage') OR app_has_permission('procurement.receive')) AND app_has_feature('procurement'))
--> statement-breakpoint
ALTER TABLE supplier_invoices ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY supplier_invoices_select ON supplier_invoices FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY supplier_invoices_insert ON supplier_invoices FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('procurement.manage') AND app_has_feature('procurement'))
--> statement-breakpoint
CREATE POLICY supplier_invoices_update ON supplier_invoices FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('procurement.manage') AND app_has_feature('procurement')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('procurement.manage') AND app_has_feature('procurement'))
--> statement-breakpoint
ALTER TABLE goods_receipts ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY goods_receipts_select ON goods_receipts FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY goods_receipts_insert ON goods_receipts FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('procurement.receive') AND app_has_feature('procurement'))
--> statement-breakpoint
CREATE POLICY goods_receipts_update ON goods_receipts FOR UPDATE USING (tenant_id = app_tenant_id() AND (app_has_permission('procurement.manage') OR app_has_permission('procurement.receive')) AND app_has_feature('procurement')) WITH CHECK (tenant_id = app_tenant_id() AND (app_has_permission('procurement.manage') OR app_has_permission('procurement.receive')) AND app_has_feature('procurement'))
--> statement-breakpoint
ALTER TABLE goods_receipt_lines ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY goods_receipt_lines_select ON goods_receipt_lines FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY goods_receipt_lines_insert ON goods_receipt_lines FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('procurement.receive') AND app_has_feature('procurement'))
--> statement-breakpoint
CREATE POLICY goods_receipt_lines_update ON goods_receipt_lines FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('procurement.receive') AND app_has_feature('procurement')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('procurement.receive') AND app_has_feature('procurement'))
--> statement-breakpoint
CREATE POLICY goods_receipt_lines_delete ON goods_receipt_lines FOR DELETE USING (tenant_id = app_tenant_id() AND app_has_permission('procurement.receive') AND app_has_feature('procurement'))
--> statement-breakpoint
ALTER TABLE goods_receipt_charges ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY goods_receipt_charges_select ON goods_receipt_charges FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY goods_receipt_charges_insert ON goods_receipt_charges FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('procurement.receive') AND app_has_feature('procurement'))
--> statement-breakpoint
CREATE POLICY goods_receipt_charges_update ON goods_receipt_charges FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('procurement.receive') AND app_has_feature('procurement')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('procurement.receive') AND app_has_feature('procurement'))
--> statement-breakpoint
CREATE POLICY goods_receipt_charges_delete ON goods_receipt_charges FOR DELETE USING (tenant_id = app_tenant_id() AND app_has_permission('procurement.receive') AND app_has_feature('procurement'))
--> statement-breakpoint
ALTER TABLE purchase_returns ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY purchase_returns_select ON purchase_returns FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY purchase_returns_insert ON purchase_returns FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('procurement.receive') AND app_has_feature('procurement'))
--> statement-breakpoint
ALTER TABLE purchase_return_lines ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY purchase_return_lines_select ON purchase_return_lines FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY purchase_return_lines_insert ON purchase_return_lines FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('procurement.receive') AND app_has_feature('procurement'))
--> statement-breakpoint
-- document_sequences is written only by app_next_number; balances by app_post_movement.
--> statement-breakpoint
CREATE TRIGGER inventory_balances_touch BEFORE UPDATE ON inventory_balances FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER inventory_lot_balances_touch BEFORE UPDATE ON inventory_lot_balances FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER stock_transfers_touch BEFORE UPDATE ON stock_transfers FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER stock_counts_touch BEFORE UPDATE ON stock_counts FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER suppliers_touch BEFORE UPDATE ON suppliers FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER supplier_products_touch BEFORE UPDATE ON supplier_products FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER purchase_orders_touch BEFORE UPDATE ON purchase_orders FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER shipments_touch BEFORE UPDATE ON shipments FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER supplier_invoices_touch BEFORE UPDATE ON supplier_invoices FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER goods_receipts_touch BEFORE UPDATE ON goods_receipts FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
