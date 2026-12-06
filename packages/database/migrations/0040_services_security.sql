-- Aquarium services (Milestone 11a, ADR-038): guards, row-level security, the ledger and journal
-- sources for materials, charging bills at the till, the customer app's functions and the worker's
-- contract run.

-- Numbers for functions that run without a tenant context (customer app, worker). Not callable by
-- the application role.
CREATE FUNCTION app_service_number(p_tenant uuid, p_kind text, p_prefix text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_next bigint;
BEGIN
  INSERT INTO document_sequences (tenant_id, kind, last_value) VALUES (p_tenant, p_kind, 1)
  ON CONFLICT (tenant_id, kind) DO UPDATE SET last_value = document_sequences.last_value + 1
  RETURNING last_value INTO v_next;
  RETURN p_prefix || '-' || lpad(v_next::text, 6, '0');
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_service_number(uuid, text, text) FROM PUBLIC;
--> statement-breakpoint
-- The business date in the tenant's time zone.
CREATE FUNCTION app_service_today(p_tenant uuid) RETURNS date
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT (now() AT TIME ZONE t.timezone)::date FROM tenants t WHERE t.id = p_tenant
$$;
--> statement-breakpoint

-- Guards ---------------------------------------------------------------------------------------------

-- A technician is an active member of the business.
CREATE FUNCTION app_guard_service_technician() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM memberships m WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.user_id
                 AND m.status = 'active') THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'technician is not a member';
  END IF;
  IF EXISTS (SELECT 1 FROM service_jobs j WHERE j.id = NEW.job_id AND j.status IN ('completed', 'cancelled')) THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER service_job_technicians_guard BEFORE INSERT ON service_job_technicians
FOR EACH ROW EXECUTE FUNCTION app_guard_service_technician();
--> statement-breakpoint
-- Jobs: forward-only status; a technician (without services.manage) changes only the work fields of a
-- job assigned to them.
CREATE FUNCTION app_guard_service_job() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.status IN ('completed', 'cancelled') THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'the job is closed';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'scheduled' AND NEW.status IN ('in_progress', 'completed', 'cancelled'))
    OR (OLD.status = 'in_progress' AND NEW.status IN ('completed', 'cancelled'))) THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000';
  END IF;
  IF app_user_id() IS NOT NULL AND NOT app_has_permission('services.manage') THEN
    IF NOT EXISTS (SELECT 1 FROM service_job_technicians t WHERE t.job_id = OLD.id AND t.user_id = app_user_id()) THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000', DETAIL = 'not assigned to this job';
    END IF;
    IF NEW.status = 'cancelled'
       OR (NEW.warehouse_id, NEW.title, NEW.instructions, NEW.scheduled_start, NEW.duration_minutes,
           NEW.charge_materials, NEW.cancelled_reason)
          IS DISTINCT FROM (OLD.warehouse_id, OLD.title, OLD.instructions, OLD.scheduled_start,
           OLD.duration_minutes, OLD.charge_materials, OLD.cancelled_reason) THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000', DETAIL = 'only the office changes the schedule';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER service_jobs_guard BEFORE UPDATE ON service_jobs FOR EACH ROW EXECUTE FUNCTION app_guard_service_job();
--> statement-breakpoint
-- Work rows (readings, photos, materials) go on open jobs only.
CREATE FUNCTION app_guard_service_work() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM service_jobs j WHERE j.id = NEW.job_id AND j.status = 'cancelled') THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'the job is cancelled';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER service_job_readings_guard BEFORE INSERT ON service_job_readings FOR EACH ROW EXECUTE FUNCTION app_guard_service_work();
--> statement-breakpoint
CREATE TRIGGER service_job_photos_guard BEFORE INSERT ON service_job_photos FOR EACH ROW EXECUTE FUNCTION app_guard_service_work();
--> statement-breakpoint
CREATE TRIGGER service_job_materials_guard BEFORE INSERT ON service_job_materials FOR EACH ROW EXECUTE FUNCTION app_guard_service_work();
--> statement-breakpoint
-- Materials: shortfall → posted or written off; then final. The stock location changes only while waiting.
CREATE FUNCTION app_guard_service_material() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.status <> 'shortfall' OR NEW.status NOT IN ('shortfall', 'posted', 'written_off')
     OR (NEW.variant_id, NEW.quantity, NEW.job_id, NEW.billable) IS DISTINCT FROM (OLD.variant_id, OLD.quantity, OLD.job_id, OLD.billable) THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000';
  END IF;
  -- Posting means the ledger holds this material's movements.
  IF NEW.status = 'posted' AND NOT EXISTS (
    SELECT 1 FROM inventory_movements m WHERE m.tenant_id = NEW.tenant_id AND m.source_type = 'service_job'
      AND m.source_id = NEW.job_id AND m.source_line_id = NEW.id) THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'material not taken from stock';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER service_job_materials_update_guard BEFORE UPDATE ON service_job_materials FOR EACH ROW EXECUTE FUNCTION app_guard_service_material();
