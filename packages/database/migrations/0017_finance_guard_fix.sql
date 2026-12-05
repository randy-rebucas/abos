-- The account guard from 0016 was SECURITY DEFINER, so `current_user` inside it was never abos_app and
-- every check after the type was skipped. Guards that tell definer contexts (the seed) from direct
-- application writes run as the invoker (as in 0001 and 0014); what they must see past row security
-- comes from a definer helper.
CREATE FUNCTION app_gl_account_activity(p_account uuid, OUT used boolean, OUT balance bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT count(*) > 0, coalesce(sum(l.debit - l.credit), 0)::bigint
  FROM journal_entry_lines l
  WHERE l.account_id = p_account AND l.tenant_id = app_tenant_id()
$$
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_gl_account_activity(uuid) FROM PUBLIC
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_gl_account_activity(uuid) TO abos_app
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_guard_gl_account() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
SET search_path = public, pg_temp AS $$
DECLARE
  v_used boolean;
  v_balance bigint;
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
  SELECT a.used, a.balance INTO v_used, v_balance FROM app_gl_account_activity(OLD.id) a;
  IF NEW.type <> OLD.type AND v_used THEN
    RAISE EXCEPTION 'account_in_use' USING ERRCODE = 'AB000';
  END IF;
  IF NEW.status = 'archived' AND OLD.status = 'active' THEN
    IF OLD.system_key IS NOT NULL THEN
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'system account';
    END IF;
    IF v_balance <> 0 THEN
      RAISE EXCEPTION 'balance_outstanding' USING ERRCODE = 'AB000';
    END IF;
  END IF;
  RETURN NEW;
END $$
