-- Aquarium devices (Milestone 12a, ADR-041): the partitioned telemetry table, the device limit,
-- guards, row-level security, and the functions the device gateway, the API's HTTP ingest and the
-- worker call. None of those callers has a user: the functions refuse a user context.

-- Raw readings, partitioned by month (spec §7 "time partitioning for high-volume telemetry").
-- Insert-only; old partitions are dropped by app_telemetry_retention.
CREATE TABLE device_telemetry (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  device_id uuid NOT NULL,
  tank_id uuid,
  metric text NOT NULL,
  value numeric(14, 4) NOT NULL,
  raw_value double precision NOT NULL,
  raw_unit text NOT NULL,
  calibration_offset numeric(14, 4) NOT NULL DEFAULT 0,
  verified boolean NOT NULL,
  evaluation text NOT NULL,
  range_min numeric(14, 4),
  range_max numeric(14, 4),
  measured_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT device_telemetry_pkey PRIMARY KEY (device_id, metric, measured_at),
  CONSTRAINT device_telemetry_device_fk FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id),
  CONSTRAINT device_telemetry_metric_check CHECK (metric IN ('temperature','ph','ammonia','nitrite','nitrate','gh',
    'kh','salinity','dissolved_oxygen','phosphate','conductivity','water_level','flow','pump_power','leak')),
  CONSTRAINT device_telemetry_evaluation_check CHECK (evaluation IN ('in_range','low','high','no_reference'))
) PARTITION BY RANGE (measured_at);
--> statement-breakpoint
CREATE INDEX device_telemetry_tank_idx ON device_telemetry (tenant_id, tank_id, metric, measured_at);
--> statement-breakpoint
ALTER TABLE device_telemetry ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY device_telemetry_select ON device_telemetry FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
GRANT SELECT ON device_telemetry TO abos_app;
--> statement-breakpoint

-- System callers only (gateway, HTTP ingest before any user exists, worker).
CREATE FUNCTION app_require_system() RETURNS void LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF app_user_id() IS NOT NULL THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000'; END IF;
END $$;
--> statement-breakpoint

-- Monthly partitions from last month to p_ahead months ahead; each gets RLS like every table.
CREATE FUNCTION app_telemetry_partitions(p_ahead int DEFAULT 3) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_month date;
  v_name text;
  v_n int := 0;
BEGIN
  PERFORM app_require_system();
  PERFORM pg_advisory_xact_lock(hashtext('abos.telemetry.partitions'));
  FOR i IN -1..greatest(p_ahead, 0) LOOP
    v_month := (date_trunc('month', now() AT TIME ZONE 'UTC') + make_interval(months => i))::date;
    v_name := 'device_telemetry_p' || to_char(v_month, 'YYYYMM');
    IF to_regclass(v_name) IS NULL THEN
      EXECUTE format('CREATE TABLE %I PARTITION OF device_telemetry FOR VALUES FROM (%L) TO (%L)', v_name,
        (v_month::timestamp AT TIME ZONE 'UTC'), ((v_month + interval '1 month')::timestamp AT TIME ZONE 'UTC'));
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_name);
      v_n := v_n + 1;
    END IF;
  END LOOP;
  RETURN v_n;
END $$;
--> statement-breakpoint
-- The migration runs as the owner, with no user: create the first partitions now.
SELECT app_telemetry_partitions(3);
--> statement-breakpoint

-- Drops raw partitions wholly older than p_raw_days and hourly rollups older than p_hourly_days.
-- Daily rollups are kept.
CREATE FUNCTION app_telemetry_retention(p_raw_days int, p_hourly_days int) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_part record;
  v_upper timestamptz;
  v_n int := 0;
  v_rows int;
BEGIN
  PERFORM app_require_system();
  IF p_raw_days < 7 OR p_hourly_days < p_raw_days THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'retention too short';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('abos.telemetry.partitions'));
  FOR v_part IN
    SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = 'device_telemetry'::regclass AND c.relname ~ '^device_telemetry_p[0-9]{6}$'
  LOOP
    v_upper := ((to_date(right(v_part.relname, 6), 'YYYYMM') + interval '1 month')::timestamp AT TIME ZONE 'UTC');
    IF v_upper <= now() - make_interval(days => p_raw_days) THEN
      EXECUTE format('DROP TABLE %I', v_part.relname);
      v_n := v_n + 1;
    END IF;
  END LOOP;
  DELETE FROM device_telemetry_hourly WHERE bucket < now() - make_interval(days => p_hourly_days);
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_n + v_rows;
END $$;
--> statement-breakpoint