--> statement-breakpoint
-- Quotations: content changes only as a draft; status moves forward only.
CREATE FUNCTION app_guard_service_quotation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.status <> 'draft' AND (NEW.valid_until, NEW.notes, NEW.aquarium_id, NEW.branch_id, NEW.total)
       IS DISTINCT FROM (OLD.valid_until, OLD.notes, OLD.aquarium_id, OLD.branch_id, OLD.total) THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'only a draft can be edited';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'draft' AND NEW.status IN ('sent', 'withdrawn'))
    OR (OLD.status = 'sent' AND NEW.status IN ('approved', 'declined', 'withdrawn'))) THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER service_quotations_guard BEFORE UPDATE ON service_quotations FOR EACH ROW EXECUTE FUNCTION app_guard_service_quotation();
--> statement-breakpoint
CREATE FUNCTION app_guard_service_quotation_line() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_q uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.quotation_id ELSE NEW.quotation_id END;
BEGIN
  IF EXISTS (SELECT 1 FROM service_quotations q WHERE q.id = v_q AND q.status <> 'draft') THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'only a draft can be edited';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
--> statement-breakpoint
CREATE TRIGGER service_quotation_lines_guard BEFORE INSERT OR DELETE ON service_quotation_lines FOR EACH ROW EXECUTE FUNCTION app_guard_service_quotation_line();
--> statement-breakpoint
-- Bills: lines and total change only while open; open → cancelled by the office; charged and
-- reopened only through app_service_bill_charge and a voided sale (sale_id is not writable).
CREATE FUNCTION app_guard_service_bill() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.status <> 'open' AND NEW.total <> OLD.total THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000';
  END IF;
  IF OLD.status = 'cancelled' OR (OLD.status = 'charged' AND NEW.status = 'cancelled') THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER service_bills_guard BEFORE UPDATE ON service_bills FOR EACH ROW EXECUTE FUNCTION app_guard_service_bill();
--> statement-breakpoint
CREATE FUNCTION app_guard_service_bill_line() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_b uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.bill_id ELSE NEW.bill_id END;
BEGIN
  IF EXISTS (SELECT 1 FROM service_bills b WHERE b.id = v_b AND b.status <> 'open') THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'the bill is not open';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
--> statement-breakpoint
CREATE TRIGGER service_bill_lines_guard BEFORE INSERT OR DELETE ON service_bill_lines FOR EACH ROW EXECUTE FUNCTION app_guard_service_bill_line();
--> statement-breakpoint
CREATE FUNCTION app_guard_service_sync_issue() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.status = 'resolved' OR (NEW.kind, NEW.job_id, NEW.work_record_id, NEW.material_id)
       IS DISTINCT FROM (OLD.kind, OLD.job_id, OLD.work_record_id, OLD.material_id) THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER service_sync_issues_guard BEFORE UPDATE ON service_sync_issues FOR EACH ROW EXECUTE FUNCTION app_guard_service_sync_issue();
--> statement-breakpoint

-- The product ledger accepts materials used on a job (otherwise unchanged from 0026) -------------------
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
    WHEN 'service_job' THEN v_perm := 'services.perform'; v_types := ARRAY['service_use'];
      SELECT EXISTS (SELECT 1 FROM service_job_materials m JOIN service_jobs j ON j.id = m.job_id
        WHERE m.id = p_source_line_id AND m.job_id = p_source_id AND m.tenant_id = v_tenant
          AND m.variant_id = p_variant AND m.warehouse_id = p_warehouse AND m.status = 'shortfall'
          AND j.status IN ('in_progress', 'completed')) INTO v_source_ok;
    ELSE RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'unknown source type';
  END CASE;
  -- A shortfall from an offline sale is taken from stock later by whoever reconciles it.
  -- A material short on stock is taken later by whoever resolves it (services.manage).
  IF NOT (app_has_permission(v_perm)
          OR (p_source_type = 'sale' AND p_type = 'sale' AND app_has_permission('pos.reconcile'))
          OR (p_source_type = 'service_job' AND app_has_permission('services.manage'))) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  -- POS sales move stock under the pos feature; every other source needs inventory.
  IF (p_source_type IN ('sale', 'sale_return') AND NOT app_feature_enabled(v_tenant, 'pos'))
     OR (p_source_type NOT IN ('sale', 'sale_return') AND NOT app_feature_enabled(v_tenant, 'inventory'))
     OR (p_source_type IN ('goods_receipt', 'purchase_return') AND NOT app_feature_enabled(v_tenant, 'procurement'))
     OR (p_source_type = 'livestock_treatment' AND NOT app_feature_enabled(v_tenant, 'health'))
     OR (p_source_type = 'fry_feeding' AND NOT app_feature_enabled(v_tenant, 'breeding'))
     OR (p_source_type = 'service_job' AND NOT app_feature_enabled(v_tenant, 'services')) THEN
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
-- Journals accept materials used on service jobs (otherwise unchanged from 0026).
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
      'fry_release', 'fry_batch', 'service_material') THEN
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
  ELSIF v_type = 'service_material'
        AND NOT (app_has_permission('services.perform') OR app_has_permission('services.manage')) THEN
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

-- Charging a bill at the till ------------------------------------------------------------------------
ALTER TABLE sale_lines ADD CONSTRAINT sale_lines_service_bill_line_fk FOREIGN KEY (tenant_id, service_bill_line_id)
  REFERENCES service_bill_lines (tenant_id, id);
