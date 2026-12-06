-- Milestone 12b (ADR-042, D-12): equipment control. Outputs with safety limits, commands that wait for the
-- device's acknowledgment, schedules sent as versioned configuration, the leak → pumps off rule, and
-- firmware approvals. Every command is created by app_device_command_insert, which checks the safety
-- limits for people and automation alike; the application role cannot write device_commands directly.

-- Guards -----------------------------------------------------------------------------------------------

-- An output keeps its device, key and kind; removed is final.
CREATE FUNCTION app_guard_device_output() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.status = 'removed' THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'the output is removed';
  END IF;
  IF NEW.device_id <> OLD.device_id OR NEW.key <> OLD.key OR NEW.kind <> OLD.kind THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'device, key and kind cannot change';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER device_outputs_guard BEFORE UPDATE ON device_outputs FOR EACH ROW EXECUTE FUNCTION app_guard_device_output();
--> statement-breakpoint
-- A command keeps what was asked; its status only moves forward:
-- pending → sent | expired; sent → acknowledged | rejected | failed.
CREATE FUNCTION app_guard_device_command() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.kind <> OLD.kind OR NEW.params <> OLD.params OR NEW.device_id <> OLD.device_id
     OR NEW.output_id IS DISTINCT FROM OLD.output_id OR NEW.source <> OLD.source
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'a command cannot be changed';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'pending' AND NEW.status IN ('sent', 'expired'))
    OR (OLD.status = 'sent' AND NEW.status IN ('acknowledged', 'rejected', 'failed'))) THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER device_commands_guard BEFORE UPDATE ON device_commands FOR EACH ROW EXECUTE FUNCTION app_guard_device_command();
--> statement-breakpoint
CREATE TRIGGER device_commands_no_delete BEFORE DELETE ON device_commands FOR EACH ROW EXECUTE FUNCTION app_guard_append_only();
--> statement-breakpoint
CREATE TRIGGER device_configs_append_only BEFORE UPDATE OR DELETE ON device_configs
FOR EACH ROW EXECUTE FUNCTION app_guard_append_only();
--> statement-breakpoint
CREATE TRIGGER device_firmware_append_only BEFORE UPDATE OR DELETE ON device_firmware
FOR EACH ROW EXECUTE FUNCTION app_guard_append_only();
--> statement-breakpoint

-- Helpers ------------------------------------------------------------------------------------------------

