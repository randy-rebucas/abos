-- Finance: the books (Milestone 5b, ADR-025). Journal entries and their lines are insert-only and
-- written only by app_post_journal() and app_reverse_journal(), which check tenant, membership and
-- permission themselves (SECURITY DEFINER), refuse unbalanced entries, and apply the month lock:
-- a manual entry or a finance document dated in a locked month is refused; an automatic entry from
-- any other document moves to the first open day and keeps its own date in original_date.
-- Every tenant gets the Philippine SME chart of accounts, expense categories and settings when it is
-- created (and existing tenants now).
--> statement-breakpoint
CREATE FUNCTION app_account_type(p_subtype text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_subtype IN ('cash', 'receivable', 'inventory', 'other_current_asset', 'fixed_asset', 'other_asset') THEN 'asset'
    WHEN p_subtype IN ('current_liability', 'long_term_liability') THEN 'liability'
    WHEN p_subtype = 'equity' THEN 'equity'
    WHEN p_subtype IN ('revenue', 'other_income') THEN 'revenue'
    WHEN p_subtype IN ('cogs', 'operating_expense', 'other_expense') THEN 'expense'
  END
$$
--> statement-breakpoint
CREATE FUNCTION app_seed_finance(p_tenant uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO finance_settings (tenant_id) VALUES (p_tenant) ON CONFLICT (tenant_id) DO NOTHING;
  INSERT INTO gl_accounts (tenant_id, code, name, type, subtype, system_key)
  SELECT p_tenant, a.code, a.name, app_account_type(a.subtype), a.subtype, a.system_key
  FROM (VALUES
    ('1000', 'Cash on hand', 'cash', 'cash_on_hand'),
    ('1010', 'Petty cash fund', 'cash', NULL),
    ('1020', 'Cash in bank', 'cash', 'cash_in_bank'),
    ('1030', 'E-wallets (GCash, Maya, QR Ph)', 'cash', 'ewallets'),
    ('1100', 'Card payments receivable', 'receivable', 'card_receivables'),
    ('1110', 'Accounts receivable - customers', 'receivable', 'accounts_receivable'),
    ('1120', 'Advances to employees', 'receivable', NULL),
    ('1200', 'Merchandise inventory', 'inventory', 'inventory'),
    ('1210', 'Inventory in transit', 'inventory', 'inventory_in_transit'),
    ('1300', 'Input VAT', 'other_current_asset', 'input_vat'),
    ('1310', 'Prepaid expenses', 'other_current_asset', NULL),
    ('1320', 'Creditable withholding tax', 'other_current_asset', NULL),
    ('1500', 'Furniture, fixtures and equipment', 'fixed_asset', NULL),
    ('1510', 'Aquarium systems and equipment', 'fixed_asset', NULL),
    ('1520', 'Leasehold improvements', 'fixed_asset', NULL),
    ('1530', 'Vehicles', 'fixed_asset', NULL),
    ('1590', 'Accumulated depreciation', 'fixed_asset', NULL),
    ('1600', 'Security deposits', 'other_asset', NULL),
    ('2000', 'Accounts payable - suppliers', 'current_liability', 'accounts_payable'),
    ('2010', 'Goods received, not invoiced', 'current_liability', 'goods_received_not_invoiced'),
    ('2020', 'Accrued landed costs', 'current_liability', 'accrued_landed_costs'),
    ('2030', 'Bills payable', 'current_liability', 'bills_payable'),
    ('2100', 'Output VAT', 'current_liability', 'output_vat'),
    ('2110', 'VAT payable', 'current_liability', NULL),
    ('2120', 'Expanded withholding tax payable', 'current_liability', NULL),
    ('2130', 'Withholding tax on compensation payable', 'current_liability', NULL),
    ('2140', 'SSS, PhilHealth and Pag-IBIG payable', 'current_liability', NULL),
    ('2200', 'Customer deposits', 'current_liability', NULL),
    ('2210', 'Loyalty points outstanding', 'current_liability', 'loyalty_liability'),
    ('2300', 'Loans payable', 'long_term_liability', NULL),
    ('3000', 'Owner''s capital', 'equity', NULL),
    ('3010', 'Owner''s drawings', 'equity', NULL),
    ('3100', 'Retained earnings', 'equity', 'retained_earnings'),
    ('3200', 'Opening balance equity', 'equity', 'opening_balance_equity'),
    ('4000', 'Sales', 'revenue', 'sales'),
    ('4010', 'Sales returns', 'revenue', 'sales_returns'),
    ('4100', 'Service income', 'revenue', NULL),
    ('4200', 'Other income', 'other_income', 'other_income'),
    ('4210', 'Expired loyalty points', 'other_income', 'loyalty_expired'),
    ('4220', 'Inventory gains', 'other_income', 'inventory_gains'),
    ('5000', 'Cost of sales', 'cogs', 'cost_of_sales'),
    ('5010', 'Purchase price variance', 'cogs', 'purchase_price_variance'),
    ('5020', 'Inventory losses (damage, expiry, shrinkage)', 'cogs', 'inventory_losses'),
    ('6000', 'Salaries and wages', 'operating_expense', NULL),
    ('6010', 'SSS, PhilHealth and Pag-IBIG contributions', 'operating_expense', NULL),
    ('6020', 'Rent', 'operating_expense', NULL),
    ('6030', 'Electricity', 'operating_expense', NULL),
    ('6040', 'Water', 'operating_expense', NULL),
    ('6050', 'Telephone and internet', 'operating_expense', NULL),
    ('6060', 'Store and office supplies', 'operating_expense', NULL),
    ('6070', 'Livestock feed and care', 'operating_expense', NULL),
    ('6080', 'Transportation and delivery', 'operating_expense', NULL),
    ('6090', 'Repairs and maintenance', 'operating_expense', NULL),
    ('6100', 'Advertising and promotion', 'operating_expense', NULL),
    ('6110', 'Professional fees', 'operating_expense', NULL),
    ('6120', 'Taxes and licenses', 'operating_expense', NULL),
    ('6130', 'Bank and payment charges', 'operating_expense', NULL),
    ('6140', 'Insurance', 'operating_expense', NULL),
    ('6150', 'Depreciation', 'operating_expense', NULL),
    ('6160', 'Loyalty programme cost', 'operating_expense', 'loyalty_cost'),
    ('6170', 'Bad debts', 'operating_expense', 'bad_debts'),
    ('6180', 'Cash short and over', 'operating_expense', 'cash_short_over'),
    ('6190', 'Samples and internal use', 'operating_expense', 'samples_internal_use'),
    ('6900', 'Miscellaneous expenses', 'operating_expense', NULL),
    ('7000', 'Interest expense', 'other_expense', NULL)
  ) AS a(code, name, subtype, system_key)
  ON CONFLICT (tenant_id, code) DO NOTHING;
  INSERT INTO expense_categories (tenant_id, name, account_id)
  SELECT p_tenant, c.name, g.id
  FROM (VALUES
    ('Salaries and wages', '6000'), ('Government contributions', '6010'), ('Rent', '6020'),
    ('Electricity', '6030'), ('Water', '6040'), ('Telephone and internet', '6050'), ('Supplies', '6060'),
    ('Livestock feed and care', '6070'), ('Transportation and delivery', '6080'),
    ('Repairs and maintenance', '6090'), ('Advertising', '6100'), ('Professional fees', '6110'),
    ('Taxes and licenses', '6120'), ('Bank charges', '6130'), ('Insurance', '6140'),
    ('Miscellaneous', '6900')
  ) AS c(name, code)
  JOIN gl_accounts g ON g.tenant_id = p_tenant AND g.code = c.code
  ON CONFLICT (tenant_id, name) DO NOTHING;
END $$
--> statement-breakpoint
CREATE FUNCTION app_seed_finance_trigger() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM app_seed_finance(NEW.id);
  RETURN NULL;
END $$
--> statement-breakpoint
CREATE TRIGGER tenants_seed_finance AFTER INSERT ON tenants FOR EACH ROW EXECUTE FUNCTION app_seed_finance_trigger()
--> statement-breakpoint
SELECT app_seed_finance(id) FROM tenants
--> statement-breakpoint
-- The last day of the tenant's last locked month, or null.
CREATE FUNCTION app_finance_lock() RETURNS date LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT s.locked_through FROM finance_settings s WHERE s.tenant_id = app_tenant_id()
$$
--> statement-breakpoint
-- The single writer of the journal. p is
--   { sourceType, sourceId, event, date, memo, strict, reverses,
--     lines: [{ key | accountId, debit, credit, branchId, customerId, supplierId, memo }] }.
-- Zero lines are dropped; an entry with no lines left is not written (null is returned). Manual
-- entries need journals.post (and the finance feature) and are always strict; expense and supplier
-- payment entries need their own permission; other sources are posted by whoever records the
-- document. Strict entries refuse a locked date; others move to the day after the lock.
CREATE FUNCTION app_post_journal(p jsonb) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER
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
      'stock_transfer', 'goods_receipt', 'purchase_return', 'supplier_invoice', 'supplier_payment', 'expense') THEN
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
-- The entry a document posted for an event, for callers that cannot read journals.
CREATE FUNCTION app_journal_id(p_type text, p_source uuid, p_event text) RETURNS uuid LANGUAGE sql STABLE
SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT e.id FROM journal_entries e
  WHERE e.tenant_id = app_tenant_id() AND app_membership_id() IS NOT NULL
    AND e.source_type = p_type AND e.source_id = p_source AND e.source_event = p_event
$$
--> statement-breakpoint
-- Reverses one entry exactly (debits and credits swapped) as a new entry with its own source. A
-- manual reversal needs journals.post and an open date; an entry is reversed at most once.
CREATE FUNCTION app_reverse_journal(
  p_entry uuid, p_type text, p_source uuid, p_event text, p_date date, p_memo text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := app_tenant_id();
  v_lines jsonb;
BEGIN
  IF v_tenant IS NULL OR app_membership_id() IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM journal_entries e WHERE e.id = p_entry AND e.tenant_id = v_tenant) THEN
    RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000';
  END IF;
  IF EXISTS (SELECT 1 FROM journal_entries e WHERE e.reverses_entry_id = p_entry) THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'already reversed';
  END IF;
  SELECT jsonb_agg(jsonb_build_object('accountId', l.account_id, 'debit', l.credit, 'credit', l.debit,
           'branchId', l.branch_id, 'customerId', l.customer_id, 'supplierId', l.supplier_id, 'memo', l.memo)
           ORDER BY l.line_no)
  INTO v_lines FROM journal_entry_lines l WHERE l.entry_id = p_entry;
  RETURN app_post_journal(jsonb_build_object('sourceType', p_type, 'sourceId', p_source, 'event', p_event,
    'date', p_date, 'memo', p_memo, 'reverses', p_entry, 'strict', p_type = 'manual', 'lines', v_lines));
END $$
--> statement-breakpoint
-- What is still owed on a supplier invoice: its total less allocations from posted payments.
CREATE FUNCTION app_supplier_invoice_open(p_invoice uuid) RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN i.status = 'recorded' THEN i.total - coalesce((
    SELECT sum(a.amount) FROM supplier_payment_allocations a JOIN supplier_payments p ON p.id = a.payment_id
    WHERE a.invoice_id = i.id AND p.status = 'posted'), 0) ELSE 0 END::bigint
  FROM supplier_invoices i WHERE i.id = p_invoice AND i.tenant_id = app_tenant_id()
$$
--> statement-breakpoint
-- What a supplier still owes back for a return. Goods returned before they were invoiced are taken
-- off the receipt instead (they never become a credit).
CREATE FUNCTION app_supplier_credit_open(p_return uuid) RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN r.supplier_invoice_id IS NULL THEN 0 ELSE r.credit_total - coalesce((
    SELECT sum(c.amount) FROM supplier_payment_credits c JOIN supplier_payments p ON p.id = c.payment_id
    WHERE c.return_id = r.id AND p.status = 'posted'), 0) END::bigint
  FROM purchase_returns r WHERE r.id = p_return AND r.tenant_id = app_tenant_id()
$$
--> statement-breakpoint
-- Accounts: the type follows the subtype; system keys are set only by the seed and never change;
-- a system account is never archived; an account with lines keeps its type; an account is archived
-- only at a zero balance; accounts are never deleted.
CREATE FUNCTION app_guard_gl_account() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'accounts are archived, never deleted' USING ERRCODE = 'AB000'; END IF;
  NEW.type := app_account_type(NEW.subtype);
  IF current_user <> 'abos_app' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.system_key IS NOT NULL THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.system_key IS DISTINCT FROM OLD.system_key OR NEW.tenant_id <> OLD.tenant_id OR NEW.id <> OLD.id THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  IF NEW.type <> OLD.type AND EXISTS (SELECT 1 FROM journal_entry_lines l WHERE l.account_id = OLD.id) THEN
    RAISE EXCEPTION 'account_in_use' USING ERRCODE = 'AB000';
  END IF;
  IF NEW.status = 'archived' AND OLD.status = 'active' THEN
    IF OLD.system_key IS NOT NULL THEN
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'system account';
    END IF;
    IF coalesce((SELECT sum(l.debit - l.credit) FROM journal_entry_lines l WHERE l.account_id = OLD.id), 0) <> 0 THEN
      RAISE EXCEPTION 'balance_outstanding' USING ERRCODE = 'AB000';
    END IF;
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER gl_accounts_guard BEFORE INSERT OR UPDATE OR DELETE ON gl_accounts
FOR EACH ROW EXECUTE FUNCTION app_guard_gl_account()
--> statement-breakpoint
-- Expense categories post to an active expense account.
CREATE FUNCTION app_guard_expense_category() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'categories are archived, never deleted' USING ERRCODE = 'AB000'; END IF;
  IF NOT EXISTS (SELECT 1 FROM gl_accounts g WHERE g.id = NEW.account_id AND g.tenant_id = NEW.tenant_id
                 AND g.type = 'expense' AND g.status = 'active') THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'expense account';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER expense_categories_guard BEFORE INSERT OR UPDATE OR DELETE ON expense_categories
FOR EACH ROW EXECUTE FUNCTION app_guard_expense_category()
--> statement-breakpoint
-- The lock needs periods.lock and must be a month end (a CHECK); the fiscal year needs accounts.manage.
CREATE FUNCTION app_guard_finance_settings() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'finance settings are never deleted' USING ERRCODE = 'AB000'; END IF;
  IF current_user <> 'abos_app' THEN RETURN NEW; END IF;
  IF NEW.locked_through IS DISTINCT FROM OLD.locked_through AND NOT app_has_permission('periods.lock') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  IF NEW.fiscal_year_start_month <> OLD.fiscal_year_start_month AND NOT app_has_permission('accounts.manage') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER finance_settings_guard BEFORE UPDATE OR DELETE ON finance_settings
FOR EACH ROW EXECUTE FUNCTION app_guard_finance_settings()
--> statement-breakpoint
-- Expenses: the account comes from the category; money is paid from an active cash account; the
-- expense and payment dates are in open months. An expense changes once to paid and once to voided;
-- the receipt photo may change while it is not voided; nothing else changes. Never deleted.
CREATE FUNCTION app_guard_expense() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
DECLARE
  v_lock date;
  v_paid_from uuid;
  v_pay text[] := ARRAY['status', 'paid_on', 'paid_from_account_id', 'paid_by', 'updated_at'];
  v_void text[] := ARRAY['status', 'void_reason', 'voided_at', 'voided_by', 'updated_at'];
  v_receipt text[] := ARRAY['receipt_key', 'receipt_content_type', 'updated_at'];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'expenses are voided, never deleted' USING ERRCODE = 'AB000'; END IF;
  v_lock := (SELECT s.locked_through FROM finance_settings s WHERE s.tenant_id = NEW.tenant_id);
  IF TG_OP = 'UPDATE' THEN v_paid_from := OLD.paid_from_account_id; END IF;
  IF NEW.paid_from_account_id IS NOT NULL AND NEW.paid_from_account_id IS DISTINCT FROM v_paid_from AND NOT EXISTS (
       SELECT 1 FROM gl_accounts g WHERE g.id = NEW.paid_from_account_id AND g.tenant_id = NEW.tenant_id
         AND g.subtype = 'cash' AND g.status = 'active') THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'paid from a cash account';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT c.account_id INTO NEW.account_id FROM expense_categories c
    WHERE c.id = NEW.category_id AND c.tenant_id = NEW.tenant_id AND c.status = 'active';
    IF NEW.account_id IS NULL THEN
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'expense category';
    END IF;
    IF NEW.status NOT IN ('unpaid', 'paid') OR (NEW.status = 'paid') <> (NEW.paid_on IS NOT NULL) THEN
      RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000';
    END IF;
    IF v_lock IS NOT NULL AND (NEW.expense_date <= v_lock OR NEW.paid_on <= v_lock) THEN
      RAISE EXCEPTION 'period_locked' USING ERRCODE = 'AB000';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'voided' THEN RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000'; END IF;
  IF NEW.status = OLD.status THEN
    IF (to_jsonb(NEW) - v_receipt) <> (to_jsonb(OLD) - v_receipt) THEN
      RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000';
    END IF;
  ELSIF OLD.status = 'unpaid' AND NEW.status = 'paid' THEN
    IF NEW.paid_on IS NULL OR (to_jsonb(NEW) - v_pay) <> (to_jsonb(OLD) - v_pay) THEN
      RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000';
    END IF;
    IF v_lock IS NOT NULL AND NEW.paid_on <= v_lock THEN
      RAISE EXCEPTION 'period_locked' USING ERRCODE = 'AB000';
    END IF;
  ELSIF NEW.status = 'voided' THEN
    IF NEW.voided_at IS NULL OR NEW.void_reason IS NULL OR (to_jsonb(NEW) - v_void) <> (to_jsonb(OLD) - v_void) THEN
      RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000';
    END IF;
  ELSE
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER expenses_guard BEFORE INSERT OR UPDATE OR DELETE ON expenses
FOR EACH ROW EXECUTE FUNCTION app_guard_expense()
--> statement-breakpoint
-- Supplier payments: paid from an active cash account in an open month; voided once.
CREATE FUNCTION app_guard_supplier_payment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
DECLARE
  v_void text[] := ARRAY['status', 'voided_at', 'voided_by', 'void_reason'];
  v_lock date;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'supplier payments are never deleted' USING ERRCODE = 'AB000'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'posted' THEN RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000'; END IF;
    IF NEW.paid_from_account_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM gl_accounts g WHERE g.id = NEW.paid_from_account_id AND g.tenant_id = NEW.tenant_id
           AND g.subtype = 'cash' AND g.status = 'active') THEN
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'paid from a cash account';
    END IF;
    v_lock := (SELECT s.locked_through FROM finance_settings s WHERE s.tenant_id = NEW.tenant_id);
    IF v_lock IS NOT NULL AND NEW.paid_on <= v_lock THEN
      RAISE EXCEPTION 'period_locked' USING ERRCODE = 'AB000';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'posted' OR NEW.status <> 'voided' OR NEW.voided_at IS NULL OR NEW.void_reason IS NULL
     OR (to_jsonb(NEW) - v_void) <> (to_jsonb(OLD) - v_void) THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER supplier_payments_guard BEFORE INSERT OR UPDATE OR DELETE ON supplier_payments