--> statement-breakpoint
ALTER TABLE sale_lines ADD CONSTRAINT sale_lines_service_bill_check CHECK (service_bill_line_id IS NULL OR (variant_id IS NOT NULL AND batch_id IS NULL));
--> statement-breakpoint
CREATE INDEX sale_lines_service_bill_line_idx ON sale_lines (tenant_id, service_bill_line_id) WHERE service_bill_line_id IS NOT NULL;
--> statement-breakpoint
-- Called by the POS in the sale's transaction: the sale carries every line of the bill, each once, at
-- its quantity and agreed price, for the bill's customer. Marks the bill charged.
CREATE FUNCTION app_service_bill_charge(p_bill uuid, p_sale uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant uuid := app_tenant_id(); v_bill service_bills%ROWTYPE; v_customer uuid; v_status text;
BEGIN
  IF v_tenant IS NULL OR app_membership_id() IS NULL OR NOT app_has_permission('pos.sell') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  SELECT * INTO v_bill FROM service_bills b WHERE b.id = p_bill AND b.tenant_id = v_tenant FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'service bill'; END IF;
  IF v_bill.status <> 'open' THEN RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'the bill is not open'; END IF;
  SELECT s.customer_id, s.status INTO v_customer, v_status FROM sales s WHERE s.id = p_sale AND s.tenant_id = v_tenant;
  IF NOT FOUND OR v_status <> 'completed' THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'sale'; END IF;
  IF v_customer IS DISTINCT FROM v_bill.customer_id THEN RAISE EXCEPTION 'bill_mismatch' USING ERRCODE = 'AB000'; END IF;
  IF EXISTS (
    SELECT 1 FROM service_bill_lines bl
    FULL JOIN (SELECT * FROM sale_lines sl WHERE sl.sale_id = p_sale AND sl.service_bill_line_id IN (
                 SELECT id FROM service_bill_lines WHERE bill_id = p_bill)) sl
      ON sl.service_bill_line_id = bl.id
    WHERE (bl.id IS NULL OR bl.bill_id = p_bill)
      AND (bl.id IS NULL OR sl.id IS NULL OR sl.quantity <> bl.quantity OR sl.unit_price <> bl.unit_price
           OR sl.variant_id <> bl.variant_id)) THEN
    RAISE EXCEPTION 'bill_mismatch' USING ERRCODE = 'AB000';
  END IF;
  IF (SELECT count(*) FROM sale_lines sl JOIN service_bill_lines bl ON bl.id = sl.service_bill_line_id
      WHERE sl.sale_id = p_sale AND bl.bill_id = p_bill)
     <> (SELECT count(*) FROM service_bill_lines WHERE bill_id = p_bill) THEN
    RAISE EXCEPTION 'bill_mismatch' USING ERRCODE = 'AB000';
  END IF;
  UPDATE service_bills SET status = 'charged', sale_id = p_sale WHERE id = p_bill;
END $$;
--> statement-breakpoint
-- A voided sale gives its bills back to the till.
CREATE FUNCTION app_service_bill_reopen() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.status = 'voided' AND OLD.status <> 'voided' THEN
    UPDATE service_bills SET status = 'open', sale_id = NULL WHERE sale_id = NEW.id AND tenant_id = NEW.tenant_id;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER sales_service_bill_reopen AFTER UPDATE OF status ON sales FOR EACH ROW EXECUTE FUNCTION app_service_bill_reopen();
--> statement-breakpoint
-- No line of a bill is charged on a sale without its bill being charged by that sale.
CREATE FUNCTION app_guard_sale_bill_line() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.service_bill_line_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM service_bill_lines bl JOIN service_bills b ON b.id = bl.bill_id
    WHERE bl.id = NEW.service_bill_line_id AND b.status = 'open') THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'the bill is not open';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER sale_lines_service_bill_guard BEFORE INSERT ON sale_lines FOR EACH ROW EXECUTE FUNCTION app_guard_sale_bill_line();
--> statement-breakpoint

