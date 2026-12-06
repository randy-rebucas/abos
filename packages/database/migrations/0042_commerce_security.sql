-- Commerce (Milestone 11b, ADR-039): the public storefront's reads, the cart check that also places
-- orders, payments from PayMongo, the buyer's and the worker's functions, handing orders over at the
-- till, guards, the "Online payments receivable" account and row-level security.
--
-- Stock an open order holds is never moved: available = on hand (or saleable heads) less the open
-- orders' lines at the same warehouse. The till's sale moves the stock when the order is handed over.

-- Pure helpers ------------------------------------------------------------------------------------------

-- Whether a zone covers a postal code (same rule as zoneCovers in @abos/contracts).
CREATE FUNCTION app_zone_covers(p_codes text[], p_code text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT cardinality(p_codes) = 0 OR (p_code ~ '^\d{4}$' AND EXISTS (
    SELECT 1 FROM unnest(p_codes) c
    WHERE CASE WHEN position('-' IN c) = 0 THEN c = p_code
               ELSE p_code::int BETWEEN split_part(c, '-', 1)::int AND split_part(c, '-', 2)::int END))
$$;
--> statement-breakpoint
-- What open orders hold of a variant or a listing at a warehouse.
CREATE FUNCTION app_order_reserved(p_tenant uuid, p_warehouse uuid, p_variant uuid, p_listing uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(sum(i.quantity), 0) FROM order_items i JOIN orders o ON o.id = i.order_id
  WHERE o.tenant_id = p_tenant AND o.warehouse_id = p_warehouse
    AND o.status IN ('awaiting_payment', 'placed', 'preparing', 'ready') AND i.kind <> 'fee'
    AND ((p_variant IS NOT NULL AND i.variant_id = p_variant) OR (p_listing IS NOT NULL AND i.listing_id = p_listing))
$$;
--> statement-breakpoint
-- Saleable heads of a listing at a warehouse (ADR-029: never quarantine, on hold or sick).
CREATE FUNCTION app_listing_saleable(p_tenant uuid, p_warehouse uuid, p_listing uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(sum(b.on_hand), 0) FROM livestock_batches b
  WHERE b.tenant_id = p_tenant AND b.warehouse_id = p_warehouse AND b.listing_id = p_listing AND b.status = 'saleable'
$$;
--> statement-breakpoint
-- The tenant of an enabled storefront whose plan has e-commerce, or null.
CREATE FUNCTION app_store_tenant(p_slug text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.id FROM tenants t JOIN storefront_settings s ON s.tenant_id = t.id
  WHERE t.slug = lower(p_slug) AND t.status = 'active' AND s.enabled AND app_feature_enabled(t.id, 'ecommerce')
$$;
--> statement-breakpoint

-- The public storefront (anyone; no tenant context) ------------------------------------------------------

CREATE FUNCTION app_store_info(p_slug text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_t uuid := app_store_tenant(p_slug);
  v jsonb;
BEGIN
  IF v_t IS NULL THEN RAISE EXCEPTION 'store_unavailable' USING ERRCODE = 'AB000'; END IF;
  SELECT jsonb_build_object(
    'slug', t.slug, 'name', s.display_name, 'tagline', s.tagline, 'about', s.about,
    'contactEmail', s.contact_email, 'contactPhone', s.contact_phone, 'currency', t.base_currency,
    'payAtPickup', s.pay_at_pickup, 'onlinePayment', s.gateway_secret_enc IS NOT NULL,
    'onlineMethods', CASE WHEN s.gateway_secret_enc IS NULL THEN '[]'::jsonb ELSE to_jsonb(s.gateway_methods) END,
    'branches', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', b.id, 'name', b.name, 'address', b.address, 'pickup', sb.pickup, 'delivery', sb.delivery,
        'pickupNote', sb.pickup_note,
        'zones', coalesce((SELECT jsonb_agg(jsonb_build_object(
            'id', z.id, 'name', z.name, 'method', z.method, 'fee', z.fee, 'freeOver', z.free_over,
            'minOrder', z.min_order, 'livestockAllowed', z.livestock_allowed, 'etaNote', z.eta_note)
            ORDER BY z.method, z.name)
          FROM delivery_zones z WHERE z.tenant_id = v_t AND z.branch_id = b.id AND z.status = 'active'
            AND (z.method = 'courier' OR sb.delivery)), '[]'::jsonb)) ORDER BY b.name)
      FROM storefront_branches sb JOIN branches b ON b.id = sb.branch_id
      WHERE sb.tenant_id = v_t AND sb.active AND b.status = 'active'), '[]'::jsonb),
    'categories', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) ORDER BY c.name)
      FROM product_categories c WHERE c.tenant_id = v_t AND EXISTS (
        SELECT 1 FROM storefront_items si JOIN products p ON p.id = si.product_id
        WHERE si.tenant_id = v_t AND si.published AND p.category_id = c.id AND p.status = 'active')), '[]'::jsonb))
  INTO v
  FROM tenants t JOIN storefront_settings s ON s.tenant_id = t.id WHERE t.id = v_t;
  RETURN v;
END $$;
--> statement-breakpoint
-- Published products and listings at a branch, by name (keyset after p_after_name, p_after_id).
CREATE FUNCTION app_store_catalog(p_slug text, p_branch uuid, p_kind text, p_category uuid, p_q text,
  p_featured boolean, p_after_name text, p_after_id uuid, p_limit int) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_t uuid := app_store_tenant(p_slug);
  v_wh uuid;
  v jsonb;
BEGIN
  IF v_t IS NULL THEN RAISE EXCEPTION 'store_unavailable' USING ERRCODE = 'AB000'; END IF;
  SELECT sb.warehouse_id INTO v_wh FROM storefront_branches sb
  WHERE sb.tenant_id = v_t AND sb.branch_id = p_branch AND sb.active;
  IF v_wh IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'branch'; END IF;
  WITH items AS (
    SELECT 'product'::text AS kind, p.id, p.name, c.name AS category, p.category_id, si.featured,
      (SELECT min(coalesce(bp.price, v.price)) FROM product_variants v
       LEFT JOIN variant_branch_prices bp ON bp.variant_id = v.id AND bp.branch_id = p_branch
       WHERE v.product_id = p.id AND v.status = 'active') AS price_from,
      EXISTS (SELECT 1 FROM product_variants v JOIN inventory_balances b ON b.variant_id = v.id AND b.warehouse_id = v_wh
              WHERE v.product_id = p.id AND v.status = 'active'
                AND b.on_hand - app_order_reserved(v_t, v_wh, v.id, NULL) > 0) AS available,
      (SELECT i.storage_key FROM product_images i WHERE i.product_id = p.id ORDER BY i.sort_order LIMIT 1) AS image_key,
      p.name || ' ' || coalesce(p.brand, '') || ' ' || coalesce(p.description, '') AS haystack
    FROM storefront_items si JOIN products p ON p.id = si.product_id
    LEFT JOIN product_categories c ON c.id = p.category_id
    WHERE si.tenant_id = v_t AND si.published AND p.status = 'active' AND p.kind = 'product'
    UNION ALL
    SELECT 'livestock', l.id, l.name, NULL, NULL, si.featured, l.price,
      app_listing_saleable(v_t, v_wh, l.id) - app_order_reserved(v_t, v_wh, NULL, l.id) > 0,
      NULL, l.name || ' ' || coalesce(l.scientific_name, '')
    FROM storefront_items si JOIN species_listings l ON l.id = si.listing_id
    WHERE si.tenant_id = v_t AND si.published AND l.status = 'active'
  ), page AS (
    SELECT * FROM items x
    WHERE x.price_from IS NOT NULL
      AND (p_kind IS NULL OR x.kind = p_kind)
      AND (p_category IS NULL OR x.category_id = p_category)
      AND (p_featured IS NULL OR x.featured = p_featured)
      AND (p_q IS NULL OR x.haystack ILIKE '%' || p_q || '%')
      AND (p_after_name IS NULL OR (x.name, x.id) > (p_after_name, p_after_id))
    ORDER BY x.name, x.id LIMIT p_limit
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'id', id, 'name', name, 'category', category,
    'priceFrom', price_from, 'available', available, 'imageKey', image_key, 'featured', featured)
    ORDER BY name, id), '[]'::jsonb) INTO v FROM page;
  RETURN v;