FOR EACH ROW EXECUTE FUNCTION app_guard_supplier_payment()
--> statement-breakpoint
-- An allocation pays a recorded invoice of the payment's supplier, never more than is open on it;
-- the invoice row is locked so two payments cannot both settle the same amount.
CREATE FUNCTION app_guard_supplier_allocation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
DECLARE
  v_pay supplier_payments%ROWTYPE;
  v_inv supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_pay FROM supplier_payments p WHERE p.id = NEW.payment_id AND p.tenant_id = NEW.tenant_id;
  SELECT * INTO v_inv FROM supplier_invoices i WHERE i.id = NEW.invoice_id AND i.tenant_id = NEW.tenant_id FOR UPDATE;
  IF v_pay.id IS NULL OR v_inv.id IS NULL OR v_pay.status <> 'posted' OR v_inv.status <> 'recorded'
     OR v_inv.supplier_id <> v_pay.supplier_id OR app_supplier_invoice_open(NEW.invoice_id) < NEW.amount THEN
    RAISE EXCEPTION 'allocation_invalid' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER supplier_payment_allocations_guard BEFORE INSERT ON supplier_payment_allocations
FOR EACH ROW EXECUTE FUNCTION app_guard_supplier_allocation()
--> statement-breakpoint
CREATE FUNCTION app_guard_supplier_credit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
DECLARE
  v_pay supplier_payments%ROWTYPE;
  v_ret purchase_returns%ROWTYPE;
