-- Milestone 6b (ADR-029): livestock trade. Receipts, POS sales, voids, returns into quarantine,
-- offline reconciliation, tank transfers and write-downs all post through app_post_livestock(),
-- which now takes the source line and, for transfers, the destination tank. Selling ('sale' from
-- a sale) requires a saleable batch in the database itself: quarantined, on-hold and sick
-- livestock is never sold.
--> statement-breakpoint
-- Finance: livestock write-downs get their own account (5040), seeded like 1220 and 5030.
CREATE OR REPLACE FUNCTION app_seed_livestock_accounts(p_tenant uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('1220', 'Livestock inventory', 'inventory', 'livestock_inventory'),
      ('5030', 'Livestock mortality losses', 'cogs', 'livestock_mortality_loss'),
      ('5040', 'Livestock write-downs', 'cogs', 'livestock_write_down')
    ) AS a(code, name, subtype, system_key)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM gl_accounts g WHERE g.tenant_id = p_tenant AND g.system_key = r.system_key) THEN
      INSERT INTO gl_accounts (tenant_id, code, name, type, subtype, system_key)
      VALUES (p_tenant,
              CASE WHEN EXISTS (SELECT 1 FROM gl_accounts g WHERE g.tenant_id = p_tenant AND g.code = r.code)
                   THEN r.code || '-LS' ELSE r.code END,
              r.name, app_account_type(r.subtype), r.subtype, r.system_key);
    END IF;
  END LOOP;
END $$
--> statement-breakpoint
SELECT app_seed_livestock_accounts(id) FROM tenants
--> statement-breakpoint
-- The journal writer accepts livestock write-downs (otherwise unchanged from 0019).
CREATE OR REPLACE FUNCTION app_post_journal(p jsonb) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := app_tenant_id();
  v_type text := p->>'sourceType';
  v_source uuid := nullif(p->>'sourceId', '')::uuid;
  v_event text := coalesce(nullif(p->>'event', ''), 'post');
  v_date date := (p->>'date')::date;
  v_strict boolean := coalesce((p->>'strict')::boolean, false);
  v_reverses uuid := nullif(p->>'reverses', '')::uuid;
  v_lock date;
  v_orig date;
  v_id uuid;
  v_line jsonb;
  v_n int := 0;
  v_debit bigint := 0;
  v_credit bigint := 0;
  v_d bigint;
  v_c bigint;
  v_acc uuid;
