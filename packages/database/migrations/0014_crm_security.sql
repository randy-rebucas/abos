-- Customers, loyalty and customer accounts (Milestone 5a, ADR-024). Loyalty points and customer
-- account entries are insert-only ledgers written only by app_post_points() and app_post_account(),
-- which check tenant, membership, permission and plan themselves (they are SECURITY DEFINER) and keep
-- customer_balances in the same transaction under a row lock. Customers and loyalty need the crm
-- feature; credit accounts, collections and price lists need wholesale.
--> statement-breakpoint
-- Points past their expiry that the ledger has not yet expired. Debits use up the oldest points
-- first, so what is due is the points earned that have expired less everything ever taken out.
CREATE FUNCTION app_loyalty_due(p_customer uuid) RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT greatest(0, least(
    coalesce((SELECT sum(t.points) FROM loyalty_transactions t WHERE t.customer_id = p_customer
              AND t.tenant_id = app_tenant_id() AND t.points > 0 AND t.expires_at <= now()), 0)
    - coalesce((SELECT -sum(t.points) FROM loyalty_transactions t WHERE t.customer_id = p_customer
                AND t.tenant_id = app_tenant_id() AND t.points < 0), 0),
    coalesce((SELECT b.points FROM customer_balances b WHERE b.customer_id = p_customer
              AND b.tenant_id = app_tenant_id()), 0)))::bigint
$$
--> statement-breakpoint
-- The single writer of the loyalty ledger. Expires due points first, then posts one transaction.
-- Redemptions, expiries and adjustments may not take the balance below zero; reversing points
-- earned on a returned or voided sale may (the customer may have spent them already).
CREATE FUNCTION app_post_points(
  p_customer uuid, p_kind text, p_points bigint, p_sale uuid, p_return uuid, p_reason text
) RETURNS TABLE (t_id uuid, t_balance bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := app_tenant_id();
  v_ok boolean;
  v_status text;
  v_enabled boolean;
  v_months integer;
  v_balance bigint;
  v_due bigint;
  v_id uuid;
BEGIN
  IF v_tenant IS NULL OR app_membership_id() IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  IF NOT app_feature_enabled(v_tenant, 'crm') THEN
    RAISE EXCEPTION 'feature_not_in_plan' USING ERRCODE = 'AB000';
  END IF;
  v_ok := CASE p_kind
    WHEN 'earn' THEN app_has_permission('pos.sell')
    WHEN 'redeem' THEN app_has_permission('pos.sell')
    WHEN 'earn_reversal' THEN app_has_permission('pos.void') OR app_has_permission('pos.refund')
    WHEN 'redeem_refund' THEN app_has_permission('pos.void') OR app_has_permission('pos.refund')
    WHEN 'adjustment' THEN app_has_permission('loyalty.manage')
    WHEN 'opening' THEN app_has_permission('loyalty.manage')
    ELSE NULL END;
  IF v_ok IS NULL THEN RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'loyalty kind'; END IF;
  IF NOT v_ok THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000'; END IF;

  SELECT c.status INTO v_status FROM customers c WHERE c.id = p_customer AND c.tenant_id = v_tenant;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'customer'; END IF;
  IF p_kind IN ('earn', 'redeem') AND v_status <> 'active' THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'customer archived';
  END IF;
  IF p_sale IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sales s WHERE s.id = p_sale AND s.tenant_id = v_tenant
                                        AND s.customer_id = p_customer) THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'sale is not this customer''s';
  END IF;
  IF p_return IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sale_returns r WHERE r.id = p_return
                                          AND r.tenant_id = v_tenant AND r.sale_id = p_sale) THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'return is not of this sale';
  END IF;

  SELECT s.enabled, s.expiry_months INTO v_enabled, v_months FROM loyalty_settings s WHERE s.tenant_id = v_tenant;
  IF p_kind IN ('earn', 'redeem') AND NOT coalesce(v_enabled, false) THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'loyalty is off';
  END IF;

  INSERT INTO customer_balances (tenant_id, customer_id) VALUES (v_tenant, p_customer)
  ON CONFLICT (customer_id) DO NOTHING;
  SELECT b.points INTO v_balance FROM customer_balances b WHERE b.customer_id = p_customer FOR UPDATE;

  v_due := app_loyalty_due(p_customer);
  IF v_due > 0 THEN
    INSERT INTO loyalty_transactions (tenant_id, customer_id, kind, points, created_by)
    VALUES (v_tenant, p_customer, 'expiry', -v_due, app_user_id());
    v_balance := v_balance - v_due;
    INSERT INTO outbox_events (tenant_id, type, payload) VALUES (v_tenant, 'loyalty.points_expired',
      jsonb_build_object('customerId', p_customer, 'points', v_due));
  END IF;

  INSERT INTO loyalty_transactions (tenant_id, customer_id, kind, points, sale_id, return_id, reason, expires_at, created_by)
  VALUES (v_tenant, p_customer, p_kind, p_points, p_sale, p_return, p_reason,
          CASE WHEN p_points > 0 AND v_months IS NOT NULL THEN now() + make_interval(months => v_months) END,
          app_user_id())
  RETURNING id INTO v_id;
  v_balance := v_balance + p_points;
  IF v_balance < 0 AND p_points < 0 AND p_kind <> 'earn_reversal' THEN
    RAISE EXCEPTION 'points_insufficient' USING ERRCODE = 'AB000';
  END IF;
  UPDATE customer_balances b SET points = v_balance, updated_at = now() WHERE b.customer_id = p_customer;
  RETURN QUERY SELECT v_id, v_balance;