-- Telling the customer (when their CRM record is linked to their app account, ADR-037) ---------------
CREATE FUNCTION app_service_notify(p_tenant uuid, p_customer uuid, p_kind text, p_title text, p_body text, p_data jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_link record;
BEGIN
  FOR v_link IN
    SELECT k.user_id, k.link_id FROM customer_crm_links k JOIN customer_shop_links l ON l.id = k.link_id
    WHERE k.tenant_id = p_tenant AND k.customer_id = p_customer AND k.status = 'linked' AND l.status = 'active'
  LOOP
    INSERT INTO user_notifications (user_id, kind, title, body, data)
    VALUES (v_link.user_id, p_kind, left(p_title, 120), left(p_body, 500),
      p_data || jsonb_build_object('linkId', v_link.link_id::text));
  END LOOP;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_service_notify(uuid, uuid, text, text, text, jsonb) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION app_service_quotation_sent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_shop text;
BEGIN
  IF NEW.status = 'sent' AND OLD.status <> 'sent' THEN
    SELECT name INTO v_shop FROM tenants WHERE id = NEW.tenant_id;
    PERFORM app_service_notify(NEW.tenant_id, NEW.customer_id, 'service_quotation',
      v_shop || ' sent you a quotation', 'Quotation ' || NEW.number || ' is waiting for your answer in the app.',
      jsonb_build_object('quotationId', NEW.id::text));
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER service_quotations_notify AFTER UPDATE OF status ON service_quotations FOR EACH ROW EXECUTE FUNCTION app_service_quotation_sent();
--> statement-breakpoint
CREATE FUNCTION app_service_report_created() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_shop text; v_customer uuid;
BEGIN
  SELECT name INTO v_shop FROM tenants WHERE id = NEW.tenant_id;
  SELECT customer_id INTO v_customer FROM service_jobs WHERE id = NEW.job_id;
  PERFORM app_service_notify(NEW.tenant_id, v_customer, 'service_report',
    'Your service report from ' || v_shop, 'Report ' || NEW.number || ' is in the app.',
    jsonb_build_object('reportId', NEW.id::text));
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER service_reports_notify AFTER INSERT ON service_reports FOR EACH ROW EXECUTE FUNCTION app_service_report_created();
--> statement-breakpoint

-- The customer app ------------------------------------------------------------------------------------
-- The caller's CRM customer at the shop of one of their active links, when linked; else crm_link_required.
CREATE FUNCTION app_my_service_customer(p_link uuid) RETURNS TABLE (tenant_id uuid, customer_id uuid, crm_link_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant uuid;
BEGIN
  IF app_user_id() IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING ERRCODE = 'AB000'; END IF;
  SELECT l.tenant_id INTO v_tenant FROM customer_shop_links l
  WHERE l.id = p_link AND l.user_id = app_user_id() AND l.status = 'active';
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'link_not_active' USING ERRCODE = 'AB000'; END IF;
  IF NOT app_feature_enabled(v_tenant, 'services') THEN
    RAISE EXCEPTION 'feature_not_in_plan' USING ERRCODE = 'AB000';
  END IF;
  RETURN QUERY SELECT k.tenant_id, k.customer_id, k.id FROM customer_crm_links k
    WHERE k.link_id = p_link AND k.user_id = app_user_id() AND k.status = 'linked';
  IF NOT FOUND THEN RAISE EXCEPTION 'crm_link_required' USING ERRCODE = 'AB000'; END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_my_service_customer(uuid) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION app_my_service_request(p_link uuid, p_kind text, p_description text, p_shared uuid,
  p_from date, p_to date) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_c record; v_id uuid; v_number text;
BEGIN
  SELECT * INTO v_c FROM app_my_service_customer(p_link);
  IF length(coalesce(p_description, '')) NOT BETWEEN 1 AND 2000 THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'description';
  END IF;
  IF p_shared IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM aquarium_share_grants g WHERE g.aquarium_id = p_shared AND g.link_id = p_link
      AND g.user_id = app_user_id() AND g.status = 'active') THEN
    RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'shared aquarium';
  END IF;
  IF (SELECT count(*) FROM service_requests r WHERE r.tenant_id = v_c.tenant_id AND r.customer_id = v_c.customer_id
        AND r.source = 'customer_app' AND r.status IN ('open', 'quoted')) >= 10 THEN
    RAISE EXCEPTION 'customer_limit_reached' USING ERRCODE = 'AB000', DETAIL = 'open service requests';
  END IF;
  v_number := app_service_number(v_c.tenant_id, 'service_request', 'SRQ');
  INSERT INTO service_requests (tenant_id, number, customer_id, kind, description, preferred_from, preferred_to,
    source, shared_aquarium_id, crm_link_id, created_by)
  VALUES (v_c.tenant_id, v_number, v_c.customer_id, p_kind, p_description, p_from, p_to,
    'customer_app', p_shared, v_c.crm_link_id, app_user_id())
  RETURNING id INTO v_id;
  INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (v_c.tenant_id, app_user_id(), 'service_request.created_in_app', 'service_request', v_id,
    jsonb_build_object('kind', p_kind));
  INSERT INTO outbox_events (tenant_id, type, payload) VALUES (v_c.tenant_id, 'service.requested',
    jsonb_build_object('requestId', v_id, 'number', v_number, 'source', 'customer_app'));
  RETURN v_id;
END $$;
--> statement-breakpoint
-- The customer's services at one shop: requests with the quotations sent to them, upcoming visits and reports.
CREATE FUNCTION app_my_services(p_link uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_c record; v_today date; v_currency text;
BEGIN
  SELECT * INTO v_c FROM app_my_service_customer(p_link);
  v_today := app_service_today(v_c.tenant_id);
  SELECT base_currency INTO v_currency FROM tenants WHERE id = v_c.tenant_id;
  RETURN jsonb_build_object(
    'requests', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', r.id, 'number', r.number, 'kind', r.kind, 'description', r.description, 'status', r.status,
        'createdAt', r.created_at,
        'quotations', coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'id', q.id, 'number', q.number,
            'status', CASE WHEN q.status = 'sent' AND q.valid_until < v_today THEN 'expired' ELSE q.status END,
            'validUntil', q.valid_until, 'notes', q.notes, 'total', q.total, 'currency', v_currency,
            'sentAt', q.sent_at, 'decidedAt', q.decided_at,
            'lines', coalesce((SELECT jsonb_agg(jsonb_build_object('description', ql.description,
                'quantity', ql.quantity, 'unitPrice', ql.unit_price,
                'amount', round(ql.quantity * ql.unit_price)) ORDER BY ql.line_no)
              FROM service_quotation_lines ql WHERE ql.quotation_id = q.id), '[]'::jsonb))
            ORDER BY q.created_at DESC)
          FROM service_quotations q WHERE q.request_id = r.id AND q.status IN ('sent', 'approved', 'declined')), '[]'::jsonb),
        'jobs', coalesce((SELECT jsonb_agg(jsonb_build_object('number', j.number, 'status', j.status,
            'scheduledStart', j.scheduled_start) ORDER BY j.scheduled_start)
          FROM service_jobs j WHERE j.request_id = r.id), '[]'::jsonb))
        ORDER BY r.created_at DESC)
      FROM service_requests r WHERE r.tenant_id = v_c.tenant_id AND r.customer_id = v_c.customer_id
        AND r.created_at > now() - interval '1 year'), '[]'::jsonb),
    'reports', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', s.id, 'number', s.number, 'title', j.title,
          'completedAt', j.completed_at) ORDER BY j.completed_at DESC)
      FROM service_reports s JOIN service_jobs j ON j.id = s.job_id
      WHERE s.tenant_id = v_c.tenant_id AND j.customer_id = v_c.customer_id), '[]'::jsonb),
    'upcoming', coalesce((
      SELECT jsonb_agg(jsonb_build_object('number', j.number, 'title', j.title, 'scheduledStart', j.scheduled_start)
        ORDER BY j.scheduled_start)
      FROM service_jobs j WHERE j.tenant_id = v_c.tenant_id AND j.customer_id = v_c.customer_id
        AND j.status IN ('scheduled', 'in_progress') AND j.scheduled_start < now() + interval '60 days'), '[]'::jsonb));