BEGIN
  IF v_tenant IS NULL OR app_membership_id() IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  IF v_type = 'manual' THEN
    IF NOT app_can('journals.post', 'finance') THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000'; END IF;
    v_strict := true;
    v_source := NULL;
  ELSIF v_type IS NULL OR v_source IS NULL OR v_type NOT IN ('sale', 'sale_return', 'cash_session', 'pos_exception',
      'customer_payment', 'customer_account_entry', 'loyalty_transaction', 'stock_adjustment', 'stock_count',
      'stock_transfer', 'goods_receipt', 'purchase_return', 'supplier_invoice', 'supplier_payment', 'expense',
      'livestock_batch', 'livestock_mortality', 'livestock_write_down') THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'journal source';
  ELSIF v_type = 'expense' AND NOT app_has_permission('expenses.manage') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  ELSIF v_type = 'supplier_payment' AND NOT app_has_permission('payables.pay') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  IF v_date IS NULL OR v_event !~ '^[a-z_]{1,20}$' THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'journal date or event';
  END IF;
  v_lock := app_finance_lock();
  IF v_lock IS NOT NULL AND v_date <= v_lock THEN
    IF v_strict THEN RAISE EXCEPTION 'period_locked' USING ERRCODE = 'AB000'; END IF;
    v_orig := v_date;
    v_date := v_lock + 1;
  END IF;
  FOR v_line IN SELECT * FROM jsonb_array_elements(coalesce(p->'lines', '[]'::jsonb)) LOOP
    v_d := coalesce((v_line->>'debit')::bigint, 0);
    v_c := coalesce((v_line->>'credit')::bigint, 0);
    IF v_d < 0 OR v_c < 0 OR (v_d > 0 AND v_c > 0) THEN
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'journal line amounts';
    END IF;
    IF v_d = 0 AND v_c = 0 THEN CONTINUE; END IF;
    v_n := v_n + 1;
    v_debit := v_debit + v_d;
    v_credit := v_credit + v_c;
  END LOOP;
  IF v_n = 0 THEN RETURN NULL; END IF;
  IF v_n < 2 OR v_debit <> v_credit THEN
    RAISE EXCEPTION 'journal_unbalanced' USING ERRCODE = 'AB000',
      DETAIL = format('%s %s debits %s credits %s', v_type, v_event, v_debit, v_credit);
  END IF;
  INSERT INTO journal_entries (tenant_id, number, entry_date, original_date, source_type, source_id, source_event,
                               memo, reverses_entry_id, created_by)
  VALUES (v_tenant, app_next_number('journal', 'JE'), v_date, v_orig, v_type, v_source, v_event,
          left(p->>'memo', 300), v_reverses, app_user_id())
  RETURNING id INTO v_id;
  v_n := 0;
  FOR v_line IN SELECT * FROM jsonb_array_elements(p->'lines') LOOP
    v_d := coalesce((v_line->>'debit')::bigint, 0);
    v_c := coalesce((v_line->>'credit')::bigint, 0);
    IF v_d = 0 AND v_c = 0 THEN CONTINUE; END IF;
    v_acc := NULL;
    IF v_line ? 'key' THEN
      SELECT g.id INTO v_acc FROM gl_accounts g WHERE g.tenant_id = v_tenant AND g.system_key = v_line->>'key';
    ELSE
      SELECT g.id INTO v_acc FROM gl_accounts g
      WHERE g.tenant_id = v_tenant AND g.id = (v_line->>'accountId')::uuid
        AND (g.status = 'active' OR v_reverses IS NOT NULL OR v_type <> 'manual');
    END IF;
    IF v_acc IS NULL THEN
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'journal account';
    END IF;
    v_n := v_n + 1;
    INSERT INTO journal_entry_lines (tenant_id, entry_id, line_no, entry_date, account_id, branch_id, debit, credit,
                                     memo, customer_id, supplier_id)
    VALUES (v_tenant, v_id, v_n, v_date, v_acc, nullif(v_line->>'branchId', '')::uuid, v_d, v_c,
            left(v_line->>'memo', 200), nullif(v_line->>'customerId', '')::uuid,
            nullif(v_line->>'supplierId', '')::uuid);
  END LOOP;
  RETURN v_id;