END $$
--> statement-breakpoint
-- What is still owed on a debit entry: its amount, less credits applied to it and allocations of
-- payments that are not voided.
CREATE FUNCTION app_account_open(p_entry uuid) RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT (e.amount
    + coalesce((SELECT sum(c.amount) FROM customer_account_entries c WHERE c.applies_to_entry_id = e.id), 0)
    - coalesce((SELECT sum(a.amount) FROM customer_payment_allocations a
                JOIN customer_payments p ON p.id = a.payment_id
                WHERE a.entry_id = e.id AND p.status = 'posted'), 0))::bigint
  FROM customer_account_entries e WHERE e.id = p_entry AND e.tenant_id = app_tenant_id()
$$
--> statement-breakpoint
-- The single writer of customer accounts. Charges need an active customer with a credit limit, not
-- on hold, and may not take the balance over the limit. Credits name the debit they reduce and may
-- not reduce it below zero; a payment must be fully allocated before it is posted.
CREATE FUNCTION app_post_account(
  p_customer uuid, p_kind text, p_amount bigint, p_sale uuid, p_return uuid, p_payment uuid,
  p_applies_to uuid, p_due_date date, p_reason text
) RETURNS TABLE (e_id uuid, e_balance bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := app_tenant_id();
  v_ok boolean;
  v_status text;
  v_limit bigint;
  v_hold boolean;
  v_balance bigint;
  v_target customer_account_entries%ROWTYPE;
  v_open bigint;
  v_pay customer_payments%ROWTYPE;
  v_allocated bigint;
  v_id uuid;
BEGIN
  IF v_tenant IS NULL OR app_membership_id() IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  IF NOT app_feature_enabled(v_tenant, 'wholesale') THEN
    RAISE EXCEPTION 'feature_not_in_plan' USING ERRCODE = 'AB000';
  END IF;
  v_ok := CASE p_kind
    WHEN 'charge' THEN app_has_permission('pos.sell')
    WHEN 'void' THEN app_has_permission('pos.void')
    WHEN 'return_credit' THEN app_has_permission('pos.refund')
    WHEN 'payment' THEN app_has_permission('customers.collect')
    WHEN 'payment_void' THEN app_has_permission('customers.credit')
    WHEN 'adjustment' THEN app_has_permission('customers.credit')
    WHEN 'opening' THEN app_has_permission('customers.credit')
    ELSE NULL END;
  IF v_ok IS NULL THEN RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'account kind'; END IF;
  IF NOT v_ok THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000'; END IF;

  SELECT c.status, c.credit_limit, c.credit_hold INTO v_status, v_limit, v_hold
  FROM customers c WHERE c.id = p_customer AND c.tenant_id = v_tenant;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'customer'; END IF;
  IF p_sale IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sales s WHERE s.id = p_sale AND s.tenant_id = v_tenant
                                        AND s.customer_id = p_customer) THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'sale is not this customer''s';
  END IF;
  IF p_return IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM sale_returns r JOIN sales s ON s.id = r.sale_id
    WHERE r.id = p_return AND r.tenant_id = v_tenant AND s.customer_id = p_customer) THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'return is not this customer''s';
  END IF;

  INSERT INTO customer_balances (tenant_id, customer_id) VALUES (v_tenant, p_customer)
  ON CONFLICT (customer_id) DO NOTHING;
  SELECT b.account INTO v_balance FROM customer_balances b WHERE b.customer_id = p_customer FOR UPDATE;

  IF p_kind = 'charge' THEN
    IF v_status <> 'active' OR v_limit IS NULL OR v_hold THEN
      RAISE EXCEPTION 'credit_unavailable' USING ERRCODE = 'AB000';
    END IF;
    IF v_balance + p_amount > v_limit THEN
      RAISE EXCEPTION 'credit_limit_exceeded' USING ERRCODE = 'AB000', DETAIL = (v_limit - v_balance)::text;
    END IF;
  END IF;

  IF p_payment IS NOT NULL THEN
    SELECT * INTO v_pay FROM customer_payments p WHERE p.id = p_payment AND p.tenant_id = v_tenant
      AND p.customer_id = p_customer;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'payment'; END IF;
    IF p_kind = 'payment' THEN
      SELECT coalesce(sum(a.amount), 0) INTO v_allocated FROM customer_payment_allocations a WHERE a.payment_id = p_payment;
      IF v_pay.status <> 'posted' OR p_amount <> -v_pay.amount OR v_allocated <> v_pay.amount
         OR EXISTS (SELECT 1 FROM customer_account_entries e WHERE e.payment_id = p_payment AND e.kind = 'payment') THEN
        RAISE EXCEPTION 'allocation_invalid' USING ERRCODE = 'AB000';
      END IF;
    ELSIF p_kind = 'payment_void' THEN
      IF v_pay.status <> 'voided' OR p_amount <> v_pay.amount
         OR EXISTS (SELECT 1 FROM customer_account_entries e WHERE e.payment_id = p_payment AND e.kind = 'payment_void') THEN
        RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'payment void';
      END IF;
    END IF;
  END IF;

  IF p_applies_to IS NOT NULL THEN
    SELECT * INTO v_target FROM customer_account_entries e WHERE e.id = p_applies_to AND e.tenant_id = v_tenant;
    IF NOT FOUND OR v_target.customer_id <> p_customer OR v_target.amount <= 0
       OR v_target.kind NOT IN ('charge', 'opening', 'adjustment') THEN
      RAISE EXCEPTION 'allocation_invalid' USING ERRCODE = 'AB000';
    END IF;
    v_open := app_account_open(p_applies_to);
    IF p_kind = 'void' THEN
      IF v_target.kind <> 'charge' OR v_target.sale_id IS DISTINCT FROM p_sale OR v_open <> v_target.amount
         OR p_amount <> -v_target.amount THEN
        RAISE EXCEPTION 'sale_not_voidable' USING ERRCODE = 'AB000', DETAIL = 'the charge has payments';
      END IF;
    ELSIF -p_amount > v_open THEN
      RAISE EXCEPTION 'allocation_invalid' USING ERRCODE = 'AB000';
    END IF;
  END IF;

  INSERT INTO customer_account_entries (tenant_id, customer_id, kind, amount, sale_id, return_id, payment_id,
    applies_to_entry_id, due_date, reason, created_by)
  VALUES (v_tenant, p_customer, p_kind, p_amount, p_sale, p_return, p_payment, p_applies_to, p_due_date, p_reason,
    app_user_id())
  RETURNING id INTO v_id;
  v_balance := v_balance + p_amount;
  UPDATE customer_balances b SET account = v_balance, updated_at = now() WHERE b.customer_id = p_customer;
  RETURN QUERY SELECT v_id, v_balance;
