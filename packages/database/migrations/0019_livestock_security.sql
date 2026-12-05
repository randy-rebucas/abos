-- Milestone 6a: livestock core and species knowledge security (ADR-003, ADR-004, ADR-027, ADR-028).
-- The livestock ledger (livestock_movements) and the batch head counts, values and positions are
-- written only by app_post_livestock(), which checks tenant, membership, permission and plan itself
-- (SECURITY DEFINER bypasses RLS). Other livestock tables use RLS like every tenant table: members
-- read, the permission and plan feature write. Guards that tell application writes from definer
-- contexts run as the invoker (see 0017).
--
-- Species knowledge is global: anyone signed in reads published versions; platform knowledge staff
-- edit drafts and sources (platform.knowledge.manage) and publish (platform.knowledge.publish).
--> statement-breakpoint
-- Finance: two system accounts for livestock, seeded with every new tenant and added to existing
-- ones (a code already taken gets the suffix -LS).
CREATE FUNCTION app_seed_livestock_accounts(p_tenant uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('1220', 'Livestock inventory', 'inventory', 'livestock_inventory'),
      ('5030', 'Livestock mortality losses', 'cogs', 'livestock_mortality_loss')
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
CREATE FUNCTION app_seed_livestock_trigger() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM app_seed_livestock_accounts(NEW.id);
  RETURN NULL;
END $$
--> statement-breakpoint
CREATE TRIGGER tenants_seed_livestock AFTER INSERT ON tenants FOR EACH ROW EXECUTE FUNCTION app_seed_livestock_trigger()
--> statement-breakpoint
SELECT app_seed_livestock_accounts(id) FROM tenants
--> statement-breakpoint
-- The journal writer accepts the two livestock documents (otherwise unchanged from 0016).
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
      'livestock_batch', 'livestock_mortality') THEN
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
-- The single writer of the livestock ledger (ADR-004, ADR-027). Posts one movement and keeps the
-- batch (head count, cost pool, status) and its position in step, in the caller's transaction:
--   * animals added (opening, a voided mortality) bring p_in_value;
--   * a mortality takes value by the policy stored on the mortality record (D-5): `expense` takes
--     the dead animals' share of the pool (weighted average), `absorb` takes none, and either takes
--     all that is left when the last animal dies;
--   * heads never go below zero per batch and per position (insufficient_stock);
--   * an individually tracked batch moves one named animal at a time, and its live animals always
--     match its head count;
--   * the batch becomes `depleted` at zero and returns to its earlier status if animals come back.
-- unit_cost is the cost per head before a removal, or of the animals added.
CREATE FUNCTION app_post_livestock(
  p_batch uuid, p_tank uuid, p_item uuid, p_type text, p_quantity integer, p_in_value bigint,
  p_source_type text, p_source_id uuid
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
    ELSE RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'unknown source type';
  END CASE;
  IF NOT app_has_permission(v_perm) THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000'; END IF;
  IF NOT app_feature_enabled(v_tenant, 'livestock.basic') THEN
    RAISE EXCEPTION 'feature_not_in_plan' USING ERRCODE = 'AB000';
  END IF;
  IF NOT (p_type = ANY (v_types)) OR NOT v_source_ok THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'movement does not match its source';
  END IF;
  IF p_quantity IS NULL OR p_quantity = 0
     OR (p_type IN ('opening', 'mortality_void') AND p_quantity < 0)
     OR (p_type = 'mortality' AND p_quantity > 0) THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'quantity';
  END IF;

  SELECT * INTO v_b FROM livestock_batches b WHERE b.id = p_batch AND b.tenant_id = v_tenant FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'batch'; END IF;
  SELECT l.individual_tracking INTO v_tracked FROM species_listings l WHERE l.id = v_b.listing_id;

  IF p_tank IS NOT NULL THEN
    PERFORM 1 FROM tanks t WHERE t.id = p_tank AND t.tenant_id = v_tenant AND t.warehouse_id = v_b.warehouse_id
      AND (p_quantity < 0 OR t.status = 'active');
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'tank'; END IF;
  END IF;

  IF v_tracked AND p_type <> 'opening' THEN
    IF p_item IS NULL OR abs(p_quantity) <> 1 THEN
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'name the animal';
    END IF;
    SELECT i.status, i.batch_id, i.tank_id INTO v_item FROM livestock_items i
    WHERE i.id = p_item AND i.tenant_id = v_tenant FOR UPDATE;
    IF NOT FOUND OR v_item.batch_id <> p_batch OR v_item.tank_id IS DISTINCT FROM p_tank THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'animal';
    END IF;
    IF (p_quantity < 0 AND v_item.status <> 'alive') OR (p_quantity > 0 AND v_item.status <> 'dead') THEN
      RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'animal';
    END IF;
    UPDATE livestock_items i SET status = CASE WHEN p_quantity < 0 THEN 'dead' ELSE 'alive' END
    WHERE i.id = p_item;
  ELSIF p_item IS NOT NULL THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'this batch does not track animals';
  END IF;

  INSERT INTO livestock_positions (tenant_id, batch_id, tank_id) VALUES (v_tenant, p_batch, p_tank)
  ON CONFLICT ON CONSTRAINT livestock_positions_key DO NOTHING;
  SELECT ps.on_hand INTO v_pos_on_hand FROM livestock_positions ps
  WHERE ps.batch_id = p_batch AND ps.tank_id IS NOT DISTINCT FROM p_tank FOR UPDATE;
  IF v_pos_on_hand + p_quantity < 0 OR v_b.on_hand + p_quantity < 0 THEN
    RAISE EXCEPTION 'insufficient_stock' USING ERRCODE = 'AB000', DETAIL = v_b.number;
  END IF;

  IF p_quantity > 0 THEN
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
    on_hand_after, value_after, source_type, source_id, actor_user_id)
  VALUES (v_tenant, p_batch, p_tank, p_item, p_type, p_quantity, v_value, v_unit, v_on_hand, v_new_value,
    p_source_type, p_source_id, app_user_id())
  RETURNING id INTO v_id;

  RETURN QUERY SELECT v_id, v_value, v_unit, v_on_hand, v_new_value;