END $$
--> statement-breakpoint
DROP FUNCTION app_post_livestock(uuid, uuid, uuid, text, integer, bigint, text, uuid)
--> statement-breakpoint
-- The single writer of the livestock ledger (ADR-004, ADR-027, ADR-029). Posts one movement (two
-- for a transfer) and keeps the batch (head count, cost pool, status), its positions and its
-- tracked animals in step, in the caller's transaction:
--   * animals added (opening, receipt, a voided mortality or sale, a return into quarantine)
--     bring p_in_value;
--   * a mortality takes value by the policy stored on the mortality record (D-5);
--   * a sale takes the sold animals' share of the pool (weighted average), all of it with the last
--     animal; a sale from a sale needs a saleable batch, a sale settling an offline shortfall
--     (source pos_exception) does not, because the animals already left;
--   * a transfer moves heads and their share of value between two positions of the batch;
--   * a write-down lowers the value by p_in_value without moving animals;
--   * heads never go below zero per batch and per position (insufficient_stock);
--   * an individually tracked batch moves one named animal at a time (dead when it dies, sold when
--     sold, alive again when voided or returned), and its live animals always match its head count;
--   * the batch becomes `depleted` at zero and returns to its earlier status if animals come back.
CREATE FUNCTION app_post_livestock(
  p_batch uuid, p_tank uuid, p_item uuid, p_type text, p_quantity integer, p_in_value bigint,
  p_source_type text, p_source_id uuid, p_source_line uuid, p_to_tank uuid
) RETURNS TABLE (m_id uuid, m_value bigint, m_unit_cost bigint, m_on_hand_after integer, m_value_after bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := app_tenant_id();
  v_perm text;
  v_types text[];
  v_source_ok boolean := false;
  v_policy text;
  v_b livestock_batches%ROWTYPE;
  v_tracked boolean;
  v_pos_on_hand integer;
  v_to_on_hand integer;
  v_item record;
  v_value bigint;
  v_unit bigint;
  v_on_hand integer;
  v_new_value bigint;
  v_status text;
  v_prev text;
  v_alive integer;
  v_id uuid;
BEGIN
  IF v_tenant IS NULL OR app_membership_id() IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  CASE p_source_type
    WHEN 'livestock_batch' THEN
      v_types := ARRAY['opening']; v_perm := 'livestock.adjust';
      v_source_ok := p_source_id = p_batch;
    WHEN 'livestock_mortality' THEN
      v_types := ARRAY['mortality', 'mortality_void'];
      v_perm := CASE WHEN p_type = 'mortality_void' THEN 'livestock.adjust' ELSE 'livestock.mortality.record' END;
      SELECT m.policy INTO v_policy FROM livestock_mortalities m
      WHERE m.id = p_source_id AND m.tenant_id = v_tenant AND m.batch_id = p_batch
        AND m.tank_id IS NOT DISTINCT FROM p_tank AND m.item_id IS NOT DISTINCT FROM p_item
        AND m.quantity = abs(p_quantity)
        AND (m.voided_at IS NULL) = (p_type = 'mortality');
      v_source_ok := FOUND;
    WHEN 'goods_receipt' THEN
      v_types := ARRAY['receipt']; v_perm := 'procurement.receive';
      PERFORM 1 FROM goods_receipt_lines rl JOIN goods_receipts gr ON gr.id = rl.receipt_id
      WHERE rl.id = p_source_line AND rl.receipt_id = p_source_id AND rl.tenant_id = v_tenant
        AND rl.batch_id = p_batch AND rl.received_quantity = p_quantity AND gr.status = 'draft';
      v_source_ok := FOUND;
    WHEN 'sale' THEN
      v_types := ARRAY['sale', 'sale_void'];
      v_perm := CASE WHEN p_type = 'sale_void' THEN 'pos.void' ELSE 'pos.sell' END;
      -- A sale takes from the line's batch; a void puts back what a sale movement of the line took
      -- (from the line's batch, or from the batch that settled an offline shortfall).
      PERFORM 1 FROM sale_lines l
      WHERE l.id = p_source_line AND l.sale_id = p_source_id AND l.tenant_id = v_tenant
        AND l.item_id IS NOT DISTINCT FROM p_item
        AND ((p_type = 'sale' AND l.batch_id = p_batch)
          OR (p_type = 'sale_void' AND EXISTS (
                SELECT 1 FROM livestock_movements m
                WHERE m.source_line_id = l.id AND m.batch_id = p_batch AND m.type = 'sale')));
      v_source_ok := FOUND;
    WHEN 'pos_exception' THEN
      v_types := ARRAY['sale']; v_perm := 'pos.reconcile';
      PERFORM 1 FROM pos_exceptions e JOIN livestock_batches b ON b.id = p_batch
      WHERE e.id = p_source_id AND e.tenant_id = v_tenant AND e.kind = 'stock_shortfall' AND e.status = 'open'
        AND e.sale_line_id = p_source_line AND e.listing_id = b.listing_id AND e.warehouse_id = b.warehouse_id
        AND e.quantity = -p_quantity;
      v_source_ok := FOUND;
    WHEN 'sale_return' THEN
      v_types := ARRAY['return_in']; v_perm := 'pos.refund';
      PERFORM 1 FROM sale_return_lines rl
      WHERE rl.id = p_source_line AND rl.return_id = p_source_id AND rl.tenant_id = v_tenant
        AND rl.requarantine_batch_id = p_batch AND rl.quantity = p_quantity;
      v_source_ok := FOUND;
    WHEN 'livestock_transfer' THEN
      v_types := ARRAY['transfer']; v_perm := 'livestock.transfer';
      PERFORM 1 FROM livestock_transfers t
      WHERE t.id = p_source_id AND t.tenant_id = v_tenant AND t.batch_id = p_batch
        AND t.from_tank_id IS NOT DISTINCT FROM p_tank AND t.to_tank_id IS NOT DISTINCT FROM p_to_tank
        AND t.item_id IS NOT DISTINCT FROM p_item AND t.quantity = p_quantity;
      v_source_ok := FOUND;
    WHEN 'livestock_write_down' THEN
      v_types := ARRAY['write_down']; v_perm := 'livestock.adjust';
      PERFORM 1 FROM livestock_write_downs w
      WHERE w.id = p_source_id AND w.tenant_id = v_tenant AND w.batch_id = p_batch AND w.amount = p_in_value;
      v_source_ok := FOUND;
    ELSE RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'unknown source type';
  END CASE;
  IF NOT app_has_permission(v_perm) THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000'; END IF;
  IF NOT app_feature_enabled(v_tenant, 'livestock.basic') THEN
    RAISE EXCEPTION 'feature_not_in_plan' USING ERRCODE = 'AB000';
  END IF;
  IF NOT (p_type = ANY (v_types)) OR NOT v_source_ok THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'movement does not match its source';
  END IF;
  IF p_quantity IS NULL
     OR (p_type = 'write_down' AND p_quantity <> 0)
     OR (p_type <> 'write_down' AND p_quantity = 0)
     OR (p_type IN ('opening', 'mortality_void', 'receipt', 'sale_void', 'return_in', 'transfer') AND p_quantity < 0)
     OR (p_type IN ('mortality', 'sale') AND p_quantity > 0) THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'quantity';
  END IF;
  IF p_to_tank IS NOT NULL AND p_type <> 'transfer' THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'destination tank';
  END IF;

  SELECT * INTO v_b FROM livestock_batches b WHERE b.id = p_batch AND b.tenant_id = v_tenant FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'batch'; END IF;
  SELECT l.individual_tracking INTO v_tracked FROM species_listings l WHERE l.id = v_b.listing_id;
  IF p_type = 'sale' AND p_source_type = 'sale' AND v_b.status <> 'saleable' THEN
    RAISE EXCEPTION 'batch_not_saleable' USING ERRCODE = 'AB000', DETAIL = v_b.number;
  END IF;

  IF p_tank IS NOT NULL THEN
    PERFORM 1 FROM tanks t WHERE t.id = p_tank AND t.tenant_id = v_tenant AND t.warehouse_id = v_b.warehouse_id
      AND (p_quantity <= 0 OR p_type = 'transfer' OR t.status = 'active');
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'tank'; END IF;
  END IF;
  IF p_type = 'transfer' THEN
    IF p_tank IS NOT DISTINCT FROM p_to_tank THEN
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'same tank';
    END IF;
    IF p_to_tank IS NOT NULL THEN
      PERFORM 1 FROM tanks t WHERE t.id = p_to_tank AND t.tenant_id = v_tenant
        AND t.warehouse_id = v_b.warehouse_id AND t.status = 'active';
      IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'tank'; END IF;
    END IF;
  END IF;

  -- Tracked animals: one named animal per movement (opening and receipt create theirs first).
  IF v_tracked AND p_type NOT IN ('opening', 'receipt', 'write_down') THEN
    IF p_item IS NULL OR abs(p_quantity) <> 1 THEN
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'name the animal';
    END IF;
    SELECT i.status, i.batch_id, i.tank_id, ib.listing_id INTO v_item
    FROM livestock_items i JOIN livestock_batches ib ON ib.id = i.batch_id
    WHERE i.id = p_item AND i.tenant_id = v_tenant FOR UPDATE OF i;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'animal'; END IF;
    IF p_type = 'return_in' THEN
      -- A sold animal comes back into a new quarantine batch of the same listing.
      IF v_item.listing_id <> v_b.listing_id THEN
        RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'animal';
      END IF;
      IF v_item.status <> 'sold' THEN RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'animal'; END IF;
      UPDATE livestock_items i SET status = 'alive', batch_id = p_batch, tank_id = p_tank WHERE i.id = p_item;
    ELSE
      IF v_item.batch_id <> p_batch OR v_item.tank_id IS DISTINCT FROM p_tank THEN
        RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'animal';
      END IF;
      IF (p_type IN ('mortality', 'sale', 'transfer') AND v_item.status <> 'alive')
         OR (p_type = 'mortality_void' AND v_item.status <> 'dead')
         OR (p_type = 'sale_void' AND v_item.status <> 'sold') THEN
        RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'animal';
      END IF;
      UPDATE livestock_items i SET
        status = CASE p_type WHEN 'mortality' THEN 'dead' WHEN 'sale' THEN 'sold' WHEN 'transfer' THEN 'alive'
                             ELSE 'alive' END,
        tank_id = CASE WHEN p_type = 'transfer' THEN p_to_tank ELSE i.tank_id END
      WHERE i.id = p_item;
    END IF;
  ELSIF p_item IS NOT NULL THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'this batch does not track animals';
  END IF;

  INSERT INTO livestock_positions (tenant_id, batch_id, tank_id) VALUES (v_tenant, p_batch, p_tank)
  ON CONFLICT ON CONSTRAINT livestock_positions_key DO NOTHING;
  SELECT ps.on_hand INTO v_pos_on_hand FROM livestock_positions ps
  WHERE ps.batch_id = p_batch AND ps.tank_id IS NOT DISTINCT FROM p_tank FOR UPDATE;

  -- Transfers: heads and their share of value move between two positions; the batch is unchanged.
  IF p_type = 'transfer' THEN
    IF v_pos_on_hand < p_quantity THEN
      RAISE EXCEPTION 'insufficient_stock' USING ERRCODE = 'AB000', DETAIL = v_b.number;
    END IF;
    v_unit := round(v_b.value::numeric / v_b.on_hand);
    v_value := CASE WHEN p_quantity = v_b.on_hand THEN v_b.value
                    ELSE round(v_b.value::numeric * p_quantity / v_b.on_hand)::bigint END;
    INSERT INTO livestock_positions (tenant_id, batch_id, tank_id) VALUES (v_tenant, p_batch, p_to_tank)
    ON CONFLICT ON CONSTRAINT livestock_positions_key DO NOTHING;
    UPDATE livestock_positions ps SET on_hand = on_hand - p_quantity
    WHERE ps.batch_id = p_batch AND ps.tank_id IS NOT DISTINCT FROM p_tank;
    UPDATE livestock_positions ps SET on_hand = on_hand + p_quantity
    WHERE ps.batch_id = p_batch AND ps.tank_id IS NOT DISTINCT FROM p_to_tank;
    INSERT INTO livestock_movements (tenant_id, batch_id, tank_id, item_id, type, quantity, value, unit_cost,
      on_hand_after, value_after, source_type, source_id, source_line_id, actor_user_id)
    VALUES (v_tenant, p_batch, p_tank, p_item, 'transfer_out', -p_quantity, -v_value, v_unit, v_b.on_hand - p_quantity,
      v_b.value - v_value, p_source_type, p_source_id, p_source_line, app_user_id())
    RETURNING id INTO v_id;
    INSERT INTO livestock_movements (tenant_id, batch_id, tank_id, item_id, type, quantity, value, unit_cost,
      on_hand_after, value_after, source_type, source_id, source_line_id, actor_user_id)
    VALUES (v_tenant, p_batch, p_to_tank, p_item, 'transfer_in', p_quantity, v_value, v_unit, v_b.on_hand,
      v_b.value, p_source_type, p_source_id, p_source_line, app_user_id());
    RETURN QUERY SELECT v_id, v_value, v_unit, v_b.on_hand, v_b.value;
    RETURN;
  END IF;

  IF v_pos_on_hand + p_quantity < 0 OR v_b.on_hand + p_quantity < 0 THEN
    RAISE EXCEPTION 'insufficient_stock' USING ERRCODE = 'AB000', DETAIL = v_b.number;
  END IF;

  IF p_type = 'write_down' THEN
    IF v_b.on_hand = 0 OR p_in_value IS NULL OR p_in_value <= 0 OR p_in_value > v_b.value THEN
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'write-down amount';
    END IF;
    v_unit := round(v_b.value::numeric / v_b.on_hand);
    v_value := -p_in_value;
  ELSIF p_quantity > 0 THEN
    IF p_in_value IS NULL OR p_in_value < 0 THEN
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'value';
    END IF;
    v_value := p_in_value;
    v_unit := round(v_value::numeric / p_quantity);
  ELSE
    v_unit := round(v_b.value::numeric / v_b.on_hand);
    v_value := CASE
      WHEN v_b.on_hand + p_quantity = 0 THEN -v_b.value
      WHEN v_policy = 'absorb' THEN 0
      ELSE -round(v_b.value::numeric * (-p_quantity) / v_b.on_hand)::bigint END;
  END IF;
  v_on_hand := v_b.on_hand + p_quantity;
  v_new_value := v_b.value + v_value;

  v_status := v_b.status;
  IF v_on_hand = 0 AND v_b.status <> 'depleted' THEN
    v_status := 'depleted';
  ELSIF v_on_hand > 0 AND v_b.status = 'depleted' THEN
    SELECT e.from_status INTO v_prev FROM livestock_status_events e
    WHERE e.batch_id = p_batch AND e.to_status = 'depleted' ORDER BY e.id DESC LIMIT 1;
    v_status := coalesce(v_prev, 'on_hold');
    IF v_status = 'quarantine' AND v_b.quarantine_until IS NULL THEN v_status := 'on_hold'; END IF;
  END IF;

  UPDATE livestock_positions ps SET on_hand = v_pos_on_hand + p_quantity
  WHERE ps.batch_id = p_batch AND ps.tank_id IS NOT DISTINCT FROM p_tank;
  UPDATE livestock_batches b SET on_hand = v_on_hand, value = v_new_value, status = v_status
  WHERE b.id = p_batch;
  IF v_status <> v_b.status THEN
    INSERT INTO livestock_status_events (tenant_id, batch_id, from_status, to_status, reason, quarantine_until,
                                         actor_user_id)
    VALUES (v_tenant, p_batch, v_b.status, v_status,
            CASE WHEN v_status = 'depleted' THEN 'No animals left' ELSE 'Animals restored by a correction' END,
            CASE WHEN v_status = 'quarantine' THEN v_b.quarantine_until END, app_user_id());
  END IF;

  IF v_tracked THEN
    SELECT count(*) INTO v_alive FROM livestock_items i WHERE i.batch_id = p_batch AND i.status = 'alive';
    IF v_alive <> v_on_hand THEN
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'animal records do not match the head count';
    END IF;
  END IF;

  INSERT INTO livestock_movements (tenant_id, batch_id, tank_id, item_id, type, quantity, value, unit_cost,
    on_hand_after, value_after, source_type, source_id, source_line_id, actor_user_id)
  VALUES (v_tenant, p_batch, p_tank, p_item, p_type, p_quantity, v_value, v_unit, v_on_hand, v_new_value,
    p_source_type, p_source_id, p_source_line, app_user_id())
  RETURNING id INTO v_id;

  RETURN QUERY SELECT v_id, v_value, v_unit, v_on_hand, v_new_value;
END $$
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_post_livestock(uuid, uuid, uuid, text, integer, bigint, text, uuid, uuid, uuid) FROM PUBLIC
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_post_livestock(uuid, uuid, uuid, text, integer, bigint, text, uuid, uuid, uuid) TO abos_app
--> statement-breakpoint
-- Transfers and write-downs are documents that never change.
CREATE TRIGGER livestock_transfers_append_only BEFORE UPDATE OR DELETE ON livestock_transfers
  FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER livestock_write_downs_append_only BEFORE UPDATE OR DELETE ON livestock_write_downs
  FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
GRANT SELECT, INSERT ON livestock_transfers, livestock_write_downs TO abos_app
--> statement-breakpoint
ALTER TABLE livestock_transfers ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY livestock_transfers_select ON livestock_transfers FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY livestock_transfers_insert ON livestock_transfers FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('livestock.transfer') AND app_has_feature('livestock.basic'))
--> statement-breakpoint
ALTER TABLE livestock_write_downs ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY livestock_write_downs_select ON livestock_write_downs FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY livestock_write_downs_insert ON livestock_write_downs FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('livestock.adjust') AND app_has_feature('livestock.basic'))
--> statement-breakpoint
-- Batches are also created by receiving (procurement.receive) and by returns into quarantine
-- (pos.refund); tracked animals are also created by receiving.
DROP POLICY livestock_batches_insert ON livestock_batches
--> statement-breakpoint
CREATE POLICY livestock_batches_insert ON livestock_batches FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND (app_has_permission('livestock.adjust') OR app_has_permission('procurement.receive') OR app_has_permission('pos.refund')) AND app_has_feature('livestock.basic'))
--> statement-breakpoint
DROP POLICY livestock_items_insert ON livestock_items
--> statement-breakpoint
CREATE POLICY livestock_items_insert ON livestock_items FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND (app_has_permission('livestock.adjust') OR app_has_permission('procurement.receive')) AND app_has_feature('livestock.basic'))
--> statement-breakpoint
DROP POLICY livestock_status_events_insert ON livestock_status_events
--> statement-breakpoint
CREATE POLICY livestock_status_events_insert ON livestock_status_events FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND (app_has_permission('livestock.status') OR app_has_permission('livestock.adjust') OR app_has_permission('procurement.receive') OR app_has_permission('pos.refund')) AND app_has_feature('livestock.basic'))