END $$;
--> statement-breakpoint
CREATE FUNCTION app_my_quotation_decide(p_quotation uuid, p_approve boolean, p_note text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_q service_quotations%ROWTYPE;
BEGIN
  IF app_user_id() IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING ERRCODE = 'AB000'; END IF;
  SELECT q.* INTO v_q FROM service_quotations q WHERE q.id = p_quotation AND EXISTS (
    SELECT 1 FROM customer_crm_links k JOIN customer_shop_links l ON l.id = k.link_id
    WHERE k.tenant_id = q.tenant_id AND k.customer_id = q.customer_id AND k.user_id = app_user_id()
      AND k.status = 'linked' AND l.status = 'active')
  FOR UPDATE OF q;
  IF NOT FOUND OR v_q.status = 'draft' OR v_q.status = 'withdrawn' THEN
    RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000';
  END IF;
  IF v_q.status <> 'sent' THEN RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000'; END IF;
  IF p_approve AND v_q.valid_until < app_service_today(v_q.tenant_id) THEN
    RAISE EXCEPTION 'quotation_expired' USING ERRCODE = 'AB000';
  END IF;
  UPDATE service_quotations SET status = CASE WHEN p_approve THEN 'approved' ELSE 'declined' END,
    decided_at = now(), approval_method = 'in_app', decision_note = left(p_note, 500), decided_by = app_user_id()
  WHERE id = p_quotation;
  IF v_q.request_id IS NOT NULL THEN
    UPDATE service_requests SET status = CASE WHEN p_approve THEN 'approved' ELSE 'open' END, updated_at = now()
    WHERE id = v_q.request_id AND status IN ('open', 'quoted');
  END IF;
  INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (v_q.tenant_id, app_user_id(), CASE WHEN p_approve THEN 'service_quotation.approved_in_app'
    ELSE 'service_quotation.declined_in_app' END, 'service_quotation', p_quotation, '{}'::jsonb);
  INSERT INTO outbox_events (tenant_id, type, payload) VALUES (v_q.tenant_id, 'service.quotation_decided',
    jsonb_build_object('quotationId', p_quotation, 'approved', p_approve, 'method', 'in_app'));
  RETURN CASE WHEN p_approve THEN 'approved' ELSE 'declined' END;
END $$;
--> statement-breakpoint
-- A report of one of the caller's jobs at a shop they are linked to, with its photos' storage keys
-- (the API signs short-lived URLs).
CREATE FUNCTION app_my_service_report(p_report uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v jsonb;
BEGIN
  IF app_user_id() IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING ERRCODE = 'AB000'; END IF;
  SELECT jsonb_build_object('id', s.id, 'number', s.number, 'jobId', s.job_id, 'createdAt', s.created_at,
      'report', s.report,
      'photos', coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'kind', p.kind, 'caption', p.caption,
          'width', p.width, 'height', p.height, 'storageKey', p.storage_key, 'createdAt', p.created_at)
          ORDER BY p.created_at)
        FROM service_job_photos p WHERE p.job_id = s.job_id
          AND p.id::text IN (SELECT jsonb_array_elements_text(s.report -> 'photoIds'))), '[]'::jsonb))
  INTO v
  FROM service_reports s JOIN service_jobs j ON j.id = s.job_id
  WHERE s.id = p_report AND EXISTS (
    SELECT 1 FROM customer_crm_links k JOIN customer_shop_links l ON l.id = k.link_id
    WHERE k.tenant_id = s.tenant_id AND k.customer_id = j.customer_id AND k.user_id = app_user_id()
      AND k.status = 'linked' AND l.status = 'active');
  IF v IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000'; END IF;
  RETURN v;