-- The time zone a device's local day is counted in: its tank's branch, else the business.
CREATE FUNCTION app_device_timezone(p_device uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(
    (SELECT b.timezone FROM devices d JOIN tanks t ON t.id = d.tank_id JOIN warehouses w ON w.id = t.warehouse_id
       JOIN branches b ON b.id = w.branch_id WHERE d.id = p_device),
    (SELECT tn.timezone FROM devices d JOIN tenants tn ON tn.id = d.tenant_id WHERE d.id = p_device))
$$;
--> statement-breakpoint
-- Portions a feeder output was sent today (local date), counting commands not refused or lost.
CREATE FUNCTION app_feeder_portions_today(p_output uuid) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(sum((c.params->>'portions')::int), 0)::int FROM device_commands c
  WHERE c.output_id = p_output AND c.kind = 'feeder.dispense' AND c.status IN ('pending', 'sent', 'acknowledged')
    AND (c.created_at AT TIME ZONE app_device_timezone(c.device_id))::date
      = (now() AT TIME ZONE app_device_timezone(c.device_id))::date
$$;
--> statement-breakpoint
-- Portions per day the device's latest schedule gives a feeder output.
CREATE FUNCTION app_feeder_portions_scheduled(p_output uuid) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce((
    SELECT sum((f->>'portions')::int) FROM (
      SELECT dc.schedules FROM device_configs dc JOIN device_outputs o ON o.device_id = dc.device_id
      WHERE o.id = p_output ORDER BY dc.version DESC LIMIT 1) latest,
      jsonb_array_elements(latest.schedules->'feedings') f
    WHERE (f->>'outputId')::uuid = p_output), 0)::int
$$;
--> statement-breakpoint
-- Who hears about a device problem at a branch: owners, and members with iot.alerts.manage who see it.
CREATE FUNCTION app_iot_recipients(p_tenant uuid, p_branch uuid) RETURNS TABLE (email text, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT u.email, u.name FROM memberships m JOIN users u ON u.id = m.user_id
  WHERE m.tenant_id = p_tenant AND m.status = 'active' AND u.email_verified_at IS NOT NULL
    AND (m.is_owner OR EXISTS (SELECT 1 FROM membership_roles mr JOIN role_permissions rp ON rp.role_id = mr.role_id
                               WHERE mr.membership_id = m.id AND rp.permission_key = 'iot.alerts.manage'))
    AND (p_branch IS NULL OR m.is_owner OR m.all_branches
         OR EXISTS (SELECT 1 FROM membership_branches mb WHERE mb.membership_id = m.id AND mb.branch_id = p_branch))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_iot_recipients(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint

-- Commands ----------------------------------------------------------------------------------------------

-- Creates a command after checking the device, the output and its safety limits (spec §12). Internal:
-- people go through app_device_command and app_device_config_save, automation through the leak rule.
-- A person's command to an output under manual override is refused; an automatic switch-off is still
-- sent (the device's local switch decides). A newer command for the same output replaces one not yet sent.
CREATE FUNCTION app_device_command_insert(p_device uuid, p_output uuid, p_kind text, p_params jsonb,
  p_source text, p_rule uuid, p_alert uuid, p_user uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid;
  v_o device_outputs%ROWTYPE;
  v_id uuid;
  v_n int;
  v_last timestamptz;
  v_expires interval;
BEGIN
  v_tenant := app_device_live(p_device);
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'device_offline' USING ERRCODE = 'AB000'; END IF;
  IF p_kind = 'config.apply' THEN
    IF p_output IS NOT NULL THEN RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000'; END IF;
    v_expires := interval '24 hours';
  ELSE
    SELECT * INTO v_o FROM device_outputs WHERE id = p_output AND device_id = p_device AND status = 'active';
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'output'; END IF;
    IF (p_kind = 'light.set' AND v_o.kind <> 'light') OR (p_kind = 'feeder.dispense' AND v_o.kind <> 'feeder')
       OR (p_kind = 'pump.set' AND v_o.kind <> 'pump') THEN
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'the command does not fit the output';
    END IF;
    IF v_o.override AND p_source = 'person' THEN
      RAISE EXCEPTION 'output_overridden' USING ERRCODE = 'AB000';
    END IF;
    v_expires := CASE WHEN p_source = 'automation' THEN interval '10 minutes' ELSE interval '2 minutes' END;

    IF p_kind = 'light.set' THEN
      IF jsonb_typeof(p_params->'on') <> 'boolean' THEN
        RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000';
      END IF;
      IF p_params ? 'brightness' THEN
        IF NOT (p_params->>'on')::boolean THEN
          RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'brightness only when switching on';
        END IF;
        IF (p_params->>'brightness')::int NOT BETWEEN 1 AND v_o.max_brightness THEN
          RAISE EXCEPTION 'safety_limit' USING ERRCODE = 'AB000',
            DETAIL = format('brightness at most %s%%', v_o.max_brightness);
        END IF;
      END IF;
    ELSIF p_kind = 'feeder.dispense' THEN
      v_n := (p_params->>'portions')::int;
      IF v_n IS NULL OR v_n < 1 OR v_n > v_o.max_portions THEN
        RAISE EXCEPTION 'safety_limit' USING ERRCODE = 'AB000',
          DETAIL = format('at most %s portions at a time', v_o.max_portions);
      END IF;
      -- Serialize feedings of one output so two requests cannot both pass the daily check.
      PERFORM 1 FROM device_outputs WHERE id = v_o.id FOR UPDATE;
      IF app_feeder_portions_today(v_o.id) + app_feeder_portions_scheduled(v_o.id) + v_n > v_o.daily_portions THEN
        RAISE EXCEPTION 'safety_limit' USING ERRCODE = 'AB000',
          DETAIL = format('at most %s portions a day, scheduled feedings included', v_o.daily_portions);
      END IF;
    ELSIF p_kind = 'pump.set' THEN
      IF jsonb_typeof(p_params->'on') <> 'boolean' THEN
        RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000';
      END IF;
      -- Switching a pump off for safety is never held back; a person waits out the minimum interval.
      IF p_source = 'person' THEN
        PERFORM 1 FROM device_outputs WHERE id = v_o.id FOR UPDATE;
        SELECT max(coalesce(c.finished_at, c.sent_at, c.created_at)) INTO v_last FROM device_commands c
        WHERE c.output_id = v_o.id AND c.kind = 'pump.set' AND c.status IN ('sent', 'acknowledged');
        IF v_last IS NOT NULL AND v_last > now() - make_interval(secs => v_o.min_switch_seconds) THEN
          RAISE EXCEPTION 'safety_limit' USING ERRCODE = 'AB000',
            DETAIL = format('wait %s seconds between pump switches',
              ceil(extract(epoch FROM v_last + make_interval(secs => v_o.min_switch_seconds) - now())));
        END IF;
      ELSIF (p_params->>'on')::boolean THEN
        RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000', DETAIL = 'automation only switches pumps off';
      END IF;
    ELSE
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000';
    END IF;
  END IF;

  -- The newest wins: an older command for the same output (or an older schedule) not yet sent expires.
  UPDATE device_commands SET status = 'expired', reason = 'superseded', finished_at = now()
  WHERE device_id = p_device AND status = 'pending'
    AND ((p_output IS NOT NULL AND output_id = p_output) OR (p_output IS NULL AND kind = 'config.apply'));

  INSERT INTO device_commands (tenant_id, device_id, output_id, kind, params, source, rule_id, alert_id,
    requested_by, expires_at)
  VALUES (v_tenant, p_device, p_output, p_kind, p_params, p_source, p_rule, p_alert, p_user, now() + v_expires)
  RETURNING id INTO v_id;
  INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (v_tenant, p_user, 'device_command.created', 'device_command', v_id,
    jsonb_build_object('deviceId', p_device, 'outputId', p_output, 'kind', p_kind, 'params', p_params,
      'source', p_source, 'alertId', p_alert));
  PERFORM pg_notify('device_commands', p_device::text);
  RETURN v_id;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_device_command_insert(uuid, uuid, text, jsonb, text, uuid, uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
-- A person's command (POST /devices/:id/commands), with iot.command.send in the device's business.
CREATE FUNCTION app_device_command(p_device uuid, p_output uuid, p_kind text, p_params jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF app_user_id() IS NULL OR NOT app_can('iot.command.send', 'iot')
     OR NOT EXISTS (SELECT 1 FROM devices d WHERE d.id = p_device AND d.tenant_id = app_tenant_id()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  IF p_kind = 'config.apply' THEN RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000'; END IF;
  RETURN app_device_command_insert(p_device, p_output, p_kind, p_params, 'person', NULL, NULL, app_user_id());
END $$;
--> statement-breakpoint
-- Saves a new schedule version and sends it to the device (PUT /devices/:id/config). Lights must be light
-- outputs within their brightness; feedings feeder outputs within portions per feeding, and each
-- feeder's day (schedule plus today's manual feedings) within its daily portions.
CREATE FUNCTION app_device_config_save(p_device uuid, p_lights jsonb, p_feedings jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := app_tenant_id();
  v_version int;
  v_tz text;
  v_lights jsonb := '[]'::jsonb;
  v_feedings jsonb := '[]'::jsonb;
  v_x jsonb;
  v_o device_outputs%ROWTYPE;
  v_config uuid;
  v_command uuid;
  v_f record;
BEGIN
  IF app_user_id() IS NULL OR NOT app_can('iot.command.send', 'iot')
     OR NOT EXISTS (SELECT 1 FROM devices d WHERE d.id = p_device AND d.tenant_id = v_tenant) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  IF app_device_live(p_device) IS NULL THEN RAISE EXCEPTION 'device_offline' USING ERRCODE = 'AB000'; END IF;
  PERFORM 1 FROM devices WHERE id = p_device FOR UPDATE;

  FOR v_x IN SELECT * FROM jsonb_array_elements(coalesce(p_lights, '[]'::jsonb)) LOOP
    SELECT * INTO v_o FROM device_outputs
    WHERE id = (v_x->>'outputId')::uuid AND device_id = p_device AND status = 'active' AND kind = 'light';
    IF NOT FOUND THEN RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'a light schedule names no light of this device'; END IF;
    IF (v_x->>'brightness')::int NOT BETWEEN 1 AND v_o.max_brightness THEN
      RAISE EXCEPTION 'safety_limit' USING ERRCODE = 'AB000',
        DETAIL = format('%s: brightness at most %s%%', v_o.name, v_o.max_brightness);
    END IF;
    v_lights := v_lights || jsonb_build_object('outputId', v_o.id, 'output', v_o.key, 'on', v_x->>'on',
      'off', v_x->>'off', 'brightness', (v_x->>'brightness')::int);
  END LOOP;
  FOR v_x IN SELECT * FROM jsonb_array_elements(coalesce(p_feedings, '[]'::jsonb)) LOOP
    SELECT * INTO v_o FROM device_outputs
    WHERE id = (v_x->>'outputId')::uuid AND device_id = p_device AND status = 'active' AND kind = 'feeder';
    IF NOT FOUND THEN RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'a feeding names no feeder of this device'; END IF;
    IF (v_x->>'portions')::int NOT BETWEEN 1 AND v_o.max_portions THEN
      RAISE EXCEPTION 'safety_limit' USING ERRCODE = 'AB000',
        DETAIL = format('%s: at most %s portions at a time', v_o.name, v_o.max_portions);
    END IF;
    v_feedings := v_feedings || jsonb_build_object('outputId', v_o.id, 'output', v_o.key, 'at', v_x->>'at',
      'portions', (v_x->>'portions')::int);
  END LOOP;
  FOR v_f IN
    SELECT o.id, o.name, o.daily_portions, sum((f->>'portions')::int) AS portions
    FROM jsonb_array_elements(v_feedings) f JOIN device_outputs o ON o.id = (f->>'outputId')::uuid
    GROUP BY o.id, o.name, o.daily_portions
  LOOP
    IF v_f.portions + app_feeder_portions_today(v_f.id) > v_f.daily_portions THEN
      RAISE EXCEPTION 'safety_limit' USING ERRCODE = 'AB000',
        DETAIL = format('%s: at most %s portions a day, today''s manual feedings included', v_f.name, v_f.daily_portions);
    END IF;
  END LOOP;

  v_tz := app_device_timezone(p_device);
  SELECT coalesce(max(version), 0) + 1 INTO v_version FROM device_configs WHERE device_id = p_device;
  v_command := app_device_command_insert(p_device, NULL, 'config.apply', jsonb_build_object(
    'version', v_version, 'timezone', v_tz,
    'lights', (SELECT coalesce(jsonb_agg(l - 'outputId'), '[]'::jsonb) FROM jsonb_array_elements(v_lights) l),
    'feedings', (SELECT coalesce(jsonb_agg(f - 'outputId'), '[]'::jsonb) FROM jsonb_array_elements(v_feedings) f)),
    'person', NULL, NULL, app_user_id());
  INSERT INTO device_configs (tenant_id, device_id, version, timezone, schedules, command_id, created_by)
  VALUES (v_tenant, p_device, v_version, v_tz, jsonb_build_object('lights', v_lights, 'feedings', v_feedings),
    v_command, app_user_id())
  RETURNING id INTO v_config;
  INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (v_tenant, app_user_id(), 'device_config.saved', 'device', p_device,
    jsonb_build_object('version', v_version, 'lights', jsonb_array_length(v_lights),
      'feedings', jsonb_array_length(v_feedings)));
  RETURN v_config;
END $$;
--> statement-breakpoint

-- Delivery and answers (system callers only) ------------------------------------------------------------

-- Commands the gateway publishes over MQTT: pending, not expired, for live MQTT devices. Marked sent.
CREATE FUNCTION app_device_commands_claim(p_limit int DEFAULT 50)
RETURNS TABLE (id uuid, tenant_id uuid, device_id uuid, output text, kind text, params jsonb, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
#variable_conflict use_column
BEGIN
  PERFORM app_require_system();
  RETURN QUERY
  WITH picked AS (
    SELECT c.id FROM device_commands c JOIN devices d ON d.id = c.device_id
    WHERE c.status = 'pending' AND c.expires_at > now() AND d.transport = 'mqtt' AND app_device_live(d.id) IS NOT NULL
    ORDER BY c.created_at
    LIMIT p_limit
    FOR UPDATE OF c SKIP LOCKED
  ), sent AS (
    UPDATE device_commands c SET status = 'sent', sent_at = now() FROM picked WHERE c.id = picked.id
    RETURNING c.id, c.tenant_id, c.device_id, c.output_id, c.kind, c.params, c.expires_at, c.created_at
  )
  SELECT s.id, s.tenant_id, s.device_id, o.key, s.kind, s.params, s.expires_at
  FROM sent s LEFT JOIN device_outputs o ON o.id = s.output_id
  ORDER BY s.created_at;
END $$;
--> statement-breakpoint
-- Commands for one device that fetches them over HTTP (GET /devices/:id/commands/pending). Marked sent.
CREATE FUNCTION app_device_commands_take(p_device uuid)
RETURNS TABLE (id uuid, output text, kind text, params jsonb, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
#variable_conflict use_column
BEGIN
  PERFORM app_require_system();
  IF app_device_live(p_device) IS NULL THEN RAISE EXCEPTION 'device_unauthorized' USING ERRCODE = 'AB000'; END IF;
  RETURN QUERY
  WITH picked AS (
    SELECT c.id FROM device_commands c
    WHERE c.device_id = p_device AND c.status = 'pending' AND c.expires_at > now()
    ORDER BY c.created_at LIMIT 20
    FOR UPDATE SKIP LOCKED
  ), sent AS (
    UPDATE device_commands c SET status = 'sent', sent_at = now() FROM picked WHERE c.id = picked.id
    RETURNING c.id, c.output_id, c.kind, c.params, c.expires_at, c.created_at
  )
  SELECT s.id, o.key, s.kind, s.params, s.expires_at
  FROM sent s LEFT JOIN device_outputs o ON o.id = s.output_id
  ORDER BY s.created_at;
END $$;
--> statement-breakpoint
-- An automatic command that did not work is told to the people who handle alerts (spec §12: fail-safe
-- behaviour needs a person to know). Internal.
CREATE FUNCTION app_device_command_failed(p_command uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_c device_commands%ROWTYPE;
  v_branch uuid;
  v_tank_code text;
  v_device text;
  v_output text;
  v_shop text;
BEGIN
  SELECT * INTO v_c FROM device_commands WHERE id = p_command;
  IF v_c.source <> 'automation' THEN RETURN; END IF;
  SELECT w.branch_id, t.code INTO v_branch, v_tank_code
  FROM device_alerts a JOIN tanks t ON t.id = a.tank_id JOIN warehouses w ON w.id = t.warehouse_id
  WHERE a.id = v_c.alert_id;
  SELECT d.name INTO v_device FROM devices d WHERE d.id = v_c.device_id;
  SELECT o.name INTO v_output FROM device_outputs o WHERE o.id = v_c.output_id;
  SELECT t.name INTO v_shop FROM tenants t WHERE t.id = v_c.tenant_id;
  INSERT INTO outbox_events (tenant_id, type, payload)
  SELECT v_c.tenant_id, 'device_command.failed', jsonb_build_object(
    'commandId', v_c.id, 'alertId', v_c.alert_id, 'email', r.email, 'name', r.name, 'shopName', v_shop,
    'tankCode', v_tank_code, 'deviceId', v_c.device_id, 'deviceName', v_device, 'outputName', v_output,
    'kind', v_c.kind, 'status', v_c.status, 'reason', v_c.reason)
  FROM app_iot_recipients(v_c.tenant_id, v_branch) r;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_device_command_failed(uuid) FROM PUBLIC;
--> statement-breakpoint
-- The device's answer. A late answer (after the command failed or expired) changes nothing.
CREATE FUNCTION app_device_command_ack(p_device uuid, p_command uuid, p_ack jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_c device_commands%ROWTYPE;
  v_done boolean := p_ack->>'result' = 'done';
  v_state jsonb := p_ack->'state';
BEGIN
  PERFORM app_require_system();
  IF app_device_live(p_device) IS NULL THEN RAISE EXCEPTION 'device_unauthorized' USING ERRCODE = 'AB000'; END IF;
  SELECT * INTO v_c FROM device_commands WHERE id = p_command AND device_id = p_device FOR UPDATE;
  IF NOT FOUND THEN RETURN 'unknown'; END IF;
  IF v_c.status <> 'sent' THEN RETURN CASE WHEN v_c.status IN ('acknowledged', 'rejected') THEN v_c.status ELSE 'late' END; END IF;
  UPDATE device_commands SET status = CASE WHEN v_done THEN 'acknowledged' ELSE 'rejected' END,
    reason = CASE WHEN v_done THEN NULL ELSE coalesce(left(p_ack->>'reason', 200), 'refused') END,
    result = v_state, finished_at = now()
  WHERE id = v_c.id;
  IF v_done THEN
    IF v_c.kind = 'config.apply' THEN
      UPDATE devices SET config_applied_version = greatest(coalesce(config_applied_version, 0), (v_c.params->>'version')::int),
        config_applied_at = now()
      WHERE id = p_device;
    ELSIF v_c.kind IN ('light.set', 'pump.set') THEN
      UPDATE device_outputs SET
        state_on = coalesce((v_state->>'on')::boolean, (v_c.params->>'on')::boolean),
        state_brightness = coalesce((v_state->>'brightness')::int,
          CASE WHEN (v_c.params->>'on')::boolean THEN (v_c.params->>'brightness')::int ELSE 0 END, state_brightness),
        state_at = now(), updated_at = now()
      WHERE id = v_c.output_id;
    END IF;
  ELSE
    PERFORM app_device_command_failed(v_c.id);
  END IF;
  INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (v_c.tenant_id, NULL, CASE WHEN v_done THEN 'device_command.acknowledged' ELSE 'device_command.rejected' END,
    'device_command', v_c.id, jsonb_build_object('deviceId', p_device, 'reason', p_ack->>'reason'));
  RETURN CASE WHEN v_done THEN 'acknowledged' ELSE 'rejected' END;
END $$;
--> statement-breakpoint
-- Commands nobody sent in time expire; sent commands with no answer within p_ack_seconds fail.
CREATE FUNCTION app_device_commands_expire(p_ack_seconds int DEFAULT 30) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id uuid;
  v_n int := 0;
BEGIN
  PERFORM app_require_system();
  FOR v_id IN
    UPDATE device_commands SET status = 'expired', reason = 'not_sent', finished_at = now()
    WHERE id IN (SELECT c.id FROM device_commands c WHERE c.status = 'pending' AND c.expires_at <= now()
                 FOR UPDATE SKIP LOCKED)
    RETURNING id
  LOOP
    PERFORM app_device_command_failed(v_id);
    v_n := v_n + 1;
  END LOOP;
  FOR v_id IN
    UPDATE device_commands SET status = 'failed', reason = 'no_ack', finished_at = now()
    WHERE id IN (SELECT c.id FROM device_commands c WHERE c.status = 'sent'
                   AND c.sent_at <= now() - make_interval(secs => p_ack_seconds)
                 FOR UPDATE SKIP LOCKED)
    RETURNING id
  LOOP
    PERFORM app_device_command_failed(v_id);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $$;
--> statement-breakpoint

-- Automation ----------------------------------------------------------------------------------------------

-- A confirmed leak on a tank with the rule on: a switch-off command to every active pump of the live
-- devices on that tank. Returns how many were sent. Internal (called when the alert opens).
CREATE FUNCTION app_leak_automation(p_alert uuid) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_a device_alerts%ROWTYPE;
  v_rule uuid;
  v_o record;
  v_n int := 0;
BEGIN
  SELECT * INTO v_a FROM device_alerts WHERE id = p_alert;
  IF v_a.kind <> 'leak' OR v_a.tank_id IS NULL THEN RETURN 0; END IF;
  SELECT r.id INTO v_rule FROM automation_rules r
  WHERE r.tank_id = v_a.tank_id AND r.kind = 'leak_pumps_off' AND r.enabled;
  IF v_rule IS NULL THEN RETURN 0; END IF;
  FOR v_o IN
    SELECT o.id, o.device_id FROM device_outputs o JOIN devices d ON d.id = o.device_id
    WHERE d.tank_id = v_a.tank_id AND o.kind = 'pump' AND o.status = 'active' AND app_device_live(d.id) IS NOT NULL
    ORDER BY o.created_at
  LOOP
    PERFORM app_device_command_insert(v_o.device_id, v_o.id, 'pump.set', '{"on": false}'::jsonb, 'automation',
      v_rule, p_alert, NULL);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_leak_automation(uuid) FROM PUBLIC;
--> statement-breakpoint
-- As in 0046, plus the leak rule (run first, so the email can say what was switched off) and the shared
-- recipients function.
CREATE OR REPLACE FUNCTION app_device_alert_opened(p_alert uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_a device_alerts%ROWTYPE;
  v_branch uuid;
  v_tank_code text;
  v_device_name text;
  v_shop text;
  v_pumps int;
BEGIN
  SELECT * INTO v_a FROM device_alerts WHERE id = p_alert;
  v_pumps := app_leak_automation(p_alert);
  SELECT w.branch_id, t.code INTO v_branch, v_tank_code
  FROM tanks t JOIN warehouses w ON w.id = t.warehouse_id WHERE t.id = v_a.tank_id;
  SELECT d.name INTO v_device_name FROM devices d WHERE d.id = v_a.device_id;
  SELECT t.name INTO v_shop FROM tenants t WHERE t.id = v_a.tenant_id;
  INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (v_a.tenant_id, NULL, 'device_alert.opened', 'device_alert', v_a.id,
    jsonb_build_object('kind', v_a.kind, 'tankId', v_a.tank_id, 'deviceId', v_a.device_id, 'metric', v_a.metric,
      'direction', v_a.direction, 'value', v_a.last_value, 'rangeMin', v_a.range_min, 'rangeMax', v_a.range_max,
      'confirmation', v_a.confirmation, 'readings', v_a.readings, 'pumpsOff', v_pumps));
  INSERT INTO outbox_events (tenant_id, type, payload)
  SELECT v_a.tenant_id, 'device_alert.opened', jsonb_build_object(
    'alertId', v_a.id, 'email', r.email, 'name', r.name, 'shopName', v_shop, 'kind', v_a.kind,
    'tankId', v_a.tank_id, 'tankCode', v_tank_code, 'deviceId', v_a.device_id, 'deviceName', v_device_name,
    'metric', v_a.metric, 'direction', v_a.direction, 'value', v_a.last_value, 'rangeMin', v_a.range_min,
    'rangeMax', v_a.range_max, 'confirmation', v_a.confirmation, 'readings', v_a.readings,
    'unverifiedSensor', v_a.unverified_sensor, 'pumpsOff', v_pumps)
  FROM app_iot_recipients(v_a.tenant_id, v_branch) r;
END $$;
--> statement-breakpoint

-- Status ----------------------------------------------------------------------------------------------------

-- As in 0046, plus the outputs' states and overrides, the configuration version the device runs, and the
-- firmware history (a row each time the reported version changes).
CREATE OR REPLACE FUNCTION app_device_report_status(p_device uuid, p_status jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_online boolean := (p_status->>'online')::boolean;
  v_tenant uuid;
  v_firmware text := nullif(trim(p_status->>'firmware'), '');
  v_old_firmware text;
  v_key text;
  v_s jsonb;
BEGIN
  PERFORM app_require_system();
  v_tenant := app_device_live(p_device);
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'device_unauthorized' USING ERRCODE = 'AB000';
  END IF;
  SELECT firmware_version INTO v_old_firmware FROM devices WHERE id = p_device FOR UPDATE;
  UPDATE devices SET online = coalesce(v_online, online), firmware_version = coalesce(v_firmware, firmware_version),
    last_status = p_status, last_status_at = now(),
    last_seen_at = CASE WHEN coalesce(v_online, true) THEN now() ELSE last_seen_at END,
    config_applied_version = CASE WHEN p_status ? 'configVersion' THEN (p_status->>'configVersion')::int
                                  ELSE config_applied_version END,
    config_applied_at = CASE WHEN p_status ? 'configVersion'
                               AND (p_status->>'configVersion')::int IS DISTINCT FROM config_applied_version
                             THEN now() ELSE config_applied_at END
  WHERE id = p_device;
  IF v_firmware IS NOT NULL AND v_firmware IS DISTINCT FROM v_old_firmware THEN
    INSERT INTO device_firmware (tenant_id, device_id, version) VALUES (v_tenant, p_device, v_firmware);
  END IF;
  IF jsonb_typeof(p_status->'outputs') = 'object' THEN
    FOR v_key, v_s IN SELECT * FROM jsonb_each(p_status->'outputs') LOOP
      UPDATE device_outputs SET
        state_on = coalesce((v_s->>'on')::boolean, state_on),
        state_brightness = coalesce((v_s->>'brightness')::int, state_brightness),
        override = coalesce((v_s->>'override')::boolean, override),
        state_at = now(), updated_at = now()
      WHERE device_id = p_device AND key = v_key AND status = 'active';
    END LOOP;
  END IF;
END $$;
--> statement-breakpoint

-- Grants -------------------------------------------------------------------------------------------------
GRANT SELECT ON device_outputs, device_commands, device_configs, automation_rules, firmware_approvals, device_firmware
  TO abos_app;
--> statement-breakpoint
GRANT INSERT ON device_outputs, automation_rules, firmware_approvals TO abos_app;
--> statement-breakpoint
GRANT UPDATE (name, status, max_brightness, max_portions, daily_portions, min_switch_seconds, updated_at)
  ON device_outputs TO abos_app;
--> statement-breakpoint
GRANT UPDATE (enabled, updated_by, updated_at) ON automation_rules TO abos_app;
--> statement-breakpoint
GRANT UPDATE (version, note, approved_by, approved_at) ON firmware_approvals TO abos_app;
--> statement-breakpoint
GRANT DELETE ON firmware_approvals TO abos_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_device_command(uuid, uuid, text, jsonb), app_device_config_save(uuid, jsonb, jsonb),
  app_device_commands_claim(int), app_device_commands_take(uuid), app_device_command_ack(uuid, uuid, jsonb),
  app_device_commands_expire(int), app_device_timezone(uuid), app_feeder_portions_today(uuid),
  app_feeder_portions_scheduled(uuid) TO abos_app;
--> statement-breakpoint

-- Row-level security -----------------------------------------------------------------------------------------
ALTER TABLE device_outputs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY device_outputs_select ON device_outputs FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY device_outputs_insert ON device_outputs FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'));
--> statement-breakpoint
CREATE POLICY device_outputs_update ON device_outputs FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'));
--> statement-breakpoint
ALTER TABLE device_commands ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY device_commands_select ON device_commands FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
ALTER TABLE device_configs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY device_configs_select ON device_configs FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
ALTER TABLE automation_rules ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY automation_rules_select ON automation_rules FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY automation_rules_insert ON automation_rules FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'));
--> statement-breakpoint
CREATE POLICY automation_rules_update ON automation_rules FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'));
--> statement-breakpoint
ALTER TABLE firmware_approvals ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY firmware_approvals_select ON firmware_approvals FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY firmware_approvals_insert ON firmware_approvals FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'));
--> statement-breakpoint
CREATE POLICY firmware_approvals_update ON firmware_approvals FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'));
--> statement-breakpoint
CREATE POLICY firmware_approvals_delete ON firmware_approvals FOR DELETE USING (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'));
--> statement-breakpoint
ALTER TABLE device_firmware ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY device_firmware_select ON device_firmware FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