-- Devices count against the plan's `devices` limit until retired (ADR-019).
CREATE OR REPLACE FUNCTION app_usage(p_tenant uuid, p_key text) RETURNS bigint LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
BEGIN
  CASE p_key
    WHEN 'branches' THEN
      RETURN (SELECT count(*) FROM branches WHERE tenant_id = p_tenant AND status = 'active');
    WHEN 'warehouses' THEN
      RETURN (SELECT count(*) FROM warehouses WHERE tenant_id = p_tenant AND status = 'active');
    WHEN 'members' THEN
      RETURN (SELECT count(*) FROM memberships WHERE tenant_id = p_tenant)
           + (SELECT count(*) FROM invitations WHERE tenant_id = p_tenant AND status = 'pending' AND expires_at > now());
    WHEN 'ai_credits' THEN
      RETURN (SELECT ceil(coalesce(sum(r.cost_micros), 0) / 10000.0)::bigint FROM ai_requests r
              WHERE r.tenant_id = p_tenant AND r.created_at >= app_ai_month_start(p_tenant));
    WHEN 'devices' THEN
      RETURN (SELECT count(*) FROM devices WHERE tenant_id = p_tenant AND status <> 'retired');
    ELSE RETURN 0;
  END CASE;
END $$;
--> statement-breakpoint
CREATE TRIGGER devices_limit BEFORE INSERT ON devices FOR EACH ROW EXECUTE FUNCTION app_guard_limit('devices');
--> statement-breakpoint

-- Guards -----------------------------------------------------------------------------------------------

-- Retired is final. A device on a tank sits on an active tank of the same business.
CREATE FUNCTION app_guard_device() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status = 'retired' THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'the device is retired';
  END IF;
  IF NEW.status = 'retired' AND NEW.tank_id IS NOT NULL THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'take the device off its tank first';
  END IF;
  IF NEW.tank_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.tank_id IS DISTINCT FROM OLD.tank_id)
     AND NOT EXISTS (SELECT 1 FROM tanks t WHERE t.id = NEW.tank_id AND t.tenant_id = NEW.tenant_id AND t.status = 'active') THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'the tank is retired';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER devices_guard BEFORE INSERT OR UPDATE ON devices FOR EACH ROW EXECUTE FUNCTION app_guard_device();
--> statement-breakpoint
-- A revoked credential stays revoked.
CREATE FUNCTION app_guard_device_credential() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER device_credentials_guard BEFORE UPDATE ON device_credentials FOR EACH ROW EXECUTE FUNCTION app_guard_device_credential();
--> statement-breakpoint
-- An ended assignment stays ended.
CREATE FUNCTION app_guard_device_assignment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.to_at IS NOT NULL THEN RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER device_assignments_guard BEFORE UPDATE ON device_assignments FOR EACH ROW EXECUTE FUNCTION app_guard_device_assignment();
--> statement-breakpoint
-- Alerts move forward only: open → acknowledged → resolved (or open → resolved); resolved is final.
CREATE FUNCTION app_guard_device_alert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.status = 'resolved' THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'the alert is resolved';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'open' AND NEW.status IN ('acknowledged', 'resolved'))
    OR (OLD.status = 'acknowledged' AND NEW.status = 'resolved')) THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER device_alerts_guard BEFORE UPDATE ON device_alerts FOR EACH ROW EXECUTE FUNCTION app_guard_device_alert();
--> statement-breakpoint
-- Calibrations are insert-only (no UPDATE or DELETE grant); the guard also stops the owner role.
CREATE TRIGGER device_calibrations_append_only BEFORE UPDATE OR DELETE ON device_calibrations
FOR EACH ROW EXECUTE FUNCTION app_guard_append_only();
--> statement-breakpoint

-- Effective water range (ADR-030) ---------------------------------------------------------------------