END $$;
--> statement-breakpoint

-- The worker: contract visits and monthly bills --------------------------------------------------------
-- Creates each active contract's visits up to 14 days ahead (in the tenant's time zone) and its monthly
-- bill when due. Refused to callers with a user context. Returns the number of jobs and bills made.
CREATE FUNCTION app_service_contracts_run(p_limit int) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_c record; v_today date; v_until date; v_from date; v_d date; v_job uuid; v_bill uuid; v_n int := 0;
  v_tz text; v_address uuid; v_number text;
BEGIN
  IF app_user_id() IS NOT NULL THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000'; END IF;
  FOR v_c IN
    SELECT c.* FROM service_contracts c JOIN tenants t ON t.id = c.tenant_id
    WHERE c.status = 'active' AND t.status = 'active' AND app_feature_enabled(c.tenant_id, 'services')
      AND (c.scheduled_through IS NULL OR c.scheduled_through < (now() AT TIME ZONE t.timezone)::date + 14
           OR (c.billing = 'monthly' AND c.next_bill_on <= (now() AT TIME ZONE t.timezone)::date))
      AND (c.ends_on IS NULL OR c.ends_on >= coalesce(c.scheduled_through, c.starts_on)
           OR (c.billing = 'monthly' AND c.next_bill_on <= c.ends_on))
    ORDER BY c.scheduled_through NULLS FIRST, c.id
    LIMIT least(greatest(p_limit, 1), 200)
    FOR UPDATE OF c SKIP LOCKED
  LOOP
    SELECT timezone INTO v_tz FROM tenants WHERE id = v_c.tenant_id;
    v_today := (now() AT TIME ZONE v_tz)::date;
    v_until := least(v_today + 14, coalesce(v_c.ends_on, v_today + 14));
    v_from := greatest(v_c.starts_on, coalesce(v_c.scheduled_through + 1, v_c.starts_on), v_today);
    SELECT address_id INTO v_address FROM service_aquariums WHERE id = v_c.aquarium_id;
    v_d := v_c.starts_on + ((greatest(v_from - v_c.starts_on, 0) + v_c.interval_days - 1) / v_c.interval_days) * v_c.interval_days;
    WHILE v_d <= v_until LOOP
      v_number := app_service_number(v_c.tenant_id, 'service_job', 'JOB');
      INSERT INTO service_jobs (tenant_id, number, customer_id, aquarium_id, address_id, branch_id, warehouse_id,
        contract_id, contract_visit_on, kind, title, instructions, scheduled_start, duration_minutes, billing,
        charge_materials)
      VALUES (v_c.tenant_id, v_number, v_c.customer_id, v_c.aquarium_id, v_address, v_c.branch_id,
        v_c.warehouse_id, v_c.id, v_d, 'maintenance', v_c.title, v_c.instructions,
        (v_d + v_c.visit_time::time) AT TIME ZONE v_tz, v_c.duration_minutes, 'contract', v_c.charge_materials)
      ON CONFLICT (tenant_id, contract_id, contract_visit_on) WHERE contract_id IS NOT NULL DO NOTHING
      RETURNING id INTO v_job;
      IF v_job IS NOT NULL THEN
        IF v_c.technician_id IS NOT NULL AND EXISTS (SELECT 1 FROM memberships m WHERE m.tenant_id = v_c.tenant_id
             AND m.user_id = v_c.technician_id AND m.status = 'active') THEN
          INSERT INTO service_job_technicians (tenant_id, job_id, user_id, lead) VALUES (v_c.tenant_id, v_job, v_c.technician_id, true);
        END IF;
        INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, metadata)
        VALUES (v_c.tenant_id, NULL, 'service_job.created_from_contract', 'service_job', v_job,
          jsonb_build_object('contractId', v_c.id, 'visitOn', v_d));
        INSERT INTO outbox_events (tenant_id, type, payload) VALUES (v_c.tenant_id, 'service.job_scheduled',
          jsonb_build_object('jobId', v_job, 'number', v_number,
            'technicianIds', CASE WHEN v_c.technician_id IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(v_c.technician_id) END,
            'scheduledStart', (v_d + v_c.visit_time::time) AT TIME ZONE v_tz));
        v_n := v_n + 1;
      END IF;
      v_d := v_d + v_c.interval_days;
    END LOOP;
    UPDATE service_contracts SET scheduled_through = greatest(coalesce(scheduled_through, v_until), v_until), updated_at = now()
    WHERE id = v_c.id;

    WHILE v_c.billing = 'monthly' AND v_c.next_bill_on IS NOT NULL AND v_c.next_bill_on <= v_today
          AND (v_c.ends_on IS NULL OR v_c.next_bill_on <= v_c.ends_on) LOOP
      v_bill := NULL;
      v_number := app_service_number(v_c.tenant_id, 'service_bill', 'SB');
      INSERT INTO service_bills (tenant_id, number, customer_id, branch_id, contract_id, period, currency, total)
      VALUES (v_c.tenant_id, v_number, v_c.customer_id, v_c.branch_id, v_c.id, v_c.next_bill_on, v_c.currency, v_c.monthly_fee)
      ON CONFLICT (tenant_id, contract_id, period) WHERE period IS NOT NULL AND status <> 'cancelled' DO NOTHING
      RETURNING id INTO v_bill;
      IF v_bill IS NOT NULL THEN
        INSERT INTO service_bill_lines (tenant_id, bill_id, variant_id, line_no, description, quantity, unit_price)
        VALUES (v_c.tenant_id, v_bill, v_c.fee_variant_id, 1,
          left(v_c.title || ', ' || to_char(v_c.next_bill_on, 'FMMonth YYYY'), 200), 1, v_c.monthly_fee);
        INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, metadata)
        VALUES (v_c.tenant_id, NULL, 'service_bill.created_from_contract', 'service_bill', v_bill,
          jsonb_build_object('contractId', v_c.id, 'period', v_c.next_bill_on));
        v_n := v_n + 1;
      END IF;
      v_c.next_bill_on := (v_c.next_bill_on + interval '1 month')::date;
      UPDATE service_contracts SET next_bill_on = v_c.next_bill_on WHERE id = v_c.id;
    END LOOP;
  END LOOP;
  RETURN v_n;
