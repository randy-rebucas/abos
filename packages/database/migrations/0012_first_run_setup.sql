-- First-run setup: the first super admin (platform_admin) of a new installation. Setup stays open
-- until a platform admin with a confirmed email exists; an earlier attempt whose email was never
-- confirmed is replaced. The API also checks a one-time setup code before calling these.
CREATE FUNCTION app_setup_needed() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT NOT EXISTS (SELECT 1 FROM platform_staff s JOIN users u ON u.id = s.user_id
                     WHERE s.role = 'platform_admin' AND u.status = 'active' AND u.email_verified_at IS NOT NULL)
$$;
--> statement-breakpoint
CREATE FUNCTION app_setup_platform_admin(p_user uuid, p_ip text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
DECLARE
  v_old uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('abos.first_run_setup', 0));
  IF NOT app_setup_needed() THEN
    RAISE EXCEPTION 'setup_complete' USING ERRCODE = 'AB000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = p_user AND status = 'active' AND email_verified_at IS NULL) THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'setup account';
  END IF;
  FOR v_old IN
    DELETE FROM platform_staff s USING users u
    WHERE u.id = s.user_id AND s.role = 'platform_admin' AND u.email_verified_at IS NULL
    RETURNING s.user_id
  LOOP
    INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, metadata, ip)
    VALUES (NULL, p_user, 'platform.staff_revoked', 'user', v_old,
            jsonb_build_object('role', 'platform_admin', 'via', 'setup', 'reason', 'email never confirmed'), p_ip);
  END LOOP;
  INSERT INTO platform_staff (user_id, role) VALUES (p_user, 'platform_admin');
  INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, metadata, ip)
  VALUES (NULL, p_user, 'platform.setup_completed', 'user', p_user,
          jsonb_build_object('role', 'platform_admin', 'via', 'setup'), p_ip);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_setup_needed(), app_setup_platform_admin(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_setup_needed(), app_setup_platform_admin(uuid, text) TO abos_app;