END $$;
--> statement-breakpoint
-- One published product (with its active variants) or listing at a branch. Species facts come only from
-- the published knowledge version (ADR-028).
CREATE FUNCTION app_store_item(p_slug text, p_branch uuid, p_kind text, p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_t uuid := app_store_tenant(p_slug);
  v_wh uuid;
  v jsonb;
BEGIN
  IF v_t IS NULL THEN RAISE EXCEPTION 'store_unavailable' USING ERRCODE = 'AB000'; END IF;
  SELECT sb.warehouse_id INTO v_wh FROM storefront_branches sb
  WHERE sb.tenant_id = v_t AND sb.branch_id = p_branch AND sb.active;
  IF v_wh IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'branch'; END IF;
  IF p_kind = 'product' THEN
    SELECT jsonb_build_object('kind', 'product', 'id', p.id, 'name', p.name, 'description', p.description,
      'onlineNote', si.online_note, 'category', c.name,
      'imageKeys', coalesce((SELECT jsonb_agg(i.storage_key ORDER BY i.sort_order) FROM product_images i
                             WHERE i.product_id = p.id), '[]'::jsonb),
      'variants', coalesce((SELECT jsonb_agg(jsonb_build_object('variantId', v.id, 'sku', v.sku, 'name', coalesce(v.name, p.name),
          'price', coalesce(bp.price, v.price),
          'available', greatest(coalesce(b.on_hand, 0) - app_order_reserved(v_t, v_wh, v.id, NULL), 0)) ORDER BY v.sku)
        FROM product_variants v
        LEFT JOIN variant_branch_prices bp ON bp.variant_id = v.id AND bp.branch_id = p_branch
        LEFT JOIN inventory_balances b ON b.variant_id = v.id AND b.warehouse_id = v_wh
        WHERE v.product_id = p.id AND v.status = 'active'), '[]'::jsonb))
    INTO v
    FROM storefront_items si JOIN products p ON p.id = si.product_id
    LEFT JOIN product_categories c ON c.id = p.category_id
    WHERE si.tenant_id = v_t AND si.product_id = p_id AND si.published AND p.status = 'active' AND p.kind = 'product';
  ELSIF p_kind = 'livestock' THEN
    SELECT jsonb_build_object('kind', 'livestock', 'id', l.id, 'name', l.name,
      'scientificName', coalesce(kv.data->'fields'->>'scientificName', l.scientific_name),
      'onlineNote', si.online_note, 'price', l.price,
      'available', greatest(app_listing_saleable(v_t, v_wh, l.id) - app_order_reserved(v_t, v_wh, NULL, l.id), 0),
      'notYetForSale', coalesce((SELECT sum(b.on_hand) FROM livestock_batches b WHERE b.tenant_id = v_t
        AND b.warehouse_id = v_wh AND b.listing_id = l.id AND b.status IN ('quarantine', 'on_hold')), 0),
      'livestockMode', si.livestock_mode,
      'species', CASE WHEN kv.data IS NULL THEN NULL ELSE jsonb_build_object(
        'commonName', coalesce(kv.data->'fields'->'commonNames'->>0, l.name),
        'scientificName', kv.data->'fields'->>'scientificName',
        'legalNotes', kv.data->'fields'->>'legalNotes',
        'careLevel', kv.data->'fields'->>'careLevel') END,
      'imageKeys', '[]'::jsonb)
    INTO v
    FROM storefront_items si JOIN species_listings l ON l.id = si.listing_id
    LEFT JOIN species s ON s.id = l.species_id
    LEFT JOIN knowledge_versions kv ON kv.entity_type = 'species' AND kv.entity_id = s.id AND kv.version = s.published_version
    WHERE si.tenant_id = v_t AND si.listing_id = p_id AND si.published AND l.status = 'active';
  END IF;
  IF v IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000'; END IF;
  RETURN v;
END $$;
--> statement-breakpoint

-- The cart: priced and checked; with p_commit, placed as an order by the signed-in buyer --------------------
-- p: { branchId, fulfilment, zoneId, postalCode, paymentMode, lines: [{ variantId | listingId, quantity }],
--      and when placing: clientUuid, contactName, contactPhone, address, note }.
-- Answers { lines, itemsTotal, fee, total, currency, problems } and, once placed, { orderId }.
CREATE FUNCTION app_store_check(p_slug text, p jsonb, p_commit boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_t uuid := app_store_tenant(p_slug);
  v_s storefront_settings%ROWTYPE;
  v_sb storefront_branches%ROWTYPE;
  v_z delivery_zones%ROWTYPE;
  v_zone_ok boolean := false;
  v_branch uuid := nullif(p->>'branchId', '')::uuid;
  v_ful text := coalesce(nullif(p->>'fulfilment', ''), 'pickup');
  v_pay text := coalesce(nullif(p->>'paymentMode', ''), 'online');
  v_postal text := nullif(p->>'postalCode', '');
  v_currency text;
  v_problems jsonb := '[]'::jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_line jsonb;
  v_i int := -1;
  v_variant uuid;
  v_listing uuid;
  v_qty numeric;
  v_price bigint;
  v_sku text;
  v_desc text;
  v_avail numeric;
  v_ok boolean;
  v_mode text;
  v_items bigint := 0;
  v_fee bigint := 0;
  v_total bigint;
  v_fee_sku text;
  v_fee_name text;
  v_user users%ROWTYPE;
  v_order uuid;
  v_number text;
  v_customer uuid;
  v_n int := 0;
  v_hold timestamptz;
BEGIN
  IF v_t IS NULL THEN RAISE EXCEPTION 'store_unavailable' USING ERRCODE = 'AB000'; END IF;
  IF v_ful NOT IN ('pickup', 'delivery', 'courier') OR v_pay NOT IN ('online', 'at_pickup')
     OR jsonb_typeof(p->'lines') <> 'array' OR jsonb_array_length(p->'lines') NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000';
  END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(p->'lines') l) <>
     (SELECT count(DISTINCT coalesce(l->>'variantId', '') || '/' || coalesce(l->>'listingId', ''))
      FROM jsonb_array_elements(p->'lines') l) THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'an item is in the cart twice';
  END IF;
  SELECT * INTO v_s FROM storefront_settings s WHERE s.tenant_id = v_t;
  SELECT t.base_currency INTO v_currency FROM tenants t WHERE t.id = v_t;

  IF p_commit THEN
    IF app_user_id() IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING ERRCODE = 'AB000'; END IF;
    SELECT * INTO v_user FROM users u WHERE u.id = app_user_id();
    IF v_user.email_verified_at IS NULL THEN RAISE EXCEPTION 'email_not_verified' USING ERRCODE = 'AB000'; END IF;
    SELECT o.id INTO v_order FROM orders o
    WHERE o.buyer_user_id = v_user.id AND o.client_uuid = (p->>'clientUuid')::uuid;
    IF v_order IS NOT NULL THEN RETURN jsonb_build_object('orderId', v_order, 'repeat', true); END IF;
    -- One placement at a time per item, in a fixed order, so two buyers cannot both take the last one.
    PERFORM pg_advisory_xact_lock(hashtextextended(v_t::text || ':' || k, 0))
    FROM (SELECT coalesce(l->>'variantId', l->>'listingId') AS k FROM jsonb_array_elements(p->'lines') l ORDER BY 1) x;
  END IF;

  SELECT * INTO v_sb FROM storefront_branches sb WHERE sb.tenant_id = v_t AND sb.branch_id = v_branch AND sb.active;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'branch'; END IF;

  IF v_ful = 'pickup' THEN
    IF NOT v_sb.pickup THEN
      v_problems := v_problems || jsonb_build_object('line', NULL, 'code', 'pickup_unavailable',
        'message', 'This branch does not take pickup orders.');
    END IF;
  ELSE
    IF v_ful = 'delivery' AND NOT v_sb.delivery THEN
      v_problems := v_problems || jsonb_build_object('line', NULL, 'code', 'delivery_unavailable',
        'message', 'This branch does not deliver.');
    END IF;
    SELECT * INTO v_z FROM delivery_zones z WHERE z.tenant_id = v_t AND z.id = nullif(p->>'zoneId', '')::uuid
      AND z.branch_id = v_branch AND z.status = 'active' AND z.method = v_ful;
    IF NOT FOUND OR v_postal IS NULL THEN
      v_problems := v_problems || jsonb_build_object('line', NULL, 'code', 'zone_required',
        'message', 'Choose where it goes and enter the postal code.');
    ELSIF NOT app_zone_covers(v_z.postal_codes, v_postal) THEN
      v_problems := v_problems || jsonb_build_object('line', NULL, 'code', 'zone_not_covered',
        'message', format('%s does not cover postal code %s.', v_z.name, v_postal));
    ELSE
      v_zone_ok := true;
    END IF;
  END IF;

  IF v_pay = 'at_pickup' AND v_ful <> 'pickup' THEN
    v_problems := v_problems || jsonb_build_object('line', NULL, 'code', 'online_payment_required',
      'message', 'Deliveries and shipping are paid online.');
  ELSIF v_pay = 'at_pickup' AND NOT v_s.pay_at_pickup THEN
    v_problems := v_problems || jsonb_build_object('line', NULL, 'code', 'payment_unavailable',
      'message', 'This shop takes online payment only.');
  ELSIF v_pay = 'online' AND v_s.gateway_secret_enc IS NULL THEN
    v_problems := v_problems || jsonb_build_object('line', NULL, 'code', 'payment_unavailable',
      'message', 'This shop does not take online payment yet.');
  END IF;

  FOR v_line IN SELECT * FROM jsonb_array_elements(p->'lines') LOOP
    v_i := v_i + 1;
    v_variant := nullif(v_line->>'variantId', '')::uuid;
    v_listing := nullif(v_line->>'listingId', '')::uuid;
    v_qty := (v_line->>'quantity')::numeric;
    IF (v_variant IS NULL) = (v_listing IS NULL) OR v_qty IS NULL OR v_qty <= 0 OR v_qty > 999
       OR v_qty <> round(v_qty, 3) OR (v_listing IS NOT NULL AND v_qty <> trunc(v_qty)) THEN
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'cart line';
    END IF;
    v_ok := NULL; v_sku := ''; v_desc := 'Unknown item'; v_price := 0; v_mode := NULL;
    IF v_variant IS NOT NULL THEN
      SELECT v.sku,
             CASE WHEN v.name IS NULL OR v.name = '' OR v.name = pr.name THEN pr.name ELSE pr.name || ' – ' || v.name END,
             coalesce(bp.price, v.price),
             v.status = 'active' AND pr.status = 'active' AND pr.kind = 'product' AND coalesce(si.published, false)
      INTO v_sku, v_desc, v_price, v_ok
      FROM product_variants v JOIN products pr ON pr.id = v.product_id
      LEFT JOIN storefront_items si ON si.tenant_id = v.tenant_id AND si.product_id = pr.id
      LEFT JOIN variant_branch_prices bp ON bp.variant_id = v.id AND bp.branch_id = v_branch
      WHERE v.tenant_id = v_t AND v.id = v_variant;
      v_avail := coalesce((SELECT b.on_hand FROM inventory_balances b
                           WHERE b.variant_id = v_variant AND b.warehouse_id = v_sb.warehouse_id), 0)
                 - app_order_reserved(v_t, v_sb.warehouse_id, v_variant, NULL);
    ELSE
      SELECT l.code, l.name, l.price, l.status = 'active' AND coalesce(si.published, false), si.livestock_mode
      INTO v_sku, v_desc, v_price, v_ok, v_mode
      FROM species_listings l
      LEFT JOIN storefront_items si ON si.tenant_id = l.tenant_id AND si.listing_id = l.id
      WHERE l.tenant_id = v_t AND l.id = v_listing;
      v_avail := app_listing_saleable(v_t, v_sb.warehouse_id, v_listing)
                 - app_order_reserved(v_t, v_sb.warehouse_id, NULL, v_listing);
    END IF;
    IF NOT coalesce(v_ok, false) THEN
      v_problems := v_problems || jsonb_build_object('line', v_i, 'code', 'not_sold_online',
        'message', format('%s is not sold online.', v_desc));
    ELSIF v_avail < v_qty THEN
      v_problems := v_problems || jsonb_build_object('line', v_i, 'code', 'insufficient_stock',
        'message', CASE WHEN v_avail <= 0 THEN format('%s is sold out here.', v_desc)
                        ELSE format('Only %s of %s left here.', CASE WHEN v_avail = trunc(v_avail) THEN trunc(v_avail)::bigint::text
                                     ELSE rtrim(rtrim(v_avail::text, '0'), '.') END, v_desc) END);
    END IF;
    IF v_listing IS NOT NULL AND coalesce(v_ok, false) THEN
      IF v_ful = 'courier' THEN
        v_problems := v_problems || jsonb_build_object('line', v_i, 'code', 'livestock_not_by_courier',
          'message', format('%s cannot be shipped by courier. Choose pickup or the shop''s delivery.', v_desc));
      ELSIF v_ful = 'delivery' AND v_mode = 'pickup_only' THEN
        v_problems := v_problems || jsonb_build_object('line', v_i, 'code', 'livestock_pickup_only',
          'message', format('%s is for pickup only.', v_desc));
      ELSIF v_ful = 'delivery' AND v_zone_ok AND NOT v_z.livestock_allowed THEN
        v_problems := v_problems || jsonb_build_object('line', v_i, 'code', 'livestock_pickup_only',
          'message', format('Live animals are not delivered to %s. Choose pickup.', v_z.name));
      ELSIF v_ful = 'delivery' AND v_zone_ok AND v_listing = ANY (v_z.blocked_listing_ids) THEN
        v_problems := v_problems || jsonb_build_object('line', v_i, 'code', 'zone_blocked',
          'message', format('%s cannot be delivered to %s.', v_desc, v_z.name));
      END IF;
    END IF;
    v_items := v_items + round(v_qty * v_price)::bigint;
    v_lines := v_lines || jsonb_build_object(
      'kind', CASE WHEN v_listing IS NULL THEN 'product' ELSE 'livestock' END,
      'variantId', v_variant, 'listingId', v_listing, 'sku', v_sku, 'description', v_desc,
      'quantity', v_qty, 'unitPrice', v_price, 'lineTotal', round(v_qty * v_price)::bigint,
      'available', greatest(v_avail, 0));
  END LOOP;

  IF v_zone_ok THEN
    IF v_z.min_order IS NOT NULL AND v_items < v_z.min_order THEN
      v_problems := v_problems || jsonb_build_object('line', NULL, 'code', 'below_minimum',
        'message', format('%s needs an order of at least %s %s.', v_z.name, v_currency,
          to_char(v_z.min_order / 100.0, 'FM999,999,990.00')));
    END IF;
    v_fee := CASE WHEN v_z.free_over IS NOT NULL AND v_items >= v_z.free_over THEN 0 ELSE v_z.fee END;
    IF v_fee > 0 THEN
      SELECT v.sku, pr.name INTO v_fee_sku, v_fee_name FROM product_variants v JOIN products pr ON pr.id = v.product_id
      WHERE v.tenant_id = v_t AND v.id = v_s.fee_variant_id AND v.status = 'active' AND pr.status = 'active'
        AND pr.kind = 'service';
      IF v_fee_sku IS NULL THEN
        v_problems := v_problems || jsonb_build_object('line', NULL, 'code', 'delivery_unavailable',
          'message', 'The shop has not set up delivery fees yet.');
      END IF;
    END IF;
  END IF;
  v_total := v_items + v_fee;
  IF v_pay = 'online' AND v_total < 2000 THEN
    v_problems := v_problems || jsonb_build_object('line', NULL, 'code', 'below_online_minimum',
      'message', 'Online payment starts at 20.00. Add more or pay at pickup.');
  END IF;

  IF NOT p_commit OR jsonb_array_length(v_problems) > 0 THEN
    RETURN jsonb_build_object('lines', v_lines, 'itemsTotal', v_items, 'fee', v_fee, 'total', v_total,
      'currency', v_currency, 'problems', v_problems);
  END IF;

  -- Place it ------------------------------------------------------------------------------------------
  IF v_ful <> 'pickup' AND (jsonb_typeof(p->'address') <> 'object'
      OR p->'address'->>'postalCode' IS DISTINCT FROM v_postal) THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'address';
  END IF;
  SELECT k.customer_id INTO v_customer FROM customer_crm_links k
  WHERE k.tenant_id = v_t AND k.user_id = v_user.id AND k.status = 'linked' LIMIT 1;
  v_hold := CASE WHEN v_pay = 'online' THEN now() + make_interval(mins => v_s.checkout_hold_minutes)
                 ELSE now() + make_interval(days => v_s.pickup_hold_days) END;
  v_number := app_service_number(v_t, 'order', 'WEB');
  INSERT INTO orders (tenant_id, number, branch_id, warehouse_id, buyer_user_id, customer_id, client_uuid, status,
    fulfilment, zone_id, contact_name, contact_phone, contact_email, address, note, payment_mode, currency,
    items_total, fee, total, hold_until)
  VALUES (v_t, v_number, v_branch, v_sb.warehouse_id, v_user.id, v_customer, (p->>'clientUuid')::uuid,
    CASE WHEN v_pay = 'online' THEN 'awaiting_payment' ELSE 'placed' END, v_ful,
    CASE WHEN v_ful = 'pickup' THEN NULL ELSE v_z.id END,
    left(trim(p->>'contactName'), 120), left(trim(p->>'contactPhone'), 40), v_user.email,
    CASE WHEN v_ful = 'pickup' THEN NULL ELSE p->'address' END, left(nullif(trim(p->>'note'), ''), 500),
    v_pay, v_currency, v_items, v_fee, v_total, v_hold)
  RETURNING id INTO v_order;
  FOR v_line IN SELECT * FROM jsonb_array_elements(v_lines) LOOP
    v_n := v_n + 1;
    INSERT INTO order_items (tenant_id, order_id, line_no, kind, variant_id, listing_id, sku, description, quantity,
      unit_price, line_total)
    VALUES (v_t, v_order, v_n, v_line->>'kind', nullif(v_line->>'variantId', '')::uuid,
      nullif(v_line->>'listingId', '')::uuid, v_line->>'sku', v_line->>'description',
      (v_line->>'quantity')::numeric, (v_line->>'unitPrice')::bigint, (v_line->>'lineTotal')::bigint);
  END LOOP;
  IF v_fee > 0 THEN
    INSERT INTO order_items (tenant_id, order_id, line_no, kind, variant_id, sku, description, quantity, unit_price,
      line_total)
    VALUES (v_t, v_order, v_n + 1, 'fee', v_s.fee_variant_id, v_fee_sku,
      CASE WHEN v_ful = 'courier' THEN 'Shipping: ' ELSE 'Delivery: ' END || v_z.name, 1, v_fee, v_fee);
  END IF;
  INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (v_t, v_user.id, 'order.placed_online', 'order', v_order,
    jsonb_build_object('number', v_number, 'total', v_total, 'paymentMode', v_pay));
  RETURN jsonb_build_object('orderId', v_order, 'repeat', false);
END $$;
--> statement-breakpoint

-- Order changes: the timeline, the email (worker) and the buyer's in-app inbox, wherever they come from ------
CREATE FUNCTION app_order_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_slug text;
  v_shop text;
  v_title text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status = OLD.status THEN RETURN NEW; END IF;
  INSERT INTO order_events (tenant_id, order_id, status, note, actor_user_id)
  VALUES (NEW.tenant_id, NEW.id, NEW.status, CASE WHEN NEW.status = 'cancelled' THEN NEW.cancelled_reason END,
          app_user_id());
  IF NEW.status = 'awaiting_payment' THEN RETURN NEW; END IF;
  SELECT t.slug, s.display_name INTO v_slug, v_shop FROM tenants t JOIN storefront_settings s ON s.tenant_id = t.id
  WHERE t.id = NEW.tenant_id;
  INSERT INTO outbox_events (tenant_id, type, payload) VALUES (NEW.tenant_id, 'order.updated', jsonb_build_object(
    'orderId', NEW.id, 'number', NEW.number, 'status', NEW.status, 'fulfilment', NEW.fulfilment,
    'paymentStatus', NEW.payment_status, 'email', NEW.contact_email, 'name', NEW.contact_name,
    'shopName', v_shop, 'slug', v_slug, 'total', NEW.total, 'currency', NEW.currency,
    'reason', NEW.cancelled_reason));
  v_title := CASE NEW.status
    WHEN 'placed' THEN 'Order ' || NEW.number || ' placed'
    WHEN 'ready' THEN 'Order ' || NEW.number || ' is ready for pickup'
    WHEN 'dispatched' THEN 'Order ' || NEW.number || ' is on its way'
    WHEN 'delivered' THEN 'Order ' || NEW.number || ' delivered'
    WHEN 'cancelled' THEN 'Order ' || NEW.number || ' cancelled'
    WHEN 'expired' THEN 'Order ' || NEW.number || ' expired' END;
  IF v_title IS NOT NULL AND NOT (NEW.status = 'ready' AND NEW.fulfilment <> 'pickup') THEN
    INSERT INTO user_notifications (user_id, kind, title, body, data)
    VALUES (NEW.buyer_user_id, 'order', v_title, v_shop,
            jsonb_build_object('orderId', NEW.id, 'slug', v_slug, 'status', NEW.status));
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER orders_changed AFTER INSERT OR UPDATE OF status ON orders FOR EACH ROW EXECUTE FUNCTION app_order_changed();
--> statement-breakpoint

-- Staff changes (the application role; definer functions make the system's moves) -----------------------
CREATE FUNCTION app_guard_order() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user <> 'abos_app' THEN
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'awaiting_payment' AND NEW.status = 'cancelled')
    OR (OLD.status = 'placed' AND NEW.status IN ('preparing', 'ready', 'cancelled'))
    OR (OLD.status = 'preparing' AND NEW.status IN ('ready', 'cancelled'))
    OR (OLD.status = 'ready' AND NEW.status IN ('preparing', 'cancelled'))
    OR (OLD.status = 'dispatched' AND NEW.status = 'delivered')) THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000';
  END IF;
  IF NEW.payment_status <> OLD.payment_status
     AND NOT (OLD.payment_status = 'paid' AND NEW.payment_status = 'refunded' AND NEW.status = 'cancelled') THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'payment';
  END IF;
  IF NEW.status = 'cancelled' AND OLD.status <> 'cancelled' AND NEW.payment_status = 'paid' THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'refund the payment first';
  END IF;
  IF NEW.status = 'cancelled' AND OLD.status <> 'cancelled' THEN NEW.hold_until := NULL; END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER orders_guard BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION app_guard_order();