END $$
--> statement-breakpoint
-- An allocation settles part of an open debit of the payment's own customer. The customer's balance
-- row is locked first, so allocations and account postings for one customer queue.
CREATE FUNCTION app_guard_allocation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
DECLARE
  v_pay customer_payments%ROWTYPE;
  v_entry customer_account_entries%ROWTYPE;
BEGIN
  SELECT * INTO v_pay FROM customer_payments p WHERE p.id = NEW.payment_id AND p.tenant_id = NEW.tenant_id;
  SELECT * INTO v_entry FROM customer_account_entries e WHERE e.id = NEW.entry_id AND e.tenant_id = NEW.tenant_id;
  IF v_pay.id IS NULL OR v_entry.id IS NULL OR v_pay.status <> 'posted' OR v_entry.customer_id <> v_pay.customer_id
     OR v_entry.amount <= 0 OR v_entry.kind NOT IN ('charge', 'opening', 'adjustment') THEN
    RAISE EXCEPTION 'allocation_invalid' USING ERRCODE = 'AB000';
  END IF;
  INSERT INTO customer_balances (tenant_id, customer_id) VALUES (NEW.tenant_id, v_pay.customer_id)
  ON CONFLICT (customer_id) DO NOTHING;
  PERFORM 1 FROM customer_balances b WHERE b.customer_id = v_pay.customer_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM customer_account_entries e WHERE e.payment_id = NEW.payment_id AND e.kind = 'payment') THEN
    RAISE EXCEPTION 'allocation_invalid' USING ERRCODE = 'AB000', DETAIL = 'payment already posted';
  END IF;
  IF app_account_open(NEW.entry_id) < NEW.amount THEN
    RAISE EXCEPTION 'allocation_invalid' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER customer_payment_allocations_guard BEFORE INSERT ON customer_payment_allocations
