-- Milestone 7b (ADR-031): breeding. Broodstock is livestock with the broodstock status (never sold);
-- part of a batch is set aside through app_post_livestock() (broodstock_out, broodstock_in). Fry
-- batches are work in progress with their own insert-only ledger (fry_batch_entries), whose trigger
-- keeps each batch's count and cost pool. Feed from stock posts through app_post_movement()
-- (fry_feeding, breeding_use); releases post bred_in movements into new livestock batches.
SELECT 1
--> statement-breakpoint
-- The journal writer accepts breeding documents (otherwise unchanged from 0024).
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
      'livestock_batch', 'livestock_mortality', 'livestock_write_down', 'treatment_dose', 'fry_feeding', 'fry_cost',
      'fry_release', 'fry_batch') THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'journal source';
  ELSIF v_type = 'expense' AND NOT app_has_permission('expenses.manage') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  ELSIF v_type = 'supplier_payment' AND NOT app_has_permission('payables.pay') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  ELSIF v_type = 'treatment_dose' AND NOT app_has_permission('health.treat') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  ELSIF v_type = 'fry_cost' AND NOT app_has_permission('breeding.costs') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  ELSIF v_type = 'fry_release' AND NOT app_has_permission('breeding.release') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  ELSIF v_type IN ('fry_feeding', 'fry_batch')
        AND NOT (app_has_permission('breeding.manage') OR app_has_permission('breeding.release')) THEN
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
-- The livestock ledger accepts broodstock set aside from a batch (out of the batch with its share of
-- value, into the new broodstock batch; a tagged animal moves with it) and offspring released from a
-- fry batch (bred_in). Otherwise unchanged from 0024.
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
  v_to_batch uuid;
  v_to_tank uuid;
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
    WHEN 'broodstock_assignment' THEN
      -- Each head (or tagged animal) leaves once and arrives once, with the value it left with.
      v_types := ARRAY['broodstock_out', 'broodstock_in']; v_perm := 'breeding.manage';
      SELECT a.to_batch_id, a.to_tank_id INTO v_to_batch, v_to_tank FROM broodstock_assignments a
      WHERE a.id = p_source_id AND a.tenant_id = v_tenant
        AND ((p_type = 'broodstock_out' AND a.from_batch_id = p_batch AND a.from_tank_id IS NOT DISTINCT FROM p_tank)
          OR (p_type = 'broodstock_in' AND a.to_batch_id = p_batch AND a.to_tank_id IS NOT DISTINCT FROM p_tank))
        AND CASE WHEN cardinality(a.item_ids) = 0 THEN abs(p_quantity) = a.quantity AND p_item IS NULL
                 ELSE abs(p_quantity) = 1 AND p_item = ANY (a.item_ids) END
        AND NOT EXISTS (SELECT 1 FROM livestock_movements m WHERE m.source_type = 'broodstock_assignment'
                          AND m.source_id = a.id AND m.type = p_type AND m.item_id IS NOT DISTINCT FROM p_item)
        AND (p_type = 'broodstock_out' OR p_in_value = -(
              SELECT sum(m.value) FROM livestock_movements m WHERE m.source_type = 'broodstock_assignment'
                AND m.source_id = a.id AND m.type = 'broodstock_out' AND m.item_id IS NOT DISTINCT FROM p_item));
      v_source_ok := FOUND;
    WHEN 'fry_release' THEN
      v_types := ARRAY['bred_in']; v_perm := 'breeding.release';
      PERFORM 1 FROM fry_releases r
      WHERE r.id = p_source_id AND r.tenant_id = v_tenant AND r.batch_id = p_batch AND r.quantity = p_quantity
        AND r.value = p_in_value AND r.tank_id IS NOT DISTINCT FROM p_tank
        AND NOT EXISTS (SELECT 1 FROM livestock_movements m WHERE m.source_type = 'fry_release' AND m.source_id = r.id);
      v_source_ok := FOUND;
    ELSE RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'unknown source type';
  END CASE;
  IF NOT app_has_permission(v_perm) THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000'; END IF;
  IF NOT app_feature_enabled(v_tenant, 'livestock.basic')
     OR (p_source_type = 'livestock_treatment' AND NOT app_feature_enabled(v_tenant, 'health'))
     OR (p_source_type IN ('broodstock_assignment', 'fry_release') AND NOT app_feature_enabled(v_tenant, 'breeding')) THEN
    RAISE EXCEPTION 'feature_not_in_plan' USING ERRCODE = 'AB000';
  END IF;
  IF NOT (p_type = ANY (v_types)) OR NOT v_source_ok THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'movement does not match its source';
  END IF;
  IF p_quantity IS NULL
     OR (p_type IN ('write_down', 'treatment_cost') AND p_quantity <> 0)
     OR (p_type NOT IN ('write_down', 'treatment_cost') AND p_quantity = 0)
     OR (p_type IN ('opening', 'mortality_void', 'receipt', 'sale_void', 'return_in', 'transfer', 'broodstock_in', 'bred_in')
         AND p_quantity < 0)
     OR (p_type IN ('mortality', 'sale', 'broodstock_out') AND p_quantity > 0) THEN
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
  -- Broodstock comes from animals out of quarantine and not under treatment.
  IF p_type = 'broodstock_out' AND v_b.status NOT IN ('saleable', 'on_hold', 'broodstock') THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = v_b.number;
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
  IF v_tracked AND p_type NOT IN ('opening', 'receipt', 'write_down', 'treatment_cost', 'bred_in') THEN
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
      IF (p_type IN ('mortality', 'sale', 'transfer', 'broodstock_out', 'broodstock_in') AND v_item.status <> 'alive')
         OR (p_type = 'mortality_void' AND v_item.status <> 'dead')
         OR (p_type = 'sale_void' AND v_item.status <> 'sold') THEN
        RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'animal';
      END IF;
      UPDATE livestock_items i SET
        status = CASE p_type WHEN 'mortality' THEN 'dead' WHEN 'sale' THEN 'sold' WHEN 'transfer' THEN 'alive'
                             ELSE 'alive' END,
        tank_id = CASE p_type WHEN 'transfer' THEN p_to_tank WHEN 'broodstock_out' THEN v_to_tank ELSE i.tank_id END,
        batch_id = CASE WHEN p_type = 'broodstock_out' THEN v_to_batch ELSE i.batch_id END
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
-- The product ledger accepts food fed to fry batches (otherwise unchanged from 0024).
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
    WHEN 'fry_feeding' THEN v_perm := 'breeding.manage'; v_types := ARRAY['breeding_use'];
      SELECT EXISTS (SELECT 1 FROM fry_feedings f JOIN fry_batches b ON b.id = f.fry_batch_id
        WHERE f.id = p_source_line_id AND f.fry_batch_id = p_source_id AND f.tenant_id = v_tenant
          AND f.variant_id = p_variant AND b.warehouse_id = p_warehouse AND b.status = 'active') INTO v_source_ok;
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
     OR (p_source_type = 'livestock_treatment' AND NOT app_feature_enabled(v_tenant, 'health'))
     OR (p_source_type = 'fry_feeding' AND NOT app_feature_enabled(v_tenant, 'breeding')) THEN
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
-- Finance: "Livestock in breeding" (1230, fry batch pools) and "Breeding losses" (5050), seeded like 1220.
CREATE OR REPLACE FUNCTION app_seed_livestock_accounts(p_tenant uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('1220', 'Livestock inventory', 'inventory', 'livestock_inventory'),
      ('1230', 'Livestock in breeding', 'inventory', 'breeding_wip'),
      ('5030', 'Livestock mortality losses', 'cogs', 'livestock_mortality_loss'),
      ('5040', 'Livestock write-downs', 'cogs', 'livestock_write_down'),
      ('5050', 'Breeding losses', 'cogs', 'breeding_loss')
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
-- The fry batch ledger (ADR-031): every entry is checked against its source and permission, and the
-- batch's count, cost pool, stage and tank are set from it in the same statement. Heads never go
-- below zero; a release takes exactly its share of the pool by head count; a write-off takes the
-- whole pool of an empty batch.
CREATE FUNCTION app_fry_entry() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
DECLARE
  v_b fry_batches%ROWTYPE;
  v_order text[] := ARRAY['eggs', 'fry', 'juvenile', 'grow_out'];
  v_share bigint;
  v_ok boolean := true;
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM app_tenant_id() OR app_membership_id() IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  IF NOT (CASE
      WHEN NEW.type IN ('direct_cost', 'direct_cost_void') THEN app_has_permission('breeding.costs')
      WHEN NEW.type = 'release' THEN app_has_permission('breeding.release')
      WHEN NEW.type = 'treatment_cost' THEN app_has_permission('health.treat')
      WHEN NEW.type = 'write_off' THEN app_has_permission('breeding.manage') OR app_has_permission('breeding.release')
      ELSE app_has_permission('breeding.manage') END) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  IF NOT app_feature_enabled(NEW.tenant_id, 'breeding') THEN
    RAISE EXCEPTION 'feature_not_in_plan' USING ERRCODE = 'AB000';
  END IF;
  SELECT * INTO v_b FROM fry_batches b WHERE b.id = NEW.fry_batch_id AND b.tenant_id = NEW.tenant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'fry batch'; END IF;
  IF v_b.status <> 'active' THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'fry batch closed';
  END IF;
  IF (NEW.type = 'start') = EXISTS (SELECT 1 FROM fry_batch_entries e WHERE e.fry_batch_id = v_b.id) THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'a fry batch starts once';
  END IF;

  -- Stage: hatching takes eggs to fry; later stages only move forward; eggs are never released.
  IF NEW.type = 'hatch' THEN
    IF v_b.stage <> 'eggs' OR NEW.stage_after IS DISTINCT FROM 'fry' THEN
      RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'only eggs hatch';
    END IF;
  ELSIF NEW.type = 'stage' THEN
    IF v_b.stage = 'eggs' OR NEW.stage_after IS NULL
       OR coalesce(array_position(v_order, NEW.stage_after), 0) <= array_position(v_order, v_b.stage) THEN
      RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'stages move forward';
    END IF;
  ELSE
    NEW.stage_after := v_b.stage;
  END IF;
  IF NEW.type = 'transfer' THEN
    IF NEW.tank_id IS NULL OR NEW.tank_id IS NOT DISTINCT FROM v_b.tank_id OR NOT EXISTS (
        SELECT 1 FROM tanks t WHERE t.id = NEW.tank_id AND t.tenant_id = NEW.tenant_id
          AND t.warehouse_id = v_b.warehouse_id AND t.status = 'active') THEN
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'tank';
    END IF;
  ELSE
    NEW.tank_id := v_b.tank_id;
  END IF;

  -- Sources.
  CASE NEW.type
    WHEN 'release' THEN
      IF v_b.stage = 'eggs' THEN
        RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'eggs are not released';
      END IF;
      v_share := CASE WHEN v_b.count + NEW.quantity = 0 THEN v_b.value
                      ELSE round(v_b.value::numeric * (-NEW.quantity) / nullif(v_b.count, 0))::bigint END;
      v_ok := NEW.value = -v_share AND NEW.source_type = 'fry_release' AND EXISTS (
        SELECT 1 FROM fry_releases r WHERE r.id = NEW.source_id AND r.fry_batch_id = v_b.id
          AND r.quantity = -NEW.quantity AND r.value = v_share);
    WHEN 'write_off' THEN
      v_ok := v_b.count = 0 AND NEW.value = -v_b.value AND NEW.source_type = 'fry_batch' AND NEW.source_id = v_b.id;
    WHEN 'feed_cost' THEN
      v_ok := NEW.source_type = 'fry_feeding' AND EXISTS (
        SELECT 1 FROM fry_feedings f WHERE f.id = NEW.source_id AND f.fry_batch_id = v_b.id AND f.variant_id IS NOT NULL
          AND NEW.value = -(SELECT coalesce(sum(m.value), 0) FROM inventory_movements m
                            WHERE m.source_type = 'fry_feeding' AND m.source_id = v_b.id AND m.source_line_id = f.id))
        AND NOT EXISTS (SELECT 1 FROM fry_batch_entries e WHERE e.source_type = 'fry_feeding' AND e.source_id = NEW.source_id);
    WHEN 'direct_cost' THEN
      v_ok := NEW.source_type = 'fry_cost' AND EXISTS (
        SELECT 1 FROM fry_costs c WHERE c.id = NEW.source_id AND c.fry_batch_id = v_b.id AND c.amount = NEW.value
          AND c.voided_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM fry_batch_entries e WHERE e.source_type = 'fry_cost' AND e.source_id = NEW.source_id);
    WHEN 'direct_cost_void' THEN
      v_ok := NEW.source_type = 'fry_cost' AND EXISTS (
        SELECT 1 FROM fry_costs c WHERE c.id = NEW.source_id AND c.fry_batch_id = v_b.id AND c.amount = -NEW.value
          AND c.voided_at IS NOT NULL)
        AND EXISTS (SELECT 1 FROM fry_batch_entries e WHERE e.source_type = 'fry_cost' AND e.source_id = NEW.source_id
                      AND e.type = 'direct_cost')
        AND NOT EXISTS (SELECT 1 FROM fry_batch_entries e WHERE e.source_type = 'fry_cost' AND e.source_id = NEW.source_id
                          AND e.type = 'direct_cost_void');
    WHEN 'treatment_cost' THEN
      v_ok := NEW.source_type = 'treatment_dose' AND app_feature_enabled(NEW.tenant_id, 'health') AND EXISTS (
        SELECT 1 FROM treatment_doses d
        JOIN livestock_treatments t ON t.id = d.treatment_id AND t.status = 'active'
        JOIN treatment_fry_batches tf ON tf.treatment_id = t.id AND tf.fry_batch_id = v_b.id
        WHERE d.id = NEW.source_id AND d.variant_id IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM fry_batch_entries e WHERE e.source_type = 'treatment_dose'
                          AND e.source_id = NEW.source_id AND e.fry_batch_id = v_b.id);
    ELSE
      v_ok := NEW.source_type IS NULL AND NEW.source_id IS NULL;
  END CASE;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'entry does not match its source';
  END IF;
  IF NEW.type IN ('feed_cost', 'direct_cost', 'treatment_cost') AND v_b.count = 0 THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'no heads to carry the cost';
  END IF;

  NEW.count_after := v_b.count + NEW.quantity;
  NEW.value_after := v_b.value + NEW.value;
  IF NEW.count_after < 0 THEN
    RAISE EXCEPTION 'insufficient_stock' USING ERRCODE = 'AB000', DETAIL = v_b.number;
  END IF;
  IF NEW.value_after < 0 THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'the pool cannot go below zero';
  END IF;
  NEW.actor_user_id := app_user_id();
  UPDATE fry_batches b SET count = NEW.count_after, value = NEW.value_after, stage = NEW.stage_after,
         tank_id = NEW.tank_id
  WHERE b.id = v_b.id;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER fry_batch_entries_post BEFORE INSERT ON fry_batch_entries FOR EACH ROW EXECUTE FUNCTION app_fry_entry()
--> statement-breakpoint
CREATE TRIGGER fry_batch_entries_append_only BEFORE UPDATE OR DELETE ON fry_batch_entries
  FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
-- A fry batch starts empty and active; its count, pool, stage and tank move only with its entries;
-- once closed it never changes; it is never deleted.
CREATE FUNCTION app_guard_fry_batch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'fry batches are never deleted' USING ERRCODE = 'AB000'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.count <> 0 OR NEW.value <> 0 OR NEW.status <> 'active' OR NEW.stage NOT IN ('eggs', 'fry')
       OR NOT EXISTS (SELECT 1 FROM breeding_events e WHERE e.id = NEW.event_id AND e.pair_id = NEW.pair_id) THEN
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'new fry batch';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'active' THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'fry batch closed';
  END IF;
  IF current_user = 'abos_app' AND (NEW.count, NEW.value, NEW.stage, NEW.tank_id)
       IS DISTINCT FROM (OLD.count, OLD.value, OLD.stage, OLD.tank_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000', DETAIL = 'post a fry batch entry';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER fry_batches_guard BEFORE INSERT OR UPDATE OR DELETE ON fry_batches
  FOR EACH ROW EXECUTE FUNCTION app_guard_fry_batch()
--> statement-breakpoint
CREATE TRIGGER fry_batches_touch BEFORE UPDATE ON fry_batches FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
-- A pair is never deleted and does not change once retired.
CREATE FUNCTION app_guard_breeding_pair() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'breeding pairs are retired, never deleted' USING ERRCODE = 'AB000'; END IF;
  IF OLD.status <> 'active' THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'pair retired';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER breeding_pairs_guard BEFORE UPDATE OR DELETE ON breeding_pairs
  FOR EACH ROW EXECUTE FUNCTION app_guard_breeding_pair()
--> statement-breakpoint
CREATE TRIGGER breeding_pairs_touch BEFORE UPDATE ON breeding_pairs FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER breeding_pair_parents_append_only BEFORE UPDATE OR DELETE ON breeding_pair_parents
  FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER breeding_events_append_only BEFORE UPDATE OR DELETE ON breeding_events
  FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER broodstock_assignments_append_only BEFORE UPDATE OR DELETE ON broodstock_assignments
  FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER fry_growth_records_append_only BEFORE UPDATE OR DELETE ON fry_growth_records
  FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER fry_releases_append_only BEFORE UPDATE OR DELETE ON fry_releases
  FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER treatment_fry_batches_append_only BEFORE UPDATE OR DELETE ON treatment_fry_batches
  FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
-- A feeding's cost is filled in once, in the same transaction, from what the stock ledger posted.
CREATE TRIGGER fry_feedings_guard BEFORE UPDATE OR DELETE ON fry_feedings
  FOR EACH ROW EXECUTE FUNCTION app_guard_dose()
--> statement-breakpoint
CREATE TRIGGER fry_costs_void_once BEFORE UPDATE OR DELETE ON fry_costs
  FOR EACH ROW EXECUTE FUNCTION app_guard_void_once()
--> statement-breakpoint
-- Grants.
GRANT SELECT, INSERT ON broodstock_assignments, breeding_pairs, breeding_pair_parents, breeding_events, fry_batches,
  fry_batch_entries, fry_growth_records, fry_feedings, fry_costs, fry_releases, treatment_fry_batches TO abos_app
--> statement-breakpoint
GRANT UPDATE (name, listing_id, tank_id, notes, status, retired_at, retired_by, retire_reason) ON breeding_pairs TO abos_app
--> statement-breakpoint
GRANT UPDATE (status, closed_at, closed_by, close_reason, notes) ON fry_batches TO abos_app
--> statement-breakpoint
GRANT UPDATE (cost) ON fry_feedings TO abos_app
--> statement-breakpoint
GRANT UPDATE (voided_at, voided_by, void_reason) ON fry_costs TO abos_app
--> statement-breakpoint
GRANT INSERT (source_batch_id, source_fry_batch_id) ON livestock_batches TO abos_app
--> statement-breakpoint
-- Batches start empty in quarantine or saleable; a broodstock batch only when set aside from another batch.
CREATE OR REPLACE FUNCTION app_guard_livestock_batch() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'livestock batches are never deleted' USING ERRCODE = 'AB000'; END IF;
  IF current_user <> 'abos_app' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT (NEW.status IN ('quarantine', 'saleable') OR (NEW.status = 'broodstock' AND NEW.source_batch_id IS NOT NULL))
       OR NEW.on_hand <> 0 OR NEW.value <> 0 THEN
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'new batch';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND 'depleted' IN (NEW.status, OLD.status) THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
-- Row-level security: members read (the API asks for breeding.read); writes need the permission and the plan.
ALTER TABLE broodstock_assignments ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY broodstock_assignments_select ON broodstock_assignments FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY broodstock_assignments_insert ON broodstock_assignments FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('breeding.manage') AND app_has_feature('breeding'))
--> statement-breakpoint
ALTER TABLE breeding_pairs ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY breeding_pairs_select ON breeding_pairs FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY breeding_pairs_insert ON breeding_pairs FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('breeding.manage') AND app_has_feature('breeding'))
--> statement-breakpoint
CREATE POLICY breeding_pairs_update ON breeding_pairs FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('breeding.manage') AND app_has_feature('breeding')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('breeding.manage') AND app_has_feature('breeding'))
--> statement-breakpoint
ALTER TABLE breeding_pair_parents ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY breeding_pair_parents_select ON breeding_pair_parents FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY breeding_pair_parents_insert ON breeding_pair_parents FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('breeding.manage') AND app_has_feature('breeding'))
--> statement-breakpoint
ALTER TABLE breeding_events ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY breeding_events_select ON breeding_events FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY breeding_events_insert ON breeding_events FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('breeding.manage') AND app_has_feature('breeding'))
--> statement-breakpoint
ALTER TABLE fry_batches ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY fry_batches_select ON fry_batches FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY fry_batches_insert ON fry_batches FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('breeding.manage') AND app_has_feature('breeding'))
--> statement-breakpoint
CREATE POLICY fry_batches_update ON fry_batches FOR UPDATE USING (tenant_id = app_tenant_id() AND (app_has_permission('breeding.manage') OR app_has_permission('breeding.release')) AND app_has_feature('breeding')) WITH CHECK (tenant_id = app_tenant_id() AND (app_has_permission('breeding.manage') OR app_has_permission('breeding.release')) AND app_has_feature('breeding'))
--> statement-breakpoint
ALTER TABLE fry_batch_entries ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY fry_batch_entries_select ON fry_batch_entries FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY fry_batch_entries_insert ON fry_batch_entries FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND (app_has_permission('breeding.manage') OR app_has_permission('breeding.costs') OR app_has_permission('breeding.release') OR app_has_permission('health.treat')) AND app_has_feature('breeding'))
--> statement-breakpoint
ALTER TABLE fry_growth_records ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY fry_growth_records_select ON fry_growth_records FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY fry_growth_records_insert ON fry_growth_records FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('breeding.manage') AND app_has_feature('breeding'))
--> statement-breakpoint
ALTER TABLE fry_feedings ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY fry_feedings_select ON fry_feedings FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY fry_feedings_insert ON fry_feedings FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('breeding.manage') AND app_has_feature('breeding'))
--> statement-breakpoint
CREATE POLICY fry_feedings_update ON fry_feedings FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('breeding.manage') AND app_has_feature('breeding')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('breeding.manage') AND app_has_feature('breeding'))
--> statement-breakpoint
ALTER TABLE fry_costs ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY fry_costs_select ON fry_costs FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY fry_costs_insert ON fry_costs FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('breeding.costs') AND app_has_feature('breeding'))
--> statement-breakpoint
CREATE POLICY fry_costs_update ON fry_costs FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('breeding.costs') AND app_has_feature('breeding')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('breeding.costs') AND app_has_feature('breeding'))
--> statement-breakpoint
ALTER TABLE fry_releases ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY fry_releases_select ON fry_releases FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY fry_releases_insert ON fry_releases FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('breeding.release') AND app_has_feature('breeding'))
--> statement-breakpoint
ALTER TABLE treatment_fry_batches ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY treatment_fry_batches_select ON treatment_fry_batches FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY treatment_fry_batches_insert ON treatment_fry_batches FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('health.treat') AND app_has_feature('health'))
--> statement-breakpoint
-- Livestock: broodstock batches (breeding.manage) and bred batches with their animals (breeding.release).
DROP POLICY livestock_batches_insert ON livestock_batches
--> statement-breakpoint
CREATE POLICY livestock_batches_insert ON livestock_batches FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND (app_has_permission('livestock.adjust') OR app_has_permission('procurement.receive') OR app_has_permission('pos.refund') OR app_has_permission('breeding.manage') OR app_has_permission('breeding.release')) AND app_has_feature('livestock.basic'))
--> statement-breakpoint
DROP POLICY livestock_items_insert ON livestock_items
--> statement-breakpoint
CREATE POLICY livestock_items_insert ON livestock_items FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND (app_has_permission('livestock.adjust') OR app_has_permission('procurement.receive') OR app_has_permission('breeding.release')) AND app_has_feature('livestock.basic'))
--> statement-breakpoint
DROP POLICY livestock_status_events_insert ON livestock_status_events
--> statement-breakpoint
CREATE POLICY livestock_status_events_insert ON livestock_status_events FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND (app_has_permission('livestock.status') OR app_has_permission('livestock.adjust') OR app_has_permission('procurement.receive') OR app_has_permission('pos.refund') OR app_has_permission('health.treat') OR app_has_permission('breeding.manage') OR app_has_permission('breeding.release')) AND app_has_feature('livestock.basic'))