-- The same rule as combineRanges in packages/contracts/src/care.ts and tankRanges in
-- apps/api/src/tanks/water.ts: the tank's override wins; otherwise published species ranges and the
-- tank's published profile intersect, and no overlap or no knowledge means no range. A test in
-- apps/api/test/iot.test.ts checks that both give the same answer.
CREATE FUNCTION app_tank_water_range(p_tenant uuid, p_tank uuid, p_parameter text,
  OUT range_min numeric, OUT range_max numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_fact text := CASE p_parameter WHEN 'temperature' THEN 'temperature' WHEN 'ph' THEN 'ph'
                   WHEN 'gh' THEN 'hardness' WHEN 'salinity' THEN 'salinity' END;
  v_n int;
BEGIN
  IF app_user_id() IS NOT NULL AND NOT (p_tenant = app_tenant_id() AND app_is_member()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  SELECT r.min_value, r.max_value INTO range_min, range_max FROM tank_parameter_ranges r
  WHERE r.tenant_id = p_tenant AND r.tank_id = p_tank AND r.parameter = p_parameter;
  IF FOUND THEN RETURN; END IF;
  SELECT max(s.mn), min(s.mx), count(*) INTO range_min, range_max, v_n FROM (
    SELECT (e->>'min')::numeric AS mn, (e->>'max')::numeric AS mx
    FROM tanks t
    JOIN water_profiles p ON p.id = t.profile_id
    JOIN knowledge_versions v ON v.entity_type = 'water_profile' AND v.entity_id = p.id AND v.version = p.published_version
    CROSS JOIN LATERAL jsonb_array_elements(v.data->'fields'->'ranges') e
    WHERE t.tenant_id = p_tenant AND t.id = p_tank AND e->>'parameter' = p_parameter
    UNION ALL
    SELECT (v.data->'fields'->v_fact->>'min')::numeric, (v.data->'fields'->v_fact->>'max')::numeric
    FROM (SELECT DISTINCT l.species_id FROM livestock_positions ps
          JOIN livestock_batches b ON b.id = ps.batch_id
          JOIN species_listings l ON l.id = b.listing_id
          WHERE ps.tenant_id = p_tenant AND ps.tank_id = p_tank AND ps.on_hand > 0 AND l.species_id IS NOT NULL) x
    JOIN species sp ON sp.id = x.species_id
    JOIN knowledge_versions v ON v.entity_type = 'species' AND v.entity_id = sp.id AND v.version = sp.published_version
    WHERE v_fact IS NOT NULL AND jsonb_typeof(v.data->'fields'->v_fact) = 'object'
  ) s;
  IF v_n = 0 OR range_min > range_max THEN
    range_min := NULL;
    range_max := NULL;
  END IF;
END $$;
--> statement-breakpoint

-- Device access -----------------------------------------------------------------------------------------

-- The tenant of a device that may talk to ABOS now: the device is active, the business is active and
-- its plan has the iot feature. Null otherwise.
CREATE FUNCTION app_device_live(p_device uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT d.tenant_id FROM devices d JOIN tenants t ON t.id = d.tenant_id
  WHERE d.id = p_device AND d.status = 'active' AND t.status = 'active' AND app_feature_enabled(d.tenant_id, 'iot')
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_device_live(uuid) FROM PUBLIC;
--> statement-breakpoint
-- Checks a device's secret (hashed by the caller). Returns its tenant, or null.
CREATE FUNCTION app_device_authenticate(p_device uuid, p_secret_hash text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant uuid;
BEGIN
  PERFORM app_require_system();
  IF NOT EXISTS (SELECT 1 FROM device_credentials c WHERE c.device_id = p_device AND c.secret_hash = p_secret_hash
                 AND c.revoked_at IS NULL) THEN
    RETURN NULL;
  END IF;
  v_tenant := app_device_live(p_device);
  IF v_tenant IS NOT NULL THEN
    UPDATE device_credentials SET last_used_at = now()
    WHERE device_id = p_device AND revoked_at IS NULL
      AND (last_used_at IS NULL OR last_used_at < now() - interval '5 minutes');
  END IF;
  RETURN v_tenant;
END $$;
--> statement-breakpoint
-- The tenant of a live device, for the gateway's topic check (the device signed in already).
CREATE FUNCTION app_device_access(p_device uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM app_require_system();
  RETURN app_device_live(p_device);
END $$;
--> statement-breakpoint

-- Alerts ----------------------------------------------------------------------------------------------

-- Audit row and one email event per person who handles alerts at the tank's branch (owners, and members
-- with iot.alerts.manage who see that branch). Internal: called by the ingest and freshness functions.
CREATE FUNCTION app_device_alert_opened(p_alert uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_a device_alerts%ROWTYPE;
  v_branch uuid;
  v_tank_code text;
  v_device_name text;
  v_shop text;
BEGIN
  SELECT * INTO v_a FROM device_alerts WHERE id = p_alert;
  SELECT w.branch_id, t.code INTO v_branch, v_tank_code
  FROM tanks t JOIN warehouses w ON w.id = t.warehouse_id WHERE t.id = v_a.tank_id;
  SELECT d.name INTO v_device_name FROM devices d WHERE d.id = v_a.device_id;
  SELECT t.name INTO v_shop FROM tenants t WHERE t.id = v_a.tenant_id;
  INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (v_a.tenant_id, NULL, 'device_alert.opened', 'device_alert', v_a.id,
    jsonb_build_object('kind', v_a.kind, 'tankId', v_a.tank_id, 'deviceId', v_a.device_id, 'metric', v_a.metric,
      'direction', v_a.direction, 'value', v_a.last_value, 'rangeMin', v_a.range_min, 'rangeMax', v_a.range_max,
      'confirmation', v_a.confirmation, 'readings', v_a.readings));
  INSERT INTO outbox_events (tenant_id, type, payload)
  SELECT v_a.tenant_id, 'device_alert.opened', jsonb_build_object(
    'alertId', v_a.id, 'email', u.email, 'name', u.name, 'shopName', v_shop, 'kind', v_a.kind,
    'tankId', v_a.tank_id, 'tankCode', v_tank_code, 'deviceId', v_a.device_id, 'deviceName', v_device_name,
    'metric', v_a.metric, 'direction', v_a.direction, 'value', v_a.last_value, 'rangeMin', v_a.range_min,
    'rangeMax', v_a.range_max, 'confirmation', v_a.confirmation, 'readings', v_a.readings,
    'unverifiedSensor', v_a.unverified_sensor)
  FROM memberships m JOIN users u ON u.id = m.user_id
  WHERE m.tenant_id = v_a.tenant_id AND m.status = 'active' AND u.email_verified_at IS NOT NULL
    AND (m.is_owner OR EXISTS (SELECT 1 FROM membership_roles mr JOIN role_permissions rp ON rp.role_id = mr.role_id
                               WHERE mr.membership_id = m.id AND rp.permission_key = 'iot.alerts.manage'))
    AND (v_branch IS NULL OR m.is_owner OR m.all_branches
         OR EXISTS (SELECT 1 FROM membership_branches mb WHERE mb.membership_id = m.id AND mb.branch_id = v_branch));
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_device_alert_opened(uuid) FROM PUBLIC;
--> statement-breakpoint

-- Ingest ---------------------------------------------------------------------------------------------------

-- Stores readings already validated and converted by normalizeTelemetry (packages/contracts/src/iot.ts):
-- p_readings is [{metric, value, rawValue, rawUnit, measuredAt}], p_faults is [{metric, reason}].
-- Each reading gets the device's latest calibration offset before it, is filed under the tank the device
-- was on at that moment, is judged against that tank's range, and goes into the hourly and daily
-- rollups. A repeat (same device, metric and time) is ignored.
--
-- Alerts (spec §12: never from one unverified reading): a fresh reading outside the range opens an
-- alert only when confirmed by the last N readings of this sensor (N = confirm_readings), by another
-- active sensor on the tank whose latest reading is out the same way within second_sensor_minutes, or by
-- a person's water test out the same way within manual_test_minutes. An open alert for the tank and
-- metric takes further readings instead. It is cleared (not resolved; a person resolves it) once this
-- sensor's last N readings are in range and no other sensor on the tank reads out of range.
CREATE FUNCTION app_device_ingest(p_device uuid, p_readings jsonb, p_faults jsonb DEFAULT '[]'::jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_d devices%ROWTYPE;
  v_confirm int;
  v_second int;
  v_manual int;
  v_r jsonb;
  v_metric text;
  v_value numeric;
  v_at timestamptz;
  v_offset numeric;
  v_due date;
  v_verified boolean;
  v_judge text;
  v_tank uuid;
  v_min numeric;
  v_max numeric;
  v_eval text;
  v_tz text;
  v_rows int;
  v_accepted int := 0;
  v_dupes int := 0;
  v_opened int := 0;
  v_kind text;
  v_alert device_alerts%ROWTYPE;
  v_has_alert boolean;
  v_n int;
  v_same int;
  v_conf text;
  v_alert_id uuid;
BEGIN
  PERFORM app_require_system();
  IF app_device_live(p_device) IS NULL THEN
    RAISE EXCEPTION 'device_unauthorized' USING ERRCODE = 'AB000';
  END IF;
  -- One ingest per device at a time, so "the last N readings" is well defined.
  SELECT * INTO v_d FROM devices WHERE id = p_device FOR UPDATE;
  SELECT coalesce(s.confirm_readings, 3), coalesce(s.second_sensor_minutes, 15), coalesce(s.manual_test_minutes, 120)
    INTO v_confirm, v_second, v_manual
  FROM (SELECT 1) x LEFT JOIN iot_settings s ON s.tenant_id = v_d.tenant_id;

  FOR v_r IN SELECT e.value FROM jsonb_array_elements(p_readings) e ORDER BY (e.value->>'measuredAt')::timestamptz LOOP
    v_metric := v_r->>'metric';
    v_value := (v_r->>'value')::numeric;
    v_at := (v_r->>'measuredAt')::timestamptz;
    v_judge := CASE WHEN v_metric IN ('water_level', 'flow', 'pump_power') THEN 'limit'
                    WHEN v_metric = 'leak' THEN 'leak' ELSE 'water' END;

    SELECT c.offset_value, c.due_on INTO v_offset, v_due FROM device_calibrations c
    WHERE c.device_id = p_device AND c.metric = v_metric AND c.calibrated_at <= v_at
    ORDER BY c.calibrated_at DESC, c.id DESC LIMIT 1;
    IF FOUND THEN
      v_verified := v_due IS NULL OR v_due >= (v_at AT TIME ZONE 'UTC')::date;
    ELSE
      v_offset := 0;
      v_verified := v_metric = 'leak';
    END IF;
    v_value := v_value + v_offset;

    SELECT a.tank_id INTO v_tank FROM device_assignments a
    WHERE a.device_id = p_device AND a.from_at <= v_at AND (a.to_at IS NULL OR a.to_at > v_at)
    ORDER BY a.from_at DESC LIMIT 1;
    IF NOT FOUND THEN v_tank := NULL; END IF;

    v_min := NULL;
    v_max := NULL;
    v_eval := 'no_reference';
    IF v_tank IS NOT NULL THEN
      IF v_judge = 'water' THEN
        SELECT r.range_min, r.range_max INTO v_min, v_max FROM app_tank_water_range(v_d.tenant_id, v_tank, v_metric) r;
      ELSIF v_judge = 'limit' THEN
        SELECT l.min_value, l.max_value INTO v_min, v_max FROM tank_sensor_limits l
        WHERE l.tenant_id = v_d.tenant_id AND l.tank_id = v_tank AND l.metric = v_metric;
        IF NOT FOUND THEN v_min := NULL; v_max := NULL; END IF;
      ELSE
        v_min := 0;
        v_max := 0;
      END IF;
      IF v_min IS NOT NULL OR v_max IS NOT NULL THEN
        v_eval := CASE WHEN v_min IS NOT NULL AND v_value < v_min THEN 'low'
                       WHEN v_max IS NOT NULL AND v_value > v_max THEN 'high' ELSE 'in_range' END;
      END IF;
    END IF;

    INSERT INTO device_telemetry (tenant_id, device_id, tank_id, metric, value, raw_value, raw_unit, calibration_offset,
      verified, evaluation, range_min, range_max, measured_at)
    VALUES (v_d.tenant_id, p_device, v_tank, v_metric, v_value, (v_r->>'rawValue')::double precision,
      coalesce(v_r->>'rawUnit', ''), v_offset, v_verified, v_eval, v_min, v_max, v_at)
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 0 THEN
      v_dupes := v_dupes + 1;
      CONTINUE;
    END IF;
    v_accepted := v_accepted + 1;

    INSERT INTO device_telemetry_hourly AS h (tenant_id, device_id, metric, bucket, tank_id, count, sum, min_value, max_value)
    VALUES (v_d.tenant_id, p_device, v_metric, date_trunc('hour', v_at, 'UTC'), v_tank, 1, v_value, v_value, v_value)
    ON CONFLICT (device_id, metric, bucket) DO UPDATE SET count = h.count + 1, sum = h.sum + excluded.sum,
      min_value = least(h.min_value, excluded.min_value), max_value = greatest(h.max_value, excluded.max_value),
      tank_id = coalesce(excluded.tank_id, h.tank_id);
    v_tz := coalesce(
      (SELECT b.timezone FROM tanks t JOIN warehouses w ON w.id = t.warehouse_id JOIN branches b ON b.id = w.branch_id
       WHERE t.id = v_tank),
      (SELECT t.timezone FROM tenants t WHERE t.id = v_d.tenant_id));
    INSERT INTO device_telemetry_daily AS h (tenant_id, device_id, metric, bucket, tank_id, count, sum, min_value, max_value)
    VALUES (v_d.tenant_id, p_device, v_metric, (v_at AT TIME ZONE v_tz)::date, v_tank, 1, v_value, v_value, v_value)
    ON CONFLICT (device_id, metric, bucket) DO UPDATE SET count = h.count + 1, sum = h.sum + excluded.sum,
      min_value = least(h.min_value, excluded.min_value), max_value = greatest(h.max_value, excluded.max_value),
      tank_id = coalesce(excluded.tank_id, h.tank_id);

    -- Alerts look only at fresh readings that are this sensor's newest.
    CONTINUE WHEN v_tank IS NULL OR v_at <= now() - interval '1 hour' OR EXISTS (
      SELECT 1 FROM device_telemetry t WHERE t.device_id = p_device AND t.metric = v_metric AND t.measured_at > v_at);

    v_kind := CASE WHEN v_metric = 'leak' THEN 'leak' ELSE 'threshold' END;
    SELECT * INTO v_alert FROM device_alerts a
    WHERE a.tank_id = v_tank AND a.metric = v_metric AND a.kind = v_kind AND a.status IN ('open', 'acknowledged')
    FOR UPDATE;
    v_has_alert := FOUND;

    IF v_eval IN ('low', 'high') THEN
      IF v_has_alert THEN
        UPDATE device_alerts SET last_value = v_value, last_reading_at = v_at, readings = readings + 1,
          cleared_at = NULL, unverified_sensor = unverified_sensor OR NOT v_verified, updated_at = now()
        WHERE id = v_alert.id;
        CONTINUE;
      END IF;
      SELECT count(*) FILTER (WHERE x.evaluation = v_eval), count(*) INTO v_same, v_n FROM (
        SELECT t.evaluation FROM device_telemetry t
        WHERE t.device_id = p_device AND t.metric = v_metric AND t.measured_at <= v_at
          AND t.measured_at > v_at - interval '1 day'
        ORDER BY t.measured_at DESC LIMIT v_confirm) x;
      v_conf := NULL;
      IF v_n = v_confirm AND v_same = v_n THEN
        v_conf := 'consecutive';
      ELSIF EXISTS (
        SELECT 1 FROM devices d2
        CROSS JOIN LATERAL (SELECT t.evaluation, t.measured_at FROM device_telemetry t
                            WHERE t.device_id = d2.id AND t.metric = v_metric ORDER BY t.measured_at DESC LIMIT 1) l
        WHERE d2.tenant_id = v_d.tenant_id AND d2.tank_id = v_tank AND d2.id <> p_device AND d2.status = 'active'
          AND l.evaluation = v_eval AND l.measured_at > v_at - make_interval(mins => v_second)) THEN
        v_conf := 'second_sensor';
      ELSIF v_judge = 'water' AND EXISTS (
        SELECT 1 FROM water_readings r JOIN water_tests w ON w.id = r.test_id
        WHERE r.tenant_id = v_d.tenant_id AND r.tank_id = v_tank AND r.parameter = v_metric AND w.voided_at IS NULL
          AND r.measured_at > now() - make_interval(mins => v_manual) AND r.evaluation = v_eval) THEN
        v_conf := 'manual_test';
      END IF;
      IF v_conf IS NOT NULL THEN
        INSERT INTO device_alerts (tenant_id, kind, tank_id, device_id, metric, direction, range_min, range_max,
          first_value, last_value, readings, confirmation, unverified_sensor, last_reading_at)
        VALUES (v_d.tenant_id, v_kind, v_tank, p_device, v_metric, v_eval, v_min, v_max, v_value, v_value,
          CASE WHEN v_conf = 'consecutive' THEN v_n ELSE 1 END, v_conf, NOT v_verified, v_at)
        RETURNING id INTO v_alert_id;
        PERFORM app_device_alert_opened(v_alert_id);
        v_opened := v_opened + 1;
      END IF;
    ELSIF v_eval = 'in_range' AND v_has_alert AND v_alert.cleared_at IS NULL THEN
      SELECT count(*) FILTER (WHERE x.evaluation = 'in_range'), count(*) INTO v_same, v_n FROM (
        SELECT t.evaluation FROM device_telemetry t
        WHERE t.device_id = p_device AND t.metric = v_metric AND t.measured_at <= v_at
        ORDER BY t.measured_at DESC LIMIT v_confirm) x;
      IF v_n = v_confirm AND v_same = v_n AND NOT EXISTS (
        SELECT 1 FROM devices d2
        CROSS JOIN LATERAL (SELECT t.evaluation, t.measured_at FROM device_telemetry t
                            WHERE t.device_id = d2.id AND t.metric = v_metric ORDER BY t.measured_at DESC LIMIT 1) l
        WHERE d2.tenant_id = v_d.tenant_id AND d2.tank_id = v_tank AND d2.id <> p_device AND d2.status = 'active'
          AND l.evaluation IN ('low', 'high') AND l.measured_at > v_at - make_interval(mins => v_second)) THEN
        UPDATE device_alerts SET cleared_at = now(), updated_at = now() WHERE id = v_alert.id;
      END IF;
    END IF;
  END LOOP;

  IF jsonb_array_length(coalesce(p_faults, '[]'::jsonb)) > 0 THEN
    UPDATE devices SET last_fault_reason = p_faults->0->>'reason', last_fault_metric = p_faults->0->>'metric',
      last_fault_at = now()
    WHERE id = p_device;
  END IF;
  UPDATE devices SET last_seen_at = now(), online = true,
    last_reading_at = CASE WHEN v_accepted > 0 THEN now() ELSE last_reading_at END
  WHERE id = p_device;
  IF v_accepted > 0 THEN
    -- Data resumed.
    UPDATE device_alerts SET cleared_at = now(), updated_at = now()
    WHERE device_id = p_device AND kind = 'no_data' AND status IN ('open', 'acknowledged') AND cleared_at IS NULL;
  END IF;
  RETURN jsonb_build_object('accepted', v_accepted, 'duplicates', v_dupes, 'alertsOpened', v_opened);
END $$;
--> statement-breakpoint

-- A device's status message (online, firmware, signal), already validated by deviceStatusMessage.
CREATE FUNCTION app_device_report_status(p_device uuid, p_status jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_online boolean := (p_status->>'online')::boolean;
BEGIN
  PERFORM app_require_system();
  IF app_device_live(p_device) IS NULL THEN
    RAISE EXCEPTION 'device_unauthorized' USING ERRCODE = 'AB000';
  END IF;
  UPDATE devices SET online = coalesce(v_online, online), firmware_version = coalesce(p_status->>'firmware', firmware_version),
    last_status = p_status, last_status_at = now(),
    last_seen_at = CASE WHEN coalesce(v_online, true) THEN now() ELSE last_seen_at END
  WHERE id = p_device;
END $$;
--> statement-breakpoint

-- Freshness (spec §12): an active device on a tank that sent no reading for its interval opens a
-- "no data" alert, or reopens its uncleared one. Missing data is never treated as normal.
CREATE FUNCTION app_iot_freshness(p_limit int DEFAULT 200) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_d record;
  v_id uuid;
  v_n int := 0;
BEGIN
  PERFORM app_require_system();
  FOR v_d IN
    SELECT d.id, d.tenant_id, d.tank_id FROM devices d
    WHERE d.status = 'active' AND d.tank_id IS NOT NULL
      AND greatest(d.last_reading_at, d.assigned_at) < now() - make_interval(mins => d.stale_after_minutes)
      AND NOT EXISTS (SELECT 1 FROM device_alerts a WHERE a.device_id = d.id AND a.kind = 'no_data'
                      AND a.status IN ('open', 'acknowledged') AND a.cleared_at IS NULL)
      AND app_device_live(d.id) IS NOT NULL
    ORDER BY d.last_reading_at NULLS FIRST
    LIMIT p_limit
    FOR UPDATE OF d SKIP LOCKED
  LOOP
    UPDATE device_alerts SET cleared_at = NULL, readings = readings + 1, updated_at = now()
    WHERE device_id = v_d.id AND kind = 'no_data' AND status IN ('open', 'acknowledged');
    IF NOT FOUND THEN
      INSERT INTO device_alerts (tenant_id, kind, tank_id, device_id, confirmation, readings)
      VALUES (v_d.tenant_id, 'no_data', v_d.tank_id, v_d.id, 'freshness', 0)
      RETURNING id INTO v_id;
      PERFORM app_device_alert_opened(v_id);
    END IF;
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $$;
--> statement-breakpoint

-- Grants -------------------------------------------------------------------------------------------------
GRANT SELECT ON devices, device_assignments, device_calibrations, device_alerts, tank_sensor_limits, iot_settings,
  device_telemetry_hourly, device_telemetry_daily TO abos_app;
--> statement-breakpoint
-- The secret's hash is never readable by the application role.
GRANT SELECT (id, tenant_id, device_id, hint, created_by, created_at, revoked_at, revoked_by, last_used_at)
  ON device_credentials TO abos_app;
--> statement-breakpoint
GRANT INSERT ON devices, device_credentials, device_assignments, device_calibrations, tank_sensor_limits, iot_settings
  TO abos_app;
--> statement-breakpoint
GRANT UPDATE (name, manufacturer, model, serial_number, notes, status, stale_after_minutes, tank_id, assigned_at,
  online, updated_at) ON devices TO abos_app;
--> statement-breakpoint
GRANT UPDATE (revoked_at, revoked_by) ON device_credentials TO abos_app;
--> statement-breakpoint
GRANT UPDATE (to_at, ended_by) ON device_assignments TO abos_app;
--> statement-breakpoint
GRANT UPDATE (min_value, max_value, updated_by, updated_at) ON tank_sensor_limits TO abos_app;
--> statement-breakpoint
GRANT DELETE ON tank_sensor_limits TO abos_app;
--> statement-breakpoint
GRANT UPDATE (confirm_readings, second_sensor_minutes, manual_test_minutes, updated_by, updated_at) ON iot_settings TO abos_app;
--> statement-breakpoint
GRANT UPDATE (status, cleared_at, acknowledged_at, acknowledged_by, resolved_at, resolved_by, resolution_note, updated_at)
  ON device_alerts TO abos_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_require_system(), app_telemetry_partitions(int), app_telemetry_retention(int, int),
  app_tank_water_range(uuid, uuid, text), app_device_authenticate(uuid, text), app_device_access(uuid),
  app_device_ingest(uuid, jsonb, jsonb), app_device_report_status(uuid, jsonb), app_iot_freshness(int) TO abos_app;
--> statement-breakpoint

-- Row-level security -----------------------------------------------------------------------------------------
ALTER TABLE devices ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY devices_select ON devices FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY devices_insert ON devices FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'));
--> statement-breakpoint
CREATE POLICY devices_update ON devices FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'));
--> statement-breakpoint
ALTER TABLE device_credentials ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY device_credentials_select ON device_credentials FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY device_credentials_insert ON device_credentials FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'));
--> statement-breakpoint
CREATE POLICY device_credentials_update ON device_credentials FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'));
--> statement-breakpoint
ALTER TABLE device_assignments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY device_assignments_select ON device_assignments FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY device_assignments_insert ON device_assignments FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'));
--> statement-breakpoint
CREATE POLICY device_assignments_update ON device_assignments FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'));
--> statement-breakpoint
ALTER TABLE device_calibrations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY device_calibrations_select ON device_calibrations FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY device_calibrations_insert ON device_calibrations FOR INSERT WITH CHECK (tenant_id = app_tenant_id()
  AND (app_can('iot.calibrate', 'iot') OR app_can('iot.manage', 'iot')));
--> statement-breakpoint
ALTER TABLE tank_sensor_limits ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tank_sensor_limits_select ON tank_sensor_limits FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY tank_sensor_limits_insert ON tank_sensor_limits FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'));
--> statement-breakpoint
CREATE POLICY tank_sensor_limits_update ON tank_sensor_limits FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'));
--> statement-breakpoint
CREATE POLICY tank_sensor_limits_delete ON tank_sensor_limits FOR DELETE USING (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'));
--> statement-breakpoint
ALTER TABLE iot_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY iot_settings_select ON iot_settings FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY iot_settings_insert ON iot_settings FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'));
--> statement-breakpoint
CREATE POLICY iot_settings_update ON iot_settings FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_can('iot.manage', 'iot'));
--> statement-breakpoint
ALTER TABLE device_alerts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY device_alerts_select ON device_alerts FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
-- Staff acknowledge and resolve (iot.alerts.manage); taking a device off its tank clears its "no data"
-- alert (iot.manage). Alerts are opened only by the definer functions above.
CREATE POLICY device_alerts_update ON device_alerts FOR UPDATE
  USING (tenant_id = app_tenant_id() AND (app_can('iot.alerts.manage', 'iot') OR app_can('iot.manage', 'iot')))
  WITH CHECK (tenant_id = app_tenant_id() AND (app_can('iot.alerts.manage', 'iot') OR app_can('iot.manage', 'iot')));
--> statement-breakpoint
ALTER TABLE device_telemetry_hourly ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY device_telemetry_hourly_select ON device_telemetry_hourly FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
ALTER TABLE device_telemetry_daily ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY device_telemetry_daily_select ON device_telemetry_daily FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