FOR EACH ROW EXECUTE FUNCTION app_guard_allocation()
--> statement-breakpoint
-- A collection is voided once; nothing else on it changes.
CREATE FUNCTION app_guard_customer_payment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_void text[] := ARRAY['status', 'voided_at', 'voided_by', 'void_reason'];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'customer payments are never deleted' USING ERRCODE = 'AB000'; END IF;
  IF OLD.status <> 'posted' OR NEW.status <> 'voided' OR NEW.voided_at IS NULL OR NEW.void_reason IS NULL
     OR (to_jsonb(NEW) - v_void) <> (to_jsonb(OLD) - v_void) THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER customer_payments_guard BEFORE UPDATE OR DELETE ON customer_payments
FOR EACH ROW EXECUTE FUNCTION app_guard_customer_payment()
--> statement-breakpoint
-- Customer changes are checked by column: credit terms need customers.credit, the price list needs
-- price_lists.manage (both with wholesale), everything else customers.manage. The code never changes,
-- and a customer who owes money or holds points is not archived. The consent time is kept here.
CREATE FUNCTION app_guard_customer() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_meta text[] := ARRAY['credit_limit', 'payment_terms_days', 'credit_hold', 'price_list_id', 'updated_at',
                         'marketing_opt_in_at'];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'customers are archived, never deleted' USING ERRCODE = 'AB000'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.credit_limit IS NOT NULL OR NEW.credit_hold OR NEW.payment_terms_days <> 0 THEN
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'set credit after creating the customer';
    END IF;
    IF NEW.price_list_id IS NOT NULL AND NOT (app_has_permission('price_lists.manage') AND app_has_feature('wholesale')) THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
    END IF;
    NEW.marketing_opt_in_at := CASE WHEN NEW.marketing_opt_in THEN now() END;
    RETURN NEW;
  END IF;
  IF NEW.code <> OLD.code OR NEW.tenant_id <> OLD.tenant_id THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'code';
  END IF;
  IF (NEW.credit_limit IS DISTINCT FROM OLD.credit_limit OR NEW.payment_terms_days <> OLD.payment_terms_days
      OR NEW.credit_hold <> OLD.credit_hold)
     AND NOT (app_has_permission('customers.credit') AND app_has_feature('wholesale')) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  IF NEW.price_list_id IS DISTINCT FROM OLD.price_list_id
     AND NOT (app_has_permission('price_lists.manage') AND app_has_feature('wholesale')) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  IF (to_jsonb(NEW) - v_meta) <> (to_jsonb(OLD) - v_meta) AND NOT app_has_permission('customers.manage') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  IF NEW.marketing_opt_in IS DISTINCT FROM OLD.marketing_opt_in THEN
    NEW.marketing_opt_in_at := CASE WHEN NEW.marketing_opt_in THEN now() END;
  ELSE
    NEW.marketing_opt_in_at := OLD.marketing_opt_in_at;
  END IF;
  IF NEW.status = 'archived' AND OLD.status <> 'archived' AND EXISTS (
    SELECT 1 FROM customer_balances b WHERE b.customer_id = NEW.id AND (b.account <> 0 OR b.points > 0)) THEN
    RAISE EXCEPTION 'balance_outstanding' USING ERRCODE = 'AB000';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER customers_guard BEFORE INSERT OR UPDATE OR DELETE ON customers
