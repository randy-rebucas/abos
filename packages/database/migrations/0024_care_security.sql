-- Milestone 7a: aquatic care. Water profiles are global knowledge curated like species (ADR-028).
-- Water tests, maintenance, health observations and treatments are tenant data under RLS. A
-- treatment dose taken from stock posts through both ledgers: app_post_movement() takes the
-- product out (source livestock_treatment, type treatment_use, health.treat) and
-- app_post_livestock() adds its cost to each treated batch (type treatment_cost, value only).
SELECT 1
--> statement-breakpoint
-- The journal writer accepts treatment doses (otherwise unchanged from 0021).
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
      'livestock_batch', 'livestock_mortality', 'livestock_write_down', 'treatment_dose') THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'journal source';
  ELSIF v_type = 'expense' AND NOT app_has_permission('expenses.manage') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  ELSIF v_type = 'supplier_payment' AND NOT app_has_permission('payables.pay') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  ELSIF v_type = 'treatment_dose' AND NOT app_has_permission('health.treat') THEN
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
-- The livestock ledger accepts treatment costs (otherwise unchanged from 0021).
CREATE OR REPLACE FUNCTION app_post_livestock(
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
    WHEN 'livestock_treatment' THEN
      -- A dose from stock adds its cost to a batch the active treatment covers.
      v_types := ARRAY['treatment_cost']; v_perm := 'health.treat';
      PERFORM 1 FROM treatment_doses d
      JOIN livestock_treatments t ON t.id = d.treatment_id
      JOIN treatment_batches tb ON tb.treatment_id = t.id AND tb.batch_id = p_batch
      WHERE d.id = p_source_line AND d.treatment_id = p_source_id AND d.tenant_id = v_tenant
        AND t.status = 'active' AND d.variant_id IS NOT NULL;
      v_source_ok := FOUND;
    ELSE RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'unknown source type';
  END CASE;
  IF NOT app_has_permission(v_perm) THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000'; END IF;
  IF NOT app_feature_enabled(v_tenant, 'livestock.basic')
     OR (p_source_type = 'livestock_treatment' AND NOT app_feature_enabled(v_tenant, 'health')) THEN
    RAISE EXCEPTION 'feature_not_in_plan' USING ERRCODE = 'AB000';
  END IF;
  IF NOT (p_type = ANY (v_types)) OR NOT v_source_ok THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'movement does not match its source';
  END IF;
  IF p_quantity IS NULL
     OR (p_type IN ('write_down', 'treatment_cost') AND p_quantity <> 0)
     OR (p_type NOT IN ('write_down', 'treatment_cost') AND p_quantity = 0)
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
  IF v_tracked AND p_type NOT IN ('opening', 'receipt', 'write_down', 'treatment_cost') THEN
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

  IF p_type = 'treatment_cost' THEN
    -- Medication given to live animals adds to their cost pool (ADR-027).
    IF v_b.on_hand = 0 OR p_in_value IS NULL OR p_in_value <= 0 THEN
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'treatment cost';
    END IF;
    v_unit := round((v_b.value + p_in_value)::numeric / v_b.on_hand);
    v_value := p_in_value;
  ELSIF p_type = 'write_down' THEN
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
-- The product ledger accepts medication used in treatments (otherwise unchanged from 0010).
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
    WHEN 'livestock_treatment' THEN v_perm := 'health.treat'; v_types := ARRAY['treatment_use'];
      SELECT EXISTS (SELECT 1 FROM treatment_doses d JOIN livestock_treatments t ON t.id = d.treatment_id
        WHERE d.id = p_source_line_id AND d.treatment_id = p_source_id AND d.tenant_id = v_tenant
          AND d.variant_id = p_variant AND t.warehouse_id = p_warehouse AND t.status = 'active') INTO v_source_ok;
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
     OR (p_source_type IN ('goods_receipt', 'purchase_return') AND NOT app_feature_enabled(v_tenant, 'procurement'))
     OR (p_source_type = 'livestock_treatment' AND NOT app_feature_enabled(v_tenant, 'health')) THEN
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
-- Water profiles: publishing and archiving need platform.knowledge.publish (like species).
CREATE FUNCTION app_guard_water_profile() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'water profiles are archived, never deleted' USING ERRCODE = 'AB000'; END IF;
  IF current_user <> 'abos_app' THEN RETURN NEW; END IF;
  IF (TG_OP = 'INSERT' AND (NEW.status <> 'draft' OR NEW.published_version IS NOT NULL))
     OR (TG_OP = 'UPDATE' AND (NEW.status IS DISTINCT FROM OLD.status
                               OR NEW.published_version IS DISTINCT FROM OLD.published_version)
         AND NOT app_platform_has('platform.knowledge.publish')) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER water_profiles_guard BEFORE INSERT OR UPDATE OR DELETE ON water_profiles
  FOR EACH ROW EXECUTE FUNCTION app_guard_water_profile()
--> statement-breakpoint
CREATE TRIGGER water_profiles_touch BEFORE UPDATE ON water_profiles FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
-- A tank may only point at a published profile (a draft is never visible to businesses).
CREATE FUNCTION app_guard_tank_profile() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.profile_id IS NOT NULL AND NEW.profile_id IS DISTINCT FROM (CASE WHEN TG_OP = 'UPDATE' THEN OLD.profile_id END)
     AND NOT EXISTS (SELECT 1 FROM water_profiles p WHERE p.id = NEW.profile_id AND p.status = 'published') THEN
    RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'water profile';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER tanks_profile_guard BEFORE INSERT OR UPDATE OF profile_id ON tanks
  FOR EACH ROW EXECUTE FUNCTION app_guard_tank_profile()
--> statement-breakpoint
-- Voidable records: only the void columns change, once.
CREATE FUNCTION app_guard_void_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'records are voided, never deleted' USING ERRCODE = 'AB000'; END IF;
  IF OLD.voided_at IS NOT NULL OR NEW.voided_at IS NULL
     OR (to_jsonb(NEW) - ARRAY['voided_at', 'voided_by', 'void_reason'])
        <> (to_jsonb(OLD) - ARRAY['voided_at', 'voided_by', 'void_reason']) THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'already voided';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER water_tests_void_once BEFORE UPDATE OR DELETE ON water_tests
  FOR EACH ROW EXECUTE FUNCTION app_guard_void_once()
--> statement-breakpoint
CREATE TRIGGER tank_maintenance_logs_void_once BEFORE UPDATE OR DELETE ON tank_maintenance_logs
  FOR EACH ROW EXECUTE FUNCTION app_guard_void_once()
--> statement-breakpoint
CREATE TRIGGER water_readings_append_only BEFORE UPDATE OR DELETE ON water_readings
  FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER health_observations_append_only BEFORE UPDATE OR DELETE ON health_observations
  FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER treatment_batches_append_only BEFORE UPDATE OR DELETE ON treatment_batches
  FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
-- A treatment is closed once and never changes after; it is never deleted.
CREATE FUNCTION app_guard_treatment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'treatments are never deleted' USING ERRCODE = 'AB000'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'active' THEN RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'active' THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'treatment closed';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER livestock_treatments_guard BEFORE INSERT OR UPDATE OR DELETE ON livestock_treatments
  FOR EACH ROW EXECUTE FUNCTION app_guard_treatment()
--> statement-breakpoint
CREATE TRIGGER livestock_treatments_touch BEFORE UPDATE ON livestock_treatments FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
-- A dose is written once; its cost is filled in once, in the same transaction, from what the
-- ledgers posted (the movements need the dose to exist first).
CREATE FUNCTION app_guard_dose() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'doses are never deleted' USING ERRCODE = 'AB000'; END IF;
  IF OLD.cost <> 0 OR NEW.cost <= 0 OR OLD.variant_id IS NULL
     OR (to_jsonb(NEW) - 'cost') <> (to_jsonb(OLD) - 'cost') THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'doses never change';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER treatment_doses_guard BEFORE UPDATE OR DELETE ON treatment_doses
  FOR EACH ROW EXECUTE FUNCTION app_guard_dose()
--> statement-breakpoint
CREATE TRIGGER tank_maintenance_schedules_touch BEFORE UPDATE ON tank_maintenance_schedules FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER tank_parameter_ranges_touch BEFORE UPDATE ON tank_parameter_ranges FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
-- Grants.
GRANT SELECT, INSERT, UPDATE ON water_profiles TO abos_app
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON water_profile_citations TO abos_app
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON tank_parameter_ranges TO abos_app
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON tank_maintenance_schedules TO abos_app
--> statement-breakpoint
GRANT SELECT, INSERT ON tank_maintenance_logs, water_tests, water_readings, health_observations, livestock_treatments,
  treatment_batches, treatment_doses TO abos_app
--> statement-breakpoint
GRANT UPDATE (voided_at, voided_by, void_reason) ON tank_maintenance_logs, water_tests TO abos_app
--> statement-breakpoint
GRANT UPDATE (status, closed_at, closed_by, outcome, closing_notes) ON livestock_treatments TO abos_app
--> statement-breakpoint
GRANT UPDATE (cost) ON treatment_doses TO abos_app
--> statement-breakpoint
-- Global knowledge.
ALTER TABLE water_profiles ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY water_profiles_select ON water_profiles FOR SELECT USING (published_version IS NOT NULL OR app_platform_has('platform.knowledge.manage'))
--> statement-breakpoint
CREATE POLICY water_profiles_insert ON water_profiles FOR INSERT WITH CHECK (app_platform_has('platform.knowledge.manage'))
--> statement-breakpoint
CREATE POLICY water_profiles_update ON water_profiles FOR UPDATE USING (app_platform_has('platform.knowledge.manage') OR app_platform_has('platform.knowledge.publish')) WITH CHECK (app_platform_has('platform.knowledge.manage') OR app_platform_has('platform.knowledge.publish'))
--> statement-breakpoint
ALTER TABLE water_profile_citations ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY water_profile_citations_select ON water_profile_citations FOR SELECT USING (true)
--> statement-breakpoint
CREATE POLICY water_profile_citations_insert ON water_profile_citations FOR INSERT WITH CHECK (app_platform_has('platform.knowledge.manage'))
--> statement-breakpoint
CREATE POLICY water_profile_citations_delete ON water_profile_citations FOR DELETE USING (app_platform_has('platform.knowledge.manage'))
--> statement-breakpoint
-- Tanks: overrides and schedules are tanks.manage; tests and work done are tanks.maintain (which also
-- moves a schedule's due date when the work completes it).
ALTER TABLE tank_parameter_ranges ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY tank_parameter_ranges_select ON tank_parameter_ranges FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY tank_parameter_ranges_insert ON tank_parameter_ranges FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('tanks.manage') AND app_has_feature('tanks'))
--> statement-breakpoint
CREATE POLICY tank_parameter_ranges_update ON tank_parameter_ranges FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('tanks.manage') AND app_has_feature('tanks')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('tanks.manage') AND app_has_feature('tanks'))
--> statement-breakpoint
CREATE POLICY tank_parameter_ranges_delete ON tank_parameter_ranges FOR DELETE USING (tenant_id = app_tenant_id() AND app_has_permission('tanks.manage') AND app_has_feature('tanks'))
--> statement-breakpoint
ALTER TABLE tank_maintenance_schedules ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY tank_maintenance_schedules_select ON tank_maintenance_schedules FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY tank_maintenance_schedules_insert ON tank_maintenance_schedules FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('tanks.manage') AND app_has_feature('tanks'))
--> statement-breakpoint
CREATE POLICY tank_maintenance_schedules_update ON tank_maintenance_schedules FOR UPDATE USING (tenant_id = app_tenant_id() AND (app_has_permission('tanks.manage') OR app_has_permission('tanks.maintain')) AND app_has_feature('tanks')) WITH CHECK (tenant_id = app_tenant_id() AND (app_has_permission('tanks.manage') OR app_has_permission('tanks.maintain')) AND app_has_feature('tanks'))
--> statement-breakpoint
ALTER TABLE tank_maintenance_logs ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY tank_maintenance_logs_select ON tank_maintenance_logs FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY tank_maintenance_logs_insert ON tank_maintenance_logs FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('tanks.maintain') AND app_has_feature('tanks'))
--> statement-breakpoint
CREATE POLICY tank_maintenance_logs_update ON tank_maintenance_logs FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('tanks.maintain') AND app_has_feature('tanks')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('tanks.maintain') AND app_has_feature('tanks'))
--> statement-breakpoint
ALTER TABLE water_tests ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY water_tests_select ON water_tests FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY water_tests_insert ON water_tests FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('tanks.maintain') AND app_has_feature('tanks'))
--> statement-breakpoint
CREATE POLICY water_tests_update ON water_tests FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('tanks.maintain') AND app_has_feature('tanks')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('tanks.maintain') AND app_has_feature('tanks'))
--> statement-breakpoint
ALTER TABLE water_readings ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY water_readings_select ON water_readings FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY water_readings_insert ON water_readings FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('tanks.maintain') AND app_has_feature('tanks'))
--> statement-breakpoint
-- Health.
ALTER TABLE health_observations ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY health_observations_select ON health_observations FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY health_observations_insert ON health_observations FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('health.record') AND app_has_feature('health'))
--> statement-breakpoint
ALTER TABLE livestock_treatments ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY livestock_treatments_select ON livestock_treatments FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY livestock_treatments_insert ON livestock_treatments FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('health.treat') AND app_has_feature('health'))
--> statement-breakpoint
CREATE POLICY livestock_treatments_update ON livestock_treatments FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('health.treat') AND app_has_feature('health')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('health.treat') AND app_has_feature('health'))
--> statement-breakpoint
ALTER TABLE treatment_batches ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY treatment_batches_select ON treatment_batches FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY treatment_batches_insert ON treatment_batches FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('health.treat') AND app_has_feature('health'))
--> statement-breakpoint
ALTER TABLE treatment_doses ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY treatment_doses_select ON treatment_doses FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY treatment_doses_insert ON treatment_doses FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('health.treat') AND app_has_feature('health'))
--> statement-breakpoint
CREATE POLICY treatment_doses_update ON treatment_doses FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('health.treat') AND app_has_feature('health')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('health.treat') AND app_has_feature('health'))
--> statement-breakpoint
-- Starting and closing a treatment moves its batches into and out of `sick`.
DROP POLICY livestock_batches_update ON livestock_batches
--> statement-breakpoint
CREATE POLICY livestock_batches_update ON livestock_batches FOR UPDATE USING (tenant_id = app_tenant_id() AND (app_has_permission('livestock.status') OR app_has_permission('health.treat')) AND app_has_feature('livestock.basic')) WITH CHECK (tenant_id = app_tenant_id() AND (app_has_permission('livestock.status') OR app_has_permission('health.treat')) AND app_has_feature('livestock.basic'))
--> statement-breakpoint
DROP POLICY livestock_status_events_insert ON livestock_status_events
--> statement-breakpoint
CREATE POLICY livestock_status_events_insert ON livestock_status_events FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND (app_has_permission('livestock.status') OR app_has_permission('livestock.adjust') OR app_has_permission('procurement.receive') OR app_has_permission('pos.refund') OR app_has_permission('health.treat')) AND app_has_feature('livestock.basic'))