END $$;
--> statement-breakpoint

-- Grants -------------------------------------------------------------------------------------------------
GRANT SELECT, INSERT ON service_aquariums, service_requests, service_quotations, service_quotation_lines,
  service_contracts, service_contract_lines, service_jobs, service_job_technicians, service_job_readings,
  service_job_photos, service_job_materials, service_work_records, service_sync_issues, service_reports,
  service_bills, service_bill_lines TO abos_app;
--> statement-breakpoint
GRANT DELETE ON service_quotation_lines, service_contract_lines, service_job_technicians, service_bill_lines TO abos_app;
--> statement-breakpoint
GRANT UPDATE (address_id, name, water_type, volume_liters, profile_id, shared_aquarium_id, notes, status, updated_at)
  ON service_aquariums TO abos_app;
--> statement-breakpoint
GRANT UPDATE (aquarium_id, address_id, branch_id, status, closed_reason, updated_at) ON service_requests TO abos_app;
--> statement-breakpoint
GRANT UPDATE (aquarium_id, branch_id, valid_until, notes, total, status, sent_at, decided_at, approval_method,
  decision_note, decided_by, updated_at) ON service_quotations TO abos_app;
--> statement-breakpoint
GRANT UPDATE (aquarium_id, branch_id, warehouse_id, title, instructions, interval_days, visit_time, duration_minutes,
  technician_id, ends_on, billing, monthly_fee, fee_variant_id, charge_materials, status, scheduled_through,
  next_bill_on, updated_at) ON service_contracts TO abos_app;
--> statement-breakpoint
GRANT UPDATE (warehouse_id, title, instructions, scheduled_start, duration_minutes, charge_materials, status,
  started_at, completed_at, summary, tasks, cancelled_reason, updated_at) ON service_jobs TO abos_app;
--> statement-breakpoint
GRANT UPDATE (warehouse_id, status, cost) ON service_job_materials TO abos_app;
--> statement-breakpoint
GRANT UPDATE (status, resolution, note, resolved_by, resolved_at) ON service_sync_issues TO abos_app;
--> statement-breakpoint
GRANT UPDATE (total, status, cancelled_reason, updated_at) ON service_bills TO abos_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_service_today(uuid), app_service_bill_charge(uuid, uuid),
  app_my_service_request(uuid, text, text, uuid, date, date), app_my_services(uuid),
  app_my_quotation_decide(uuid, boolean, text), app_my_service_report(uuid), app_service_contracts_run(int)
  TO abos_app;
--> statement-breakpoint