FOR EACH ROW EXECUTE FUNCTION app_guard_customer()
--> statement-breakpoint
CREATE TRIGGER loyalty_transactions_append_only BEFORE UPDATE OR DELETE ON loyalty_transactions
FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER customer_account_entries_append_only BEFORE UPDATE OR DELETE ON customer_account_entries
FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER customer_payment_allocations_append_only BEFORE UPDATE OR DELETE ON customer_payment_allocations
FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER customer_addresses_touch BEFORE UPDATE ON customer_addresses FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER loyalty_settings_touch BEFORE UPDATE ON loyalty_settings FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER price_lists_touch BEFORE UPDATE ON price_lists FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER price_list_items_touch BEFORE UPDATE ON price_list_items FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
-- A sale's customer, if any, must be an active customer of the same tenant when the sale is made.
CREATE FUNCTION app_guard_sale_customer() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.customer_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM customers c WHERE c.id = NEW.customer_id
       AND c.tenant_id = NEW.tenant_id AND c.status = 'active') THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'customer archived';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER sales_customer_guard BEFORE INSERT ON sales FOR EACH ROW EXECUTE FUNCTION app_guard_sale_customer()
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_loyalty_due(uuid), app_post_points(uuid, text, bigint, uuid, uuid, text),
  app_account_open(uuid), app_post_account(uuid, text, bigint, uuid, uuid, uuid, uuid, date, text) TO abos_app
--> statement-breakpoint
GRANT SELECT ON customers, customer_addresses, customer_balances, loyalty_settings, loyalty_transactions,
  price_lists, price_list_items, customer_payments, customer_account_entries, customer_payment_allocations TO abos_app