--> statement-breakpoint
CREATE FUNCTION app_guard_order_payment() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user = 'abos_app' AND NOT (
       (OLD.status = 'paid' AND NEW.status = 'refunded' AND NEW.refund_id IS NOT NULL AND NOT NEW.refund_due)
    OR (OLD.status = 'pending' AND NEW.status = 'expired')) THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER order_payments_guard BEFORE UPDATE ON order_payments FOR EACH ROW EXECUTE FUNCTION app_guard_order_payment();
--> statement-breakpoint

-- Payments (PayMongo) ---------------------------------------------------------------------------------------

-- The shop's gateway keys, still encrypted (the API and the worker hold the key). Callers: the buyer's
-- checkout, the webhook and the worker; nothing here is readable without that key.
CREATE FUNCTION app_store_gateway(p_tenant uuid) RETURNS TABLE (secret_enc text, webhook_secret_enc text,
  live boolean, methods text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.gateway_secret_enc, s.gateway_webhook_secret_enc, s.gateway_live, s.gateway_methods
  FROM storefront_settings s WHERE s.tenant_id = p_tenant AND s.gateway_secret_enc IS NOT NULL
$$;
--> statement-breakpoint
-- What the buyer's checkout needs: the order (theirs, awaiting payment, still held) and its lines.
CREATE FUNCTION app_order_checkout(p_order uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_o orders%ROWTYPE;
  v jsonb;
BEGIN
  IF app_user_id() IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING ERRCODE = 'AB000'; END IF;
  SELECT * INTO v_o FROM orders o WHERE o.id = p_order AND o.buyer_user_id = app_user_id();
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000'; END IF;
  IF v_o.status <> 'awaiting_payment' OR v_o.hold_until <= now() THEN
    RAISE EXCEPTION 'order_not_payable' USING ERRCODE = 'AB000';
  END IF;
  SELECT jsonb_build_object('tenantId', v_o.tenant_id, 'orderId', v_o.id, 'number', v_o.number,
    'total', v_o.total, 'currency', v_o.currency, 'holdUntil', v_o.hold_until,
    'contactName', v_o.contact_name, 'contactEmail', v_o.contact_email, 'contactPhone', v_o.contact_phone,
    'slug', t.slug, 'shopName', s.display_name,
    'lines', (SELECT jsonb_agg(jsonb_build_object('description', i.description, 'quantity', i.quantity,
        'unitPrice', i.unit_price, 'lineTotal', i.line_total) ORDER BY i.line_no)
      FROM order_items i WHERE i.order_id = v_o.id),
    'pending', (SELECT jsonb_build_object('checkoutId', op.checkout_id, 'checkoutUrl', op.checkout_url)
      FROM order_payments op WHERE op.order_id = v_o.id AND op.status = 'pending'
      ORDER BY op.created_at DESC LIMIT 1))
  INTO v FROM tenants t JOIN storefront_settings s ON s.tenant_id = t.id WHERE t.id = v_o.tenant_id;
  RETURN v;
END $$;
--> statement-breakpoint
-- Records the checkout the API opened at PayMongo for the buyer's order; earlier pending ones are dropped.
CREATE FUNCTION app_order_payment_open(p_order uuid, p_checkout text, p_url text, p_amount bigint) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_o orders%ROWTYPE;
  v_id uuid;
BEGIN
  IF app_user_id() IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING ERRCODE = 'AB000'; END IF;
  SELECT * INTO v_o FROM orders o WHERE o.id = p_order AND o.buyer_user_id = app_user_id() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000'; END IF;
  IF v_o.status <> 'awaiting_payment' OR p_amount <> v_o.total THEN
    RAISE EXCEPTION 'order_not_payable' USING ERRCODE = 'AB000';
  END IF;
  UPDATE order_payments SET status = 'expired' WHERE order_id = p_order AND status = 'pending';
  INSERT INTO order_payments (tenant_id, order_id, checkout_id, checkout_url, amount)
  VALUES (v_o.tenant_id, p_order, p_checkout, p_url, p_amount) RETURNING id INTO v_id;
  RETURN v_id;
END $$;
--> statement-breakpoint
-- A checkout's outcome as PayMongo reports it when the API or the worker reads the session with the
-- shop's own secret key (a webhook only prompts that read). The checkout must be the shop's. Paid: the order is placed, or, if it expired or was cancelled meanwhile,
-- the payment is marked for refund. Answers { orderId, tenantId, outcome }.
CREATE FUNCTION app_order_payment_result(p_tenant uuid, p_checkout text, p_paid boolean, p_payment_id text, p_method text,
  p_amount bigint, p_fee bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_p order_payments%ROWTYPE;
  v_o orders%ROWTYPE;
  v_outcome text;
BEGIN
  SELECT * INTO v_p FROM order_payments op WHERE op.provider = 'paymongo' AND op.checkout_id = p_checkout AND op.tenant_id = p_tenant FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'unknown'); END IF;
  SELECT * INTO v_o FROM orders o WHERE o.id = v_p.order_id FOR UPDATE;
  IF v_p.status IN ('paid', 'refunded') THEN
    v_outcome := 'already';
  ELSIF NOT p_paid THEN
    IF v_p.status = 'pending' THEN UPDATE order_payments SET status = 'expired' WHERE id = v_p.id; END IF;
    v_outcome := 'not_paid';
  ELSE
    IF p_payment_id IS NULL OR p_amount IS NULL THEN
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'payment';
    END IF;
    IF v_o.status = 'awaiting_payment' AND p_amount = v_o.total AND v_o.payment_status = 'unpaid' THEN
      UPDATE order_payments SET status = 'paid', payment_id = p_payment_id, method = p_method,
        provider_fee = p_fee, paid_at = now() WHERE id = v_p.id;
      UPDATE orders SET status = 'placed', payment_status = 'paid', hold_until = NULL WHERE id = v_o.id;
      v_outcome := 'placed';
    ELSE
      UPDATE order_payments SET status = 'paid', payment_id = p_payment_id, method = p_method,
        provider_fee = p_fee, paid_at = now(), refund_due = true WHERE id = v_p.id;
      v_outcome := 'refund_due';
    END IF;
    INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, metadata)
    VALUES (v_o.tenant_id, NULL, 'order.payment_received', 'order', v_o.id,
      jsonb_build_object('checkoutId', p_checkout, 'paymentId', p_payment_id, 'amount', p_amount,
        'method', p_method, 'outcome', v_outcome));
  END IF;
  RETURN jsonb_build_object('orderId', v_o.id, 'tenantId', v_o.tenant_id, 'outcome', v_outcome);
END $$;
--> statement-breakpoint

-- The buyer -------------------------------------------------------------------------------------------------

CREATE FUNCTION app_my_order(p_order uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v jsonb;
BEGIN
  IF app_user_id() IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING ERRCODE = 'AB000'; END IF;
  SELECT jsonb_build_object('id', o.id, 'number', o.number, 'status', o.status, 'fulfilment', o.fulfilment,
    'paymentMode', o.payment_mode, 'paymentStatus', o.payment_status,
    'branch', jsonb_build_object('id', b.id, 'name', b.name),
    'zone', CASE WHEN z.id IS NULL THEN NULL ELSE jsonb_build_object('id', z.id, 'name', z.name) END,
    'contactName', o.contact_name, 'contactPhone', o.contact_phone, 'contactEmail', o.contact_email,
    'address', o.address, 'note', o.note, 'trackingNote', o.tracking_note, 'currency', o.currency,
    'itemsTotal', o.items_total, 'fee', o.fee, 'total', o.total, 'holdUntil', o.hold_until,
    'createdAt', o.created_at,
    'lines', (SELECT jsonb_agg(jsonb_build_object('id', i.id, 'lineNo', i.line_no, 'kind', i.kind,
        'variantId', i.variant_id, 'listingId', i.listing_id, 'sku', i.sku, 'description', i.description,
        'quantity', i.quantity, 'unitPrice', i.unit_price, 'lineTotal', i.line_total) ORDER BY i.line_no)
      FROM order_items i WHERE i.order_id = o.id),
    'events', (SELECT jsonb_agg(jsonb_build_object('status', e.status, 'note', e.note, 'at', e.created_at,
        'by', NULL) ORDER BY e.created_at, e.id) FROM order_events e WHERE e.order_id = o.id),
    'shop', jsonb_build_object('slug', t.slug, 'name', s.display_name),
    'checkoutUrl', CASE WHEN o.status = 'awaiting_payment' AND o.hold_until > now() THEN
      (SELECT op.checkout_url FROM order_payments op WHERE op.order_id = o.id AND op.status = 'pending'
       ORDER BY op.created_at DESC LIMIT 1) END,
    'cancellable', o.payment_status = 'unpaid' AND o.status IN ('awaiting_payment', 'placed'))
  INTO v
  FROM orders o JOIN branches b ON b.id = o.branch_id JOIN tenants t ON t.id = o.tenant_id
  JOIN storefront_settings s ON s.tenant_id = o.tenant_id
  LEFT JOIN delivery_zones z ON z.id = o.zone_id
  WHERE o.id = p_order AND o.buyer_user_id = app_user_id();
  IF v IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000'; END IF;
  RETURN v;
END $$;
--> statement-breakpoint
CREATE FUNCTION app_my_orders(p_slug text, p_before uuid, p_limit int) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v jsonb;
BEGIN
  IF app_user_id() IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING ERRCODE = 'AB000'; END IF;
  SELECT coalesce(jsonb_agg(x.j ORDER BY x.id DESC), '[]'::jsonb) INTO v FROM (
    SELECT o.id, jsonb_build_object('id', o.id, 'number', o.number,
      'shop', jsonb_build_object('slug', t.slug, 'name', s.display_name), 'status', o.status,
      'fulfilment', o.fulfilment, 'total', o.total, 'currency', o.currency, 'createdAt', o.created_at) AS j
    FROM orders o JOIN tenants t ON t.id = o.tenant_id JOIN storefront_settings s ON s.tenant_id = o.tenant_id
    WHERE o.buyer_user_id = app_user_id() AND (p_slug IS NULL OR t.slug = lower(p_slug))
      AND (p_before IS NULL OR o.id < p_before)
    ORDER BY o.id DESC LIMIT p_limit) x;
  RETURN v;
END $$;
--> statement-breakpoint
-- The buyer cancels an order not paid yet. Answers the checkouts still open, for the API to expire.
CREATE FUNCTION app_my_order_cancel(p_order uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_o orders%ROWTYPE;
  v jsonb;
BEGIN
  IF app_user_id() IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING ERRCODE = 'AB000'; END IF;
  SELECT * INTO v_o FROM orders o WHERE o.id = p_order AND o.buyer_user_id = app_user_id() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000'; END IF;
  IF v_o.payment_status <> 'unpaid' OR v_o.status NOT IN ('awaiting_payment', 'placed') THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000';
  END IF;
  SELECT coalesce(jsonb_agg(op.checkout_id), '[]'::jsonb) INTO v FROM order_payments op
  WHERE op.order_id = p_order AND op.status = 'pending';
  UPDATE order_payments SET status = 'expired' WHERE order_id = p_order AND status = 'pending';
  UPDATE orders SET status = 'cancelled', cancelled_reason = 'Cancelled by the customer', hold_until = NULL
  WHERE id = p_order;
  INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (v_o.tenant_id, app_user_id(), 'order.cancelled_by_customer', 'order', p_order, '{}'::jsonb);
  RETURN jsonb_build_object('tenantId', v_o.tenant_id, 'checkouts', v);
END $$;
--> statement-breakpoint

-- The worker: unpaid orders past their hold ------------------------------------------------------------------

CREATE FUNCTION app_orders_due(p_limit int) RETURNS TABLE (order_id uuid, tenant_id uuid, payment_mode text,
  checkouts text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF app_user_id() IS NOT NULL THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000'; END IF;
  RETURN QUERY
    SELECT o.id, o.tenant_id, o.payment_mode,
      coalesce((SELECT array_agg(op.checkout_id) FROM order_payments op
                WHERE op.order_id = o.id AND op.status = 'pending'), '{}'::text[])
    FROM orders o
    WHERE o.status IN ('awaiting_payment', 'placed', 'preparing', 'ready') AND o.payment_status = 'unpaid'
      AND o.hold_until IS NOT NULL AND o.hold_until <= now()
    ORDER BY o.hold_until LIMIT p_limit;
END $$;
--> statement-breakpoint
CREATE FUNCTION app_order_expire(p_order uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_o orders%ROWTYPE;
BEGIN
  IF app_user_id() IS NOT NULL THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000'; END IF;
  SELECT * INTO v_o FROM orders o WHERE o.id = p_order FOR UPDATE;
  IF NOT FOUND OR v_o.status NOT IN ('awaiting_payment', 'placed', 'preparing', 'ready')
     OR v_o.payment_status <> 'unpaid' OR v_o.hold_until IS NULL OR v_o.hold_until > now() THEN
    RETURN false;
  END IF;
  UPDATE order_payments SET status = 'expired' WHERE order_id = p_order AND status = 'pending';
  UPDATE orders SET status = 'expired', hold_until = NULL WHERE id = p_order;
  INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (v_o.tenant_id, NULL, 'order.expired', 'order', p_order,
    jsonb_build_object('paymentMode', v_o.payment_mode));
  RETURN true;
END $$;
--> statement-breakpoint

-- Handing an order over at the till ------------------------------------------------------------------------

ALTER TABLE sale_lines ADD CONSTRAINT sale_lines_order_item_fk FOREIGN KEY (tenant_id, order_item_id)
  REFERENCES order_items (tenant_id, id);
--> statement-breakpoint
ALTER TABLE sale_lines ADD CONSTRAINT sale_lines_order_item_check CHECK (order_item_id IS NULL OR service_bill_line_id IS NULL);
--> statement-breakpoint
CREATE INDEX sale_lines_order_item_idx ON sale_lines (tenant_id, order_item_id) WHERE order_item_id IS NOT NULL;
--> statement-breakpoint
-- A sale line of an order: the order is open (and paid, if paid online), at the sale's warehouse, and
-- the line sells what was ordered at the ordered price.
CREATE FUNCTION app_guard_sale_order_line() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_i order_items%ROWTYPE;
  v_o orders%ROWTYPE;
BEGIN
  IF NEW.order_item_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO v_i FROM order_items i WHERE i.id = NEW.order_item_id AND i.tenant_id = NEW.tenant_id;
  SELECT * INTO v_o FROM orders o WHERE o.id = v_i.order_id;
  IF v_o.status NOT IN ('placed', 'preparing', 'ready') THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000', DETAIL = 'the order is not waiting at the till';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM sales s WHERE s.id = NEW.sale_id AND s.warehouse_id = v_o.warehouse_id)
     OR NEW.unit_price <> v_i.unit_price
     OR (v_i.listing_id IS NOT NULL AND NEW.listing_id IS DISTINCT FROM v_i.listing_id)
     OR (v_i.listing_id IS NULL AND NEW.variant_id IS DISTINCT FROM v_i.variant_id) THEN
    RAISE EXCEPTION 'order_mismatch' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER sale_lines_order_guard BEFORE INSERT ON sale_lines FOR EACH ROW EXECUTE FUNCTION app_guard_sale_order_line();
--> statement-breakpoint
-- Marks the order handed over by the sale: every item carried whole, the customer the order's, and the
-- "online" payment exactly what was paid online. Pickup orders complete; deliveries go out.
CREATE FUNCTION app_order_handover(p_order uuid, p_sale uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_o orders%ROWTYPE;
  v_s sales%ROWTYPE;
  v_online bigint;
  v_expected bigint;
  v_status text;
BEGIN
  IF app_tenant_id() IS NULL OR NOT app_can('pos.sell', 'pos') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  SELECT * INTO v_o FROM orders o WHERE o.id = p_order AND o.tenant_id = app_tenant_id() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000'; END IF;
  IF v_o.status NOT IN ('placed', 'preparing', 'ready') THEN RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000'; END IF;
  SELECT * INTO v_s FROM sales s WHERE s.id = p_sale AND s.tenant_id = v_o.tenant_id;
  IF NOT FOUND OR v_s.status <> 'completed' OR v_s.warehouse_id <> v_o.warehouse_id
     OR (v_o.customer_id IS NOT NULL AND v_s.customer_id IS DISTINCT FROM v_o.customer_id) THEN
    RAISE EXCEPTION 'order_mismatch' USING ERRCODE = 'AB000';
  END IF;
  -- Every item, exactly its quantity; and no line of another order on this sale.
  IF EXISTS (
    SELECT 1 FROM order_items i
    LEFT JOIN (SELECT sl.order_item_id, sum(sl.quantity) AS q FROM sale_lines sl
               WHERE sl.sale_id = p_sale AND sl.order_item_id IS NOT NULL GROUP BY sl.order_item_id) x
      ON x.order_item_id = i.id
    WHERE i.order_id = p_order AND coalesce(x.q, 0) <> i.quantity)
  OR EXISTS (
    SELECT 1 FROM sale_lines sl JOIN order_items i ON i.id = sl.order_item_id
    WHERE sl.sale_id = p_sale AND i.order_id <> p_order) THEN
    RAISE EXCEPTION 'order_mismatch' USING ERRCODE = 'AB000';
  END IF;
  SELECT coalesce(sum(sp.amount), 0) INTO v_online FROM sale_payments sp WHERE sp.sale_id = p_sale AND sp.method = 'online';
  v_expected := CASE WHEN v_o.payment_mode = 'online' AND v_o.payment_status = 'paid' THEN v_o.total ELSE 0 END;
  IF v_online <> v_expected OR (v_o.payment_mode = 'online' AND v_o.payment_status <> 'paid') THEN
    RAISE EXCEPTION 'order_mismatch' USING ERRCODE = 'AB000', DETAIL = 'online payment';
  END IF;
  v_status := CASE WHEN v_o.fulfilment = 'pickup' THEN 'completed' ELSE 'dispatched' END;
  UPDATE orders SET status = v_status, sale_id = p_sale, payment_status = 'paid', hold_until = NULL WHERE id = p_order;
  INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (v_o.tenant_id, app_user_id(), 'order.handed_over', 'order', p_order, jsonb_build_object('saleId', p_sale));
  RETURN v_status;
END $$;
--> statement-breakpoint
-- An "online" payment is only ever an order's money, on the sale that hands that order over (checked when
-- the transaction commits, after the handover).
CREATE FUNCTION app_check_online_payment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.method = 'online' AND NOT EXISTS (
    SELECT 1 FROM orders o WHERE o.sale_id = NEW.sale_id AND o.tenant_id = NEW.tenant_id
      AND o.payment_mode = 'online' AND o.payment_status = 'paid' AND o.total = NEW.amount) THEN
    RAISE EXCEPTION 'order_mismatch' USING ERRCODE = 'AB000', DETAIL = 'online payment without its order';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sale_payments_online_check AFTER INSERT ON sale_payments DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW.method = 'online') EXECUTE FUNCTION app_check_online_payment();
--> statement-breakpoint
-- A voided sale puts its order back at the till (ready), unpaid again if it was to be paid at pickup.
CREATE FUNCTION app_order_reopen() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.status = 'voided' AND OLD.status <> 'voided' THEN
    UPDATE orders o SET status = 'ready', sale_id = NULL,
      payment_status = CASE WHEN o.payment_mode = 'at_pickup' THEN 'unpaid' ELSE o.payment_status END,
      hold_until = CASE WHEN o.payment_mode = 'at_pickup'
        THEN now() + make_interval(days => (SELECT s.pickup_hold_days FROM storefront_settings s WHERE s.tenant_id = o.tenant_id))
        END
    WHERE o.sale_id = NEW.id AND o.tenant_id = NEW.tenant_id;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER sales_order_reopen AFTER UPDATE OF status ON sales FOR EACH ROW EXECUTE FUNCTION app_order_reopen();
--> statement-breakpoint

-- Finance: "Online payments receivable" (1105), where the till's "online" payments land ------------------------
CREATE FUNCTION app_seed_commerce_accounts(p_tenant uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM gl_accounts g WHERE g.tenant_id = p_tenant AND g.system_key = 'online_receivables') THEN
    INSERT INTO gl_accounts (tenant_id, code, name, type, subtype, system_key)
    VALUES (p_tenant,
            CASE WHEN EXISTS (SELECT 1 FROM gl_accounts g WHERE g.tenant_id = p_tenant AND g.code = '1105')
                 THEN '1105-OP' ELSE '1105' END,
            'Online payments receivable', app_account_type('receivable'), 'receivable', 'online_receivables');
  END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION app_seed_commerce_trigger() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM app_seed_commerce_accounts(NEW.id);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER tenants_seed_commerce AFTER INSERT ON tenants FOR EACH ROW EXECUTE FUNCTION app_seed_commerce_trigger();
--> statement-breakpoint
SELECT app_seed_commerce_accounts(id) FROM tenants;
--> statement-breakpoint

-- Grants ----------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION app_order_reserved(uuid, uuid, uuid, uuid), app_listing_saleable(uuid, uuid, uuid),
  app_store_tenant(text), app_store_info(text), app_store_catalog(text, uuid, text, uuid, text, boolean, text, uuid, int),
  app_store_item(text, uuid, text, uuid), app_store_check(text, jsonb, boolean), app_store_gateway(uuid),
  app_order_checkout(uuid), app_order_payment_open(uuid, text, text, bigint),
  app_order_payment_result(uuid, text, boolean, text, text, bigint, bigint), app_my_order(uuid),
  app_my_orders(text, uuid, int), app_my_order_cancel(uuid), app_orders_due(int), app_order_expire(uuid),
  app_order_handover(uuid, uuid), app_seed_commerce_accounts(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_zone_covers(text[], text), app_order_reserved(uuid, uuid, uuid, uuid),
  app_listing_saleable(uuid, uuid, uuid), app_store_tenant(text), app_store_info(text),
  app_store_catalog(text, uuid, text, uuid, text, boolean, text, uuid, int), app_store_item(text, uuid, text, uuid),
  app_store_check(text, jsonb, boolean), app_store_gateway(uuid), app_order_checkout(uuid),
  app_order_payment_open(uuid, text, text, bigint), app_order_payment_result(uuid, text, boolean, text, text, bigint, bigint),
  app_my_order(uuid), app_my_orders(text, uuid, int), app_my_order_cancel(uuid), app_orders_due(int),
  app_order_expire(uuid), app_order_handover(uuid, uuid) TO abos_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON storefront_settings, storefront_branches, delivery_zones, storefront_items TO abos_app;
--> statement-breakpoint
GRANT SELECT ON orders, order_items, order_payments TO abos_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON order_events TO abos_app;
--> statement-breakpoint
GRANT UPDATE (status, tracking_note, cancelled_reason, payment_status, hold_until, updated_at) ON orders TO abos_app;
--> statement-breakpoint
GRANT UPDATE (status, refund_id, refunded_at, refund_due, updated_at) ON order_payments TO abos_app;
--> statement-breakpoint

-- Row-level security ----------------------------------------------------------------------------------------
ALTER TABLE storefront_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY storefront_settings_select ON storefront_settings FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY storefront_settings_insert ON storefront_settings FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('storefront.manage', 'ecommerce'));
--> statement-breakpoint
CREATE POLICY storefront_settings_update ON storefront_settings FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('storefront.manage', 'ecommerce')) WITH CHECK (tenant_id = app_tenant_id() AND app_can('storefront.manage', 'ecommerce'));
--> statement-breakpoint
ALTER TABLE storefront_branches ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY storefront_branches_select ON storefront_branches FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY storefront_branches_insert ON storefront_branches FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('storefront.manage', 'ecommerce'));
--> statement-breakpoint
CREATE POLICY storefront_branches_update ON storefront_branches FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('storefront.manage', 'ecommerce')) WITH CHECK (tenant_id = app_tenant_id() AND app_can('storefront.manage', 'ecommerce'));
--> statement-breakpoint
ALTER TABLE delivery_zones ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY delivery_zones_select ON delivery_zones FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY delivery_zones_insert ON delivery_zones FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('storefront.manage', 'ecommerce'));
--> statement-breakpoint
CREATE POLICY delivery_zones_update ON delivery_zones FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('storefront.manage', 'ecommerce')) WITH CHECK (tenant_id = app_tenant_id() AND app_can('storefront.manage', 'ecommerce'));
--> statement-breakpoint
ALTER TABLE storefront_items ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY storefront_items_select ON storefront_items FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY storefront_items_insert ON storefront_items FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('storefront.manage', 'ecommerce'));
--> statement-breakpoint
CREATE POLICY storefront_items_update ON storefront_items FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('storefront.manage', 'ecommerce')) WITH CHECK (tenant_id = app_tenant_id() AND app_can('storefront.manage', 'ecommerce'));
--> statement-breakpoint
-- Orders carry buyers' contact details: only people who handle orders or sell at the till see them.
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY orders_select ON orders FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member() AND (app_has_permission('orders.read') OR app_has_permission('pos.sell')));
--> statement-breakpoint
CREATE POLICY orders_update ON orders FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('orders.manage', 'ecommerce')) WITH CHECK (tenant_id = app_tenant_id() AND app_can('orders.manage', 'ecommerce'));
--> statement-breakpoint
ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY order_items_select ON order_items FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member() AND (app_has_permission('orders.read') OR app_has_permission('pos.sell')));
--> statement-breakpoint
ALTER TABLE order_payments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY order_payments_select ON order_payments FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member() AND (app_has_permission('orders.read') OR app_has_permission('pos.sell')));
--> statement-breakpoint
CREATE POLICY order_payments_update ON order_payments FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('orders.manage', 'ecommerce')) WITH CHECK (tenant_id = app_tenant_id() AND app_can('orders.manage', 'ecommerce'));
--> statement-breakpoint
ALTER TABLE order_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY order_events_select ON order_events FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member() AND (app_has_permission('orders.read') OR app_has_permission('pos.sell')));
--> statement-breakpoint
CREATE POLICY order_events_insert ON order_events FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND actor_user_id = app_user_id() AND app_can('orders.manage', 'ecommerce'))