END $$
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_post_livestock(uuid, uuid, uuid, text, integer, bigint, text, uuid) FROM PUBLIC
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_post_livestock(uuid, uuid, uuid, text, integer, bigint, text, uuid) TO abos_app
--> statement-breakpoint
-- Insert-only records.
CREATE TRIGGER livestock_movements_append_only BEFORE UPDATE OR DELETE ON livestock_movements
  FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER livestock_status_events_append_only BEFORE UPDATE OR DELETE ON livestock_status_events
  FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER knowledge_versions_append_only BEFORE UPDATE OR DELETE ON knowledge_versions
  FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
-- A mortality record never changes, except that it is voided once (with livestock.adjust).
CREATE FUNCTION app_guard_livestock_mortality() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'livestock_mortalities is append-only' USING ERRCODE = 'AB000'; END IF;
  IF OLD.voided_at IS NOT NULL OR NEW.voided_at IS NULL
     OR (to_jsonb(NEW) - 'voided_at' - 'voided_by' - 'void_reason')
        IS DISTINCT FROM (to_jsonb(OLD) - 'voided_at' - 'voided_by' - 'void_reason') THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000';
  END IF;
  IF current_user = 'abos_app' AND NOT app_has_permission('livestock.adjust') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER livestock_mortalities_guard BEFORE UPDATE OR DELETE ON livestock_mortalities
  FOR EACH ROW EXECUTE FUNCTION app_guard_livestock_mortality()
--> statement-breakpoint
-- Batches: the application never sets or leaves `depleted` (the ledger does), and starts a batch
-- empty in quarantine or saleable.
CREATE FUNCTION app_guard_livestock_batch() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'livestock batches are never deleted' USING ERRCODE = 'AB000'; END IF;
  IF current_user <> 'abos_app' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('quarantine', 'saleable') OR NEW.on_hand <> 0 OR NEW.value <> 0 THEN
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
CREATE TRIGGER livestock_batches_guard BEFORE INSERT OR UPDATE OR DELETE ON livestock_batches
  FOR EACH ROW EXECUTE FUNCTION app_guard_livestock_batch()
--> statement-breakpoint
-- The mortality policy is an accounting choice (accounts.manage); quarantine days are livestock.manage.
CREATE FUNCTION app_guard_livestock_settings() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'livestock settings are never deleted' USING ERRCODE = 'AB000'; END IF;
  IF current_user <> 'abos_app' THEN RETURN NEW; END IF;
  IF NEW.mortality_policy IS DISTINCT FROM (CASE WHEN TG_OP = 'INSERT' THEN 'expense' ELSE OLD.mortality_policy END)
     AND NOT app_has_permission('accounts.manage') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  IF NEW.default_quarantine_days IS DISTINCT FROM (CASE WHEN TG_OP = 'INSERT' THEN 14 ELSE OLD.default_quarantine_days END)
     AND NOT app_has_permission('livestock.manage') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER livestock_settings_guard BEFORE INSERT OR UPDATE OR DELETE ON livestock_settings
  FOR EACH ROW EXECUTE FUNCTION app_guard_livestock_settings()