--> statement-breakpoint
GRANT INSERT, UPDATE ON customers, loyalty_settings, price_lists TO abos_app
--> statement-breakpoint
GRANT INSERT, UPDATE, DELETE ON customer_addresses, price_list_items TO abos_app
--> statement-breakpoint
GRANT INSERT ON customer_payments, customer_payment_allocations TO abos_app
--> statement-breakpoint
GRANT UPDATE (status, voided_at, voided_by, void_reason) ON customer_payments TO abos_app
--> statement-breakpoint
ALTER TABLE customers ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY customers_select ON customers FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY customers_insert ON customers FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_feature('crm') AND (app_has_permission('customers.manage') OR app_has_permission('pos.sell')))
--> statement-breakpoint
CREATE POLICY customers_update ON customers FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_feature('crm') AND (app_has_permission('customers.manage') OR app_has_permission('customers.credit') OR app_has_permission('price_lists.manage'))) WITH CHECK (tenant_id = app_tenant_id() AND app_has_feature('crm') AND (app_has_permission('customers.manage') OR app_has_permission('customers.credit') OR app_has_permission('price_lists.manage')))
--> statement-breakpoint
ALTER TABLE customer_addresses ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY customer_addresses_select ON customer_addresses FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY customer_addresses_insert ON customer_addresses FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('customers.manage', 'crm'))
--> statement-breakpoint
CREATE POLICY customer_addresses_update ON customer_addresses FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('customers.manage', 'crm')) WITH CHECK (tenant_id = app_tenant_id() AND app_can('customers.manage', 'crm'))
--> statement-breakpoint
CREATE POLICY customer_addresses_delete ON customer_addresses FOR DELETE USING (tenant_id = app_tenant_id() AND app_can('customers.manage', 'crm'))
--> statement-breakpoint
ALTER TABLE customer_balances ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY customer_balances_select ON customer_balances FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
ALTER TABLE loyalty_settings ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY loyalty_settings_select ON loyalty_settings FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY loyalty_settings_insert ON loyalty_settings FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('loyalty.manage', 'crm'))
--> statement-breakpoint
CREATE POLICY loyalty_settings_update ON loyalty_settings FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('loyalty.manage', 'crm')) WITH CHECK (tenant_id = app_tenant_id() AND app_can('loyalty.manage', 'crm'))
--> statement-breakpoint
ALTER TABLE loyalty_transactions ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY loyalty_transactions_select ON loyalty_transactions FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
ALTER TABLE price_lists ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY price_lists_select ON price_lists FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY price_lists_insert ON price_lists FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('price_lists.manage', 'wholesale'))
--> statement-breakpoint
CREATE POLICY price_lists_update ON price_lists FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('price_lists.manage', 'wholesale')) WITH CHECK (tenant_id = app_tenant_id() AND app_can('price_lists.manage', 'wholesale'))
--> statement-breakpoint
ALTER TABLE price_list_items ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY price_list_items_select ON price_list_items FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY price_list_items_insert ON price_list_items FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('price_lists.manage', 'wholesale'))
--> statement-breakpoint
CREATE POLICY price_list_items_update ON price_list_items FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('price_lists.manage', 'wholesale')) WITH CHECK (tenant_id = app_tenant_id() AND app_can('price_lists.manage', 'wholesale'))
--> statement-breakpoint
CREATE POLICY price_list_items_delete ON price_list_items FOR DELETE USING (tenant_id = app_tenant_id() AND app_can('price_lists.manage', 'wholesale'))
--> statement-breakpoint
ALTER TABLE customer_payments ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY customer_payments_select ON customer_payments FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY customer_payments_insert ON customer_payments FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('customers.collect', 'wholesale') AND (branch_id IS NULL OR app_branch_visible(branch_id)))
--> statement-breakpoint
CREATE POLICY customer_payments_update ON customer_payments FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('customers.credit', 'wholesale')) WITH CHECK (tenant_id = app_tenant_id() AND app_can('customers.credit', 'wholesale'))
--> statement-breakpoint
ALTER TABLE customer_account_entries ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY customer_account_entries_select ON customer_account_entries FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
ALTER TABLE customer_payment_allocations ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY customer_payment_allocations_select ON customer_payment_allocations FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY customer_payment_allocations_insert ON customer_payment_allocations FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('customers.collect', 'wholesale'))