BEGIN
  SELECT * INTO v_pay FROM supplier_payments p WHERE p.id = NEW.payment_id AND p.tenant_id = NEW.tenant_id;
  SELECT * INTO v_ret FROM purchase_returns r WHERE r.id = NEW.return_id AND r.tenant_id = NEW.tenant_id FOR UPDATE;
  IF v_pay.id IS NULL OR v_ret.id IS NULL OR v_pay.status <> 'posted' OR v_ret.supplier_id <> v_pay.supplier_id
     OR app_supplier_credit_open(NEW.return_id) < NEW.amount THEN
    RAISE EXCEPTION 'allocation_invalid' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER supplier_payment_credits_guard BEFORE INSERT ON supplier_payment_credits
FOR EACH ROW EXECUTE FUNCTION app_guard_supplier_credit()
--> statement-breakpoint
-- A supplier invoice with payments against it is not voided.
CREATE FUNCTION app_guard_supplier_invoice_paid() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.status = 'recorded' AND NEW.status <> 'recorded' AND EXISTS (
       SELECT 1 FROM supplier_payment_allocations a JOIN supplier_payments p ON p.id = a.payment_id
       WHERE a.invoice_id = OLD.id AND p.status = 'posted') THEN
    RAISE EXCEPTION 'invoice_has_payments' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER supplier_invoices_paid_guard BEFORE UPDATE ON supplier_invoices