--> statement-breakpoint
-- Species: publishing and archiving need platform.knowledge.publish.
CREATE FUNCTION app_guard_species() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'species are archived, never deleted' USING ERRCODE = 'AB000'; END IF;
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
CREATE TRIGGER species_guard BEFORE INSERT OR UPDATE OR DELETE ON species
  FOR EACH ROW EXECUTE FUNCTION app_guard_species()
--> statement-breakpoint
-- Grants. No direct writes to movements or positions, or to batch head counts and values.
GRANT SELECT ON knowledge_sources, species, species_citations, knowledge_versions, livestock_settings,
  quarantine_policies, tanks, species_listings, livestock_batches, livestock_positions, livestock_items,
  livestock_movements, livestock_mortalities, livestock_status_events TO abos_app
--> statement-breakpoint
GRANT INSERT, UPDATE ON knowledge_sources, species, livestock_settings, quarantine_policies, tanks,
  species_listings TO abos_app
--> statement-breakpoint
GRANT INSERT, DELETE ON species_citations TO abos_app
--> statement-breakpoint
GRANT INSERT ON knowledge_versions, livestock_mortalities, livestock_status_events TO abos_app
--> statement-breakpoint
GRANT INSERT (tenant_id, number, listing_id, species_id, warehouse_id, origin, supplier_id, source_note, acquired_on,
  quantity_received, acquisition_cost, status, quarantine_until, notes, created_by),
  UPDATE (status, quarantine_until, notes) ON livestock_batches TO abos_app
--> statement-breakpoint
GRANT INSERT (tenant_id, batch_id, tag, name, sex, hatched_on, sire_id, dam_id, tank_id, notes),
  UPDATE (tag, name, sex, hatched_on, sire_id, dam_id, notes) ON livestock_items TO abos_app