-- Row-level security ---------------------------------------------------------------------------------------
ALTER TABLE service_aquariums ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY service_aquariums_select ON service_aquariums FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY service_aquariums_insert ON service_aquariums FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('services.manage', 'services'));
--> statement-breakpoint
CREATE POLICY service_aquariums_update ON service_aquariums FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('services.manage', 'services')) WITH CHECK (tenant_id = app_tenant_id() AND app_can('services.manage', 'services'));
--> statement-breakpoint
ALTER TABLE service_requests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY service_requests_select ON service_requests FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY service_requests_insert ON service_requests FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('services.manage', 'services'));
--> statement-breakpoint
CREATE POLICY service_requests_update ON service_requests FOR UPDATE USING (tenant_id = app_tenant_id() AND (app_can('services.manage', 'services') OR app_can('services.perform', 'services'))) WITH CHECK (tenant_id = app_tenant_id());
--> statement-breakpoint
ALTER TABLE service_quotations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY service_quotations_select ON service_quotations FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY service_quotations_insert ON service_quotations FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('services.manage', 'services'));
--> statement-breakpoint
CREATE POLICY service_quotations_update ON service_quotations FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('services.manage', 'services')) WITH CHECK (tenant_id = app_tenant_id() AND app_can('services.manage', 'services'));
--> statement-breakpoint
ALTER TABLE service_quotation_lines ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY service_quotation_lines_select ON service_quotation_lines FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY service_quotation_lines_insert ON service_quotation_lines FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('services.manage', 'services'));
--> statement-breakpoint
CREATE POLICY service_quotation_lines_delete ON service_quotation_lines FOR DELETE USING (tenant_id = app_tenant_id() AND app_can('services.manage', 'services'));
--> statement-breakpoint
ALTER TABLE service_contracts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY service_contracts_select ON service_contracts FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY service_contracts_insert ON service_contracts FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('services.manage', 'services'));
--> statement-breakpoint
CREATE POLICY service_contracts_update ON service_contracts FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('services.manage', 'services')) WITH CHECK (tenant_id = app_tenant_id() AND app_can('services.manage', 'services'));
--> statement-breakpoint
ALTER TABLE service_contract_lines ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY service_contract_lines_select ON service_contract_lines FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY service_contract_lines_insert ON service_contract_lines FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('services.manage', 'services'));
--> statement-breakpoint
CREATE POLICY service_contract_lines_delete ON service_contract_lines FOR DELETE USING (tenant_id = app_tenant_id() AND app_can('services.manage', 'services'));
--> statement-breakpoint
ALTER TABLE service_jobs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY service_jobs_select ON service_jobs FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY service_jobs_insert ON service_jobs FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('services.manage', 'services'));
--> statement-breakpoint
CREATE POLICY service_jobs_update ON service_jobs FOR UPDATE USING (tenant_id = app_tenant_id() AND (app_can('services.manage', 'services') OR app_can('services.perform', 'services'))) WITH CHECK (tenant_id = app_tenant_id());
--> statement-breakpoint
ALTER TABLE service_job_technicians ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY service_job_technicians_select ON service_job_technicians FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY service_job_technicians_insert ON service_job_technicians FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('services.manage', 'services'));
--> statement-breakpoint
CREATE POLICY service_job_technicians_delete ON service_job_technicians FOR DELETE USING (tenant_id = app_tenant_id() AND app_can('services.manage', 'services'));
--> statement-breakpoint
ALTER TABLE service_job_readings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY service_job_readings_select ON service_job_readings FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY service_job_readings_insert ON service_job_readings FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND (app_can('services.perform', 'services') OR app_can('services.manage', 'services')));
--> statement-breakpoint
ALTER TABLE service_job_photos ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY service_job_photos_select ON service_job_photos FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY service_job_photos_insert ON service_job_photos FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND (app_can('services.perform', 'services') OR app_can('services.manage', 'services')));
--> statement-breakpoint
ALTER TABLE service_job_materials ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY service_job_materials_select ON service_job_materials FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY service_job_materials_insert ON service_job_materials FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND (app_can('services.perform', 'services') OR app_can('services.manage', 'services')));
--> statement-breakpoint
CREATE POLICY service_job_materials_update ON service_job_materials FOR UPDATE USING (tenant_id = app_tenant_id() AND (app_can('services.perform', 'services') OR app_can('services.manage', 'services'))) WITH CHECK (tenant_id = app_tenant_id());
--> statement-breakpoint
ALTER TABLE service_work_records ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY service_work_records_select ON service_work_records FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY service_work_records_insert ON service_work_records FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND user_id = app_user_id() AND (app_can('services.perform', 'services') OR app_can('services.manage', 'services')));
--> statement-breakpoint
ALTER TABLE service_sync_issues ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY service_sync_issues_select ON service_sync_issues FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY service_sync_issues_insert ON service_sync_issues FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND (app_can('services.perform', 'services') OR app_can('services.manage', 'services')));
--> statement-breakpoint
CREATE POLICY service_sync_issues_update ON service_sync_issues FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('services.manage', 'services')) WITH CHECK (tenant_id = app_tenant_id() AND app_can('services.manage', 'services'));
--> statement-breakpoint
ALTER TABLE service_reports ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY service_reports_select ON service_reports FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY service_reports_insert ON service_reports FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND (app_can('services.perform', 'services') OR app_can('services.manage', 'services')));
--> statement-breakpoint
ALTER TABLE service_bills ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY service_bills_select ON service_bills FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY service_bills_insert ON service_bills FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND (app_can('services.perform', 'services') OR app_can('services.manage', 'services')));
--> statement-breakpoint
CREATE POLICY service_bills_update ON service_bills FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('services.manage', 'services')) WITH CHECK (tenant_id = app_tenant_id() AND app_can('services.manage', 'services'));
--> statement-breakpoint
ALTER TABLE service_bill_lines ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY service_bill_lines_select ON service_bill_lines FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY service_bill_lines_insert ON service_bill_lines FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND (app_can('services.perform', 'services') OR app_can('services.manage', 'services')));
--> statement-breakpoint
CREATE POLICY service_bill_lines_delete ON service_bill_lines FOR DELETE USING (tenant_id = app_tenant_id() AND app_can('services.manage', 'services'));