FOR EACH ROW EXECUTE FUNCTION app_guard_supplier_invoice_paid()
--> statement-breakpoint
-- A purchase return records the invoice its goods were on at the time (ADR-025).
CREATE FUNCTION app_purchase_return_invoice() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
BEGIN
  SELECT r.invoice_id INTO NEW.supplier_invoice_id FROM goods_receipts r
  WHERE r.id = NEW.goods_receipt_id AND r.tenant_id = NEW.tenant_id;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER purchase_returns_invoice BEFORE INSERT ON purchase_returns
FOR EACH ROW EXECUTE FUNCTION app_purchase_return_invoice()
--> statement-breakpoint
CREATE TRIGGER journal_entries_append_only BEFORE UPDATE OR DELETE ON journal_entries
FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER journal_entry_lines_append_only BEFORE UPDATE OR DELETE ON journal_entry_lines
FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER supplier_payment_allocations_append_only BEFORE UPDATE OR DELETE ON supplier_payment_allocations
FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER supplier_payment_credits_append_only BEFORE UPDATE OR DELETE ON supplier_payment_credits
FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER gl_accounts_touch BEFORE UPDATE ON gl_accounts FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER expense_categories_touch BEFORE UPDATE ON expense_categories
FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER expenses_touch BEFORE UPDATE ON expenses FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER finance_settings_touch BEFORE UPDATE ON finance_settings
FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_seed_finance(uuid) FROM PUBLIC
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_account_type(text), app_finance_lock(), app_post_journal(jsonb),
  app_journal_id(text, uuid, text), app_reverse_journal(uuid, text, uuid, text, date, text),
  app_supplier_invoice_open(uuid), app_supplier_credit_open(uuid) TO abos_app