--> statement-breakpoint
GRANT UPDATE (voided_at, voided_by, void_reason) ON livestock_mortalities TO abos_app
--> statement-breakpoint
-- Global knowledge.
ALTER TABLE knowledge_sources ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY knowledge_sources_select ON knowledge_sources FOR SELECT USING (true)
--> statement-breakpoint
CREATE POLICY knowledge_sources_insert ON knowledge_sources FOR INSERT WITH CHECK (app_platform_has('platform.knowledge.manage'))
--> statement-breakpoint
CREATE POLICY knowledge_sources_update ON knowledge_sources FOR UPDATE USING (app_platform_has('platform.knowledge.manage')) WITH CHECK (app_platform_has('platform.knowledge.manage'))
--> statement-breakpoint
ALTER TABLE species ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY species_select ON species FOR SELECT USING (published_version IS NOT NULL OR app_platform_has('platform.knowledge.manage'))
--> statement-breakpoint
CREATE POLICY species_insert ON species FOR INSERT WITH CHECK (app_platform_has('platform.knowledge.manage'))
--> statement-breakpoint
CREATE POLICY species_update ON species FOR UPDATE USING (app_platform_has('platform.knowledge.manage') OR app_platform_has('platform.knowledge.publish')) WITH CHECK (app_platform_has('platform.knowledge.manage') OR app_platform_has('platform.knowledge.publish'))
--> statement-breakpoint
ALTER TABLE species_citations ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY species_citations_select ON species_citations FOR SELECT USING (true)
--> statement-breakpoint
CREATE POLICY species_citations_insert ON species_citations FOR INSERT WITH CHECK (app_platform_has('platform.knowledge.manage'))
--> statement-breakpoint
CREATE POLICY species_citations_delete ON species_citations FOR DELETE USING (app_platform_has('platform.knowledge.manage'))
--> statement-breakpoint
ALTER TABLE knowledge_versions ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY knowledge_versions_select ON knowledge_versions FOR SELECT USING (true)
--> statement-breakpoint
CREATE POLICY knowledge_versions_insert ON knowledge_versions FOR INSERT WITH CHECK (app_platform_has('platform.knowledge.publish'))
--> statement-breakpoint
-- Tenant livestock: members read (the API asks for livestock.read or tanks.read).
ALTER TABLE livestock_settings ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY livestock_settings_select ON livestock_settings FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY livestock_settings_insert ON livestock_settings FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND (app_has_permission('livestock.manage') OR app_has_permission('accounts.manage')) AND app_has_feature('livestock.basic'))
--> statement-breakpoint
CREATE POLICY livestock_settings_update ON livestock_settings FOR UPDATE USING (tenant_id = app_tenant_id() AND (app_has_permission('livestock.manage') OR app_has_permission('accounts.manage')) AND app_has_feature('livestock.basic')) WITH CHECK (tenant_id = app_tenant_id() AND (app_has_permission('livestock.manage') OR app_has_permission('accounts.manage')) AND app_has_feature('livestock.basic'))
--> statement-breakpoint
ALTER TABLE quarantine_policies ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY quarantine_policies_select ON quarantine_policies FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY quarantine_policies_insert ON quarantine_policies FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('livestock.manage') AND app_has_feature('livestock.basic'))
--> statement-breakpoint
CREATE POLICY quarantine_policies_update ON quarantine_policies FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('livestock.manage') AND app_has_feature('livestock.basic')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('livestock.manage') AND app_has_feature('livestock.basic'))
--> statement-breakpoint
ALTER TABLE tanks ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY tanks_select ON tanks FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY tanks_insert ON tanks FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('tanks.manage') AND app_has_feature('tanks'))
--> statement-breakpoint
CREATE POLICY tanks_update ON tanks FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('tanks.manage') AND app_has_feature('tanks')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('tanks.manage') AND app_has_feature('tanks'))
--> statement-breakpoint
ALTER TABLE species_listings ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY species_listings_select ON species_listings FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY species_listings_insert ON species_listings FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('livestock.manage') AND app_has_feature('livestock.basic'))
--> statement-breakpoint
CREATE POLICY species_listings_update ON species_listings FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('livestock.manage') AND app_has_feature('livestock.basic')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('livestock.manage') AND app_has_feature('livestock.basic'))
--> statement-breakpoint
ALTER TABLE livestock_batches ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY livestock_batches_select ON livestock_batches FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY livestock_batches_insert ON livestock_batches FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('livestock.adjust') AND app_has_feature('livestock.basic'))
--> statement-breakpoint
CREATE POLICY livestock_batches_update ON livestock_batches FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('livestock.status') AND app_has_feature('livestock.basic')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('livestock.status') AND app_has_feature('livestock.basic'))
--> statement-breakpoint
ALTER TABLE livestock_positions ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY livestock_positions_select ON livestock_positions FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
ALTER TABLE livestock_items ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY livestock_items_select ON livestock_items FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY livestock_items_insert ON livestock_items FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('livestock.adjust') AND app_has_feature('livestock.basic'))
--> statement-breakpoint
CREATE POLICY livestock_items_update ON livestock_items FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('livestock.manage') AND app_has_feature('livestock.basic')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('livestock.manage') AND app_has_feature('livestock.basic'))
--> statement-breakpoint
ALTER TABLE livestock_movements ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY livestock_movements_select ON livestock_movements FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
ALTER TABLE livestock_mortalities ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY livestock_mortalities_select ON livestock_mortalities FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY livestock_mortalities_insert ON livestock_mortalities FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('livestock.mortality.record') AND app_has_feature('livestock.basic'))
--> statement-breakpoint
CREATE POLICY livestock_mortalities_update ON livestock_mortalities FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('livestock.adjust') AND app_has_feature('livestock.basic')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('livestock.adjust') AND app_has_feature('livestock.basic'))
--> statement-breakpoint
ALTER TABLE livestock_status_events ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY livestock_status_events_select ON livestock_status_events FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY livestock_status_events_insert ON livestock_status_events FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND (app_has_permission('livestock.status') OR app_has_permission('livestock.adjust')) AND app_has_feature('livestock.basic'))
--> statement-breakpoint
CREATE TRIGGER knowledge_sources_touch BEFORE UPDATE ON knowledge_sources FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER species_touch BEFORE UPDATE ON species FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER livestock_settings_touch BEFORE UPDATE ON livestock_settings FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER quarantine_policies_touch BEFORE UPDATE ON quarantine_policies FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER tanks_touch BEFORE UPDATE ON tanks FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER species_listings_touch BEFORE UPDATE ON species_listings FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER livestock_batches_touch BEFORE UPDATE ON livestock_batches FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER livestock_positions_touch BEFORE UPDATE ON livestock_positions FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER livestock_items_touch BEFORE UPDATE ON livestock_items FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