--> statement-breakpoint
GRANT SELECT ON finance_settings, gl_accounts, journal_entries, journal_entry_lines, expense_categories, expenses,
  supplier_payments, supplier_payment_allocations, supplier_payment_credits TO abos_app
--> statement-breakpoint
GRANT UPDATE (locked_through, fiscal_year_start_month, updated_by) ON finance_settings TO abos_app
--> statement-breakpoint
GRANT INSERT, UPDATE ON gl_accounts, expense_categories TO abos_app
--> statement-breakpoint
GRANT INSERT ON expenses, supplier_payments, supplier_payment_allocations, supplier_payment_credits TO abos_app
--> statement-breakpoint
GRANT UPDATE (status, paid_on, paid_from_account_id, paid_by, receipt_key, receipt_content_type, void_reason,
  voided_at, voided_by) ON expenses TO abos_app
--> statement-breakpoint
GRANT UPDATE (status, voided_at, voided_by, void_reason) ON supplier_payments TO abos_app
--> statement-breakpoint
ALTER TABLE finance_settings ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY finance_settings_select ON finance_settings FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY finance_settings_update ON finance_settings FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_feature('finance') AND (app_has_permission('accounts.manage') OR app_has_permission('periods.lock'))) WITH CHECK (tenant_id = app_tenant_id() AND app_has_feature('finance') AND (app_has_permission('accounts.manage') OR app_has_permission('periods.lock')))
--> statement-breakpoint
ALTER TABLE gl_accounts ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY gl_accounts_select ON gl_accounts FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY gl_accounts_insert ON gl_accounts FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('accounts.manage', 'finance'))
--> statement-breakpoint
CREATE POLICY gl_accounts_update ON gl_accounts FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('accounts.manage', 'finance')) WITH CHECK (tenant_id = app_tenant_id() AND app_can('accounts.manage', 'finance'))
--> statement-breakpoint
ALTER TABLE journal_entries ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY journal_entries_select ON journal_entries FOR SELECT USING (tenant_id = app_tenant_id() AND app_has_permission('finance.read'))
--> statement-breakpoint
ALTER TABLE journal_entry_lines ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY journal_entry_lines_select ON journal_entry_lines FOR SELECT USING (tenant_id = app_tenant_id() AND app_has_permission('finance.read'))
--> statement-breakpoint
ALTER TABLE expense_categories ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY expense_categories_select ON expense_categories FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY expense_categories_insert ON expense_categories FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('accounts.manage', 'finance'))
--> statement-breakpoint
CREATE POLICY expense_categories_update ON expense_categories FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('accounts.manage', 'finance')) WITH CHECK (tenant_id = app_tenant_id() AND app_can('accounts.manage', 'finance'))
--> statement-breakpoint
ALTER TABLE expenses ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY expenses_select ON expenses FOR SELECT USING (tenant_id = app_tenant_id() AND (app_has_permission('finance.read') OR app_has_permission('expenses.manage')))
--> statement-breakpoint
CREATE POLICY expenses_insert ON expenses FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('expenses.manage', 'finance') AND (branch_id IS NULL OR app_branch_visible(branch_id)))
--> statement-breakpoint
CREATE POLICY expenses_update ON expenses FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('expenses.manage', 'finance')) WITH CHECK (tenant_id = app_tenant_id() AND app_can('expenses.manage', 'finance'))
--> statement-breakpoint
ALTER TABLE supplier_payments ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY supplier_payments_select ON supplier_payments FOR SELECT USING (tenant_id = app_tenant_id() AND (app_has_permission('finance.read') OR app_has_permission('payables.pay') OR app_has_permission('procurement.read')))
--> statement-breakpoint
CREATE POLICY supplier_payments_insert ON supplier_payments FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('payables.pay', 'finance'))
--> statement-breakpoint
CREATE POLICY supplier_payments_update ON supplier_payments FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('payables.pay', 'finance')) WITH CHECK (tenant_id = app_tenant_id() AND app_can('payables.pay', 'finance'))
--> statement-breakpoint
ALTER TABLE supplier_payment_allocations ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY supplier_payment_allocations_select ON supplier_payment_allocations FOR SELECT USING (tenant_id = app_tenant_id() AND (app_has_permission('finance.read') OR app_has_permission('payables.pay') OR app_has_permission('procurement.read')))
--> statement-breakpoint
CREATE POLICY supplier_payment_allocations_insert ON supplier_payment_allocations FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('payables.pay', 'finance'))
--> statement-breakpoint
ALTER TABLE supplier_payment_credits ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY supplier_payment_credits_select ON supplier_payment_credits FOR SELECT USING (tenant_id = app_tenant_id() AND (app_has_permission('finance.read') OR app_has_permission('payables.pay') OR app_has_permission('procurement.read')))
--> statement-breakpoint
CREATE POLICY supplier_payment_credits_insert ON supplier_payment_credits FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('payables.pay', 'finance'))
