-- Wholesale and app ordering (Milestone 11c, ADR-040): invited wholesale buyers order for a wholesale
-- customer at its price list's prices; their orders are submitted, hold stock, and wait for the shop to
-- confirm them (quantities may be lowered); orders on account are charged at the till with the account
-- tender. Orders from the customer app carry channel 'app'. In-app notifications other than reminders
-- are claimed by the worker for push.

ALTER TABLE orders ADD CONSTRAINT orders_wholesale_buyer_fk FOREIGN KEY (tenant_id, wholesale_buyer_id)
  REFERENCES wholesale_buyers (tenant_id, id);
--> statement-breakpoint
CREATE INDEX orders_wholesale_buyer_idx ON orders (tenant_id, wholesale_buyer_id) WHERE wholesale_buyer_id IS NOT NULL;
--> statement-breakpoint

-- Helpers -------------------------------------------------------------------------------------------------

-- The signed-in person's active wholesale buyer row at a shop (the customer active, the plan with
-- wholesale), or nothing.
CREATE FUNCTION app_wholesale_buyer_of(p_tenant uuid, p_user uuid) RETURNS TABLE (buyer_id uuid, customer_id uuid,
  customer_name text, price_list_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT wb.id, c.id, c.name,
         (SELECT pl.id FROM price_lists pl WHERE pl.id = c.price_list_id AND pl.status = 'active')
  FROM wholesale_buyers wb JOIN customers c ON c.id = wb.customer_id AND c.tenant_id = wb.tenant_id
  WHERE p_user IS NOT NULL AND wb.tenant_id = p_tenant AND wb.user_id = p_user AND wb.status = 'active'
    AND c.status = 'active' AND app_feature_enabled(p_tenant, 'wholesale')
$$;
--> statement-breakpoint
-- The unit price for a quantity on a price list: the highest tier it reaches, else the branch price
-- (wholesaleUnitPrice in @abos/contracts; the till's rule, ADR-024).
CREATE FUNCTION app_wholesale_price(p_list uuid, p_variant uuid, p_qty numeric, p_branch_price bigint) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce((SELECT i.price FROM price_list_items i
                   WHERE p_list IS NOT NULL AND i.price_list_id = p_list AND i.variant_id = p_variant
                     AND i.min_quantity <= p_qty
                   ORDER BY i.min_quantity DESC LIMIT 1), p_branch_price)
$$;
--> statement-breakpoint
-- Credit left for orders on account (creditAvailable in @abos/contracts): the limit less what the
-- customer owes and what other open orders on account hold. Null without credit.
CREATE FUNCTION app_order_credit_available(p_tenant uuid, p_customer uuid, p_except uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN c.credit_limit IS NULL OR c.credit_limit <= 0 OR c.credit_hold OR c.status <> 'active'
              OR NOT app_feature_enabled(p_tenant, 'wholesale') THEN NULL
    ELSE greatest(c.credit_limit - coalesce((SELECT b.account FROM customer_balances b WHERE b.customer_id = c.id), 0)
      - coalesce((SELECT sum(o.total) FROM orders o
                  WHERE o.tenant_id = p_tenant AND o.customer_id = c.id AND o.payment_mode = 'account'
                    AND o.status IN ('submitted', 'placed', 'preparing', 'ready')
                    AND (p_except IS NULL OR o.id <> p_except)), 0), 0)::bigint END
  FROM customers c WHERE c.tenant_id = p_tenant AND c.id = p_customer
$$;
--> statement-breakpoint
-- Open orders hold their stock; submitted wholesale orders too.
CREATE OR REPLACE FUNCTION app_order_reserved(p_tenant uuid, p_warehouse uuid, p_variant uuid, p_listing uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(sum(i.quantity), 0) FROM order_items i JOIN orders o ON o.id = i.order_id
  WHERE o.tenant_id = p_tenant AND o.warehouse_id = p_warehouse
    AND o.status IN ('submitted', 'awaiting_payment', 'placed', 'preparing', 'ready') AND i.kind <> 'fee'
    AND ((p_variant IS NOT NULL AND i.variant_id = p_variant) OR (p_listing IS NOT NULL AND i.listing_id = p_listing))
$$;
--> statement-breakpoint

-- The storefront with wholesale prices ------------------------------------------------------------------------

DROP FUNCTION app_store_catalog(text, uuid, text, uuid, text, boolean, text, uuid, int);
--> statement-breakpoint
-- Published products and listings at a branch, by name. With p_wholesale, the signed-in buyer's
-- business price list gives wholesaleFrom (refused when the person is not a wholesale buyer here).
CREATE FUNCTION app_store_catalog(p_slug text, p_branch uuid, p_kind text, p_category uuid, p_q text,
  p_featured boolean, p_after_name text, p_after_id uuid, p_limit int, p_wholesale boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_t uuid := app_store_tenant(p_slug);
  v_wh uuid;
  v_list uuid;
  v jsonb;
BEGIN
  IF v_t IS NULL THEN RAISE EXCEPTION 'store_unavailable' USING ERRCODE = 'AB000'; END IF;
  SELECT sb.warehouse_id INTO v_wh FROM storefront_branches sb
  WHERE sb.tenant_id = v_t AND sb.branch_id = p_branch AND sb.active;
  IF v_wh IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'branch'; END IF;
  IF p_wholesale THEN
    SELECT w.price_list_id INTO v_list FROM app_wholesale_buyer_of(v_t, app_user_id()) w;
    IF NOT FOUND THEN RAISE EXCEPTION 'wholesale_unavailable' USING ERRCODE = 'AB000'; END IF;
  END IF;
  WITH items AS (
    SELECT 'product'::text AS kind, p.id, p.name, c.name AS category, p.category_id, si.featured,
      (SELECT min(coalesce(bp.price, v.price)) FROM product_variants v
       LEFT JOIN variant_branch_prices bp ON bp.variant_id = v.id AND bp.branch_id = p_branch
       WHERE v.product_id = p.id AND v.status = 'active') AS price_from,
      CASE WHEN v_list IS NULL THEN NULL ELSE
        (SELECT min(i.price) FROM price_list_items i JOIN product_variants v ON v.id = i.variant_id
         WHERE i.price_list_id = v_list AND v.product_id = p.id AND v.status = 'active') END AS wholesale_from,
      EXISTS (SELECT 1 FROM product_variants v JOIN inventory_balances b ON b.variant_id = v.id AND b.warehouse_id = v_wh
              WHERE v.product_id = p.id AND v.status = 'active'
                AND b.on_hand - app_order_reserved(v_t, v_wh, v.id, NULL) > 0) AS available,
      (SELECT i.storage_key FROM product_images i WHERE i.product_id = p.id ORDER BY i.sort_order LIMIT 1) AS image_key,
      p.name || ' ' || coalesce(p.brand, '') || ' ' || coalesce(p.description, '') AS haystack
    FROM storefront_items si JOIN products p ON p.id = si.product_id
    LEFT JOIN product_categories c ON c.id = p.category_id
    WHERE si.tenant_id = v_t AND si.published AND p.status = 'active' AND p.kind = 'product'
    UNION ALL
    SELECT 'livestock', l.id, l.name, NULL, NULL, si.featured, l.price, NULL,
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
    'priceFrom', price_from, 'wholesaleFrom', wholesale_from, 'available', available, 'imageKey', image_key,
    'featured', featured)
    ORDER BY name, id), '[]'::jsonb) INTO v FROM page;
  RETURN v;
END $$;
--> statement-breakpoint
DROP FUNCTION app_store_item(text, uuid, text, uuid);
--> statement-breakpoint
CREATE FUNCTION app_store_item(p_slug text, p_branch uuid, p_kind text, p_id uuid, p_wholesale boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_t uuid := app_store_tenant(p_slug);
  v_wh uuid;
  v_list uuid;
  v jsonb;
BEGIN
  IF v_t IS NULL THEN RAISE EXCEPTION 'store_unavailable' USING ERRCODE = 'AB000'; END IF;
  SELECT sb.warehouse_id INTO v_wh FROM storefront_branches sb
  WHERE sb.tenant_id = v_t AND sb.branch_id = p_branch AND sb.active;
  IF v_wh IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000', DETAIL = 'branch'; END IF;
  IF p_wholesale THEN
    SELECT w.price_list_id INTO v_list FROM app_wholesale_buyer_of(v_t, app_user_id()) w;
    IF NOT FOUND THEN RAISE EXCEPTION 'wholesale_unavailable' USING ERRCODE = 'AB000'; END IF;
  END IF;
  IF p_kind = 'product' THEN
    SELECT jsonb_build_object('kind', 'product', 'id', p.id, 'name', p.name, 'description', p.description,
      'onlineNote', si.online_note, 'category', c.name,
      'imageKeys', coalesce((SELECT jsonb_agg(i.storage_key ORDER BY i.sort_order) FROM product_images i
                             WHERE i.product_id = p.id), '[]'::jsonb),
      'variants', coalesce((SELECT jsonb_agg(jsonb_build_object('variantId', v.id, 'sku', v.sku, 'name', coalesce(v.name, p.name),
          'price', coalesce(bp.price, v.price),
          'available', greatest(coalesce(b.on_hand, 0) - app_order_reserved(v_t, v_wh, v.id, NULL), 0),
          'tiers', coalesce((SELECT jsonb_agg(jsonb_build_object('minQuantity', i.min_quantity, 'price', i.price)
                               ORDER BY i.min_quantity)
                             FROM price_list_items i WHERE v_list IS NOT NULL AND i.price_list_id = v_list
                               AND i.variant_id = v.id), '[]'::jsonb)) ORDER BY v.sku)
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

-- The cart check, now also for wholesale orders and the app's channel -----------------------------------------
-- p: { branchId, fulfilment, zoneId, postalCode, paymentMode, wholesale, lines: [{ variantId | listingId, quantity }],
--      and when placing: clientUuid, contactName, contactPhone, address, note, channel }.
CREATE OR REPLACE FUNCTION app_store_check(p_slug text, p jsonb, p_commit boolean) RETURNS jsonb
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
  v_wholesale boolean := coalesce((p->>'wholesale')::boolean, false);
  v_channel text := coalesce(nullif(p->>'channel', ''), 'web');
  v_buyer uuid;
  v_business uuid;
  v_list uuid;
  v_credit bigint;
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
  IF v_ful NOT IN ('pickup', 'delivery', 'courier') OR v_pay NOT IN ('online', 'at_pickup', 'account')
     OR v_channel NOT IN ('web', 'app') OR (v_pay = 'account' AND NOT v_wholesale)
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

  IF v_wholesale THEN
    SELECT w.buyer_id, w.customer_id, w.price_list_id INTO v_buyer, v_business, v_list
    FROM app_wholesale_buyer_of(v_t, app_user_id()) w;
    IF v_buyer IS NULL THEN
      v_problems := v_problems || jsonb_build_object('line', NULL, 'code', 'wholesale_unavailable',
        'message', 'Sign in as a buyer the shop invited to order at wholesale prices.');
    END IF;
  END IF;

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
      IF v_buyer IS NOT NULL THEN v_price := app_wholesale_price(v_list, v_variant, v_qty, v_price); END IF;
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
  IF v_pay = 'account' AND v_buyer IS NOT NULL THEN
    v_credit := app_order_credit_available(v_t, v_business, NULL);
    IF v_credit IS NULL THEN
      v_problems := v_problems || jsonb_build_object('line', NULL, 'code', 'credit_unavailable',
        'message', 'This business cannot order on account. Choose another way to pay.');
    ELSIF v_credit < v_total THEN
      v_problems := v_problems || jsonb_build_object('line', NULL, 'code', 'credit_unavailable',
        'message', format('This order is over the credit left (%s %s).', v_currency,
          to_char(v_credit / 100.0, 'FM999,999,990.00')));
    END IF;
  END IF;

  IF NOT p_commit OR jsonb_array_length(v_problems) > 0 THEN
    RETURN jsonb_build_object('lines', v_lines, 'itemsTotal', v_items, 'fee', v_fee, 'total', v_total,
      'currency', v_currency, 'wholesale', v_buyer IS NOT NULL, 'problems', v_problems);
  END IF;

  -- Place it ------------------------------------------------------------------------------------------
  IF v_ful <> 'pickup' AND (jsonb_typeof(p->'address') <> 'object'
      OR p->'address'->>'postalCode' IS DISTINCT FROM v_postal) THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'address';
  END IF;
  IF v_buyer IS NOT NULL THEN
    v_customer := v_business;
    -- A wholesale order waits for the shop to confirm it, holding its stock meanwhile.
    v_hold := now() + make_interval(days => v_s.pickup_hold_days);
  ELSE
    SELECT k.customer_id INTO v_customer FROM customer_crm_links k
    WHERE k.tenant_id = v_t AND k.user_id = v_user.id AND k.status = 'linked' LIMIT 1;
    v_hold := CASE WHEN v_pay = 'online' THEN now() + make_interval(mins => v_s.checkout_hold_minutes)
                   ELSE now() + make_interval(days => v_s.pickup_hold_days) END;
  END IF;
  v_number := app_service_number(v_t, 'order', 'WEB');
  INSERT INTO orders (tenant_id, number, branch_id, warehouse_id, buyer_user_id, customer_id, client_uuid, status,
    fulfilment, zone_id, contact_name, contact_phone, contact_email, address, note, payment_mode, currency,
    items_total, fee, total, hold_until, channel, wholesale_buyer_id)
  VALUES (v_t, v_number, v_branch, v_sb.warehouse_id, v_user.id, v_customer, (p->>'clientUuid')::uuid,
    CASE WHEN v_buyer IS NOT NULL THEN 'submitted' WHEN v_pay = 'online' THEN 'awaiting_payment' ELSE 'placed' END,
    v_ful, CASE WHEN v_ful = 'pickup' THEN NULL ELSE v_z.id END,
    left(trim(p->>'contactName'), 120), left(trim(p->>'contactPhone'), 40), v_user.email,
    CASE WHEN v_ful = 'pickup' THEN NULL ELSE p->'address' END, left(nullif(trim(p->>'note'), ''), 500),
    v_pay, v_currency, v_items, v_fee, v_total, v_hold, v_channel, v_buyer)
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
  VALUES (v_t, v_user.id, CASE WHEN v_buyer IS NULL THEN 'order.placed_online' ELSE 'order.submitted_wholesale' END,
    'order', v_order,
    jsonb_build_object('number', v_number, 'total', v_total, 'paymentMode', v_pay, 'channel', v_channel,
      'wholesaleBuyerId', v_buyer));
  RETURN jsonb_build_object('orderId', v_order, 'repeat', false);
END $$;
--> statement-breakpoint

-- Confirming a wholesale order (staff) ---------------------------------------------------------------------
-- p_lines: [{ id, quantity }], each at most what was asked; 0 drops the line. The fee follows the new
-- items total. On account, the credit must cover it. Answers the new status.
CREATE FUNCTION app_order_confirm(p_order uuid, p_lines jsonb, p_note text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_o orders%ROWTYPE;
  v_z delivery_zones%ROWTYPE;
  v_s storefront_settings%ROWTYPE;
  v_c jsonb;
  v_i order_items%ROWTYPE;
  v_q numeric;
  v_items bigint;
  v_fee bigint;
  v_credit bigint;
  v_status text;
  v_dropped text[] := '{}';
  v_lowered text[] := '{}';
BEGIN
  IF app_tenant_id() IS NULL OR NOT app_can('orders.manage', 'ecommerce') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  SELECT * INTO v_o FROM orders o WHERE o.id = p_order AND o.tenant_id = app_tenant_id() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000'; END IF;
  IF v_o.status <> 'submitted' THEN RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000'; END IF;
  IF jsonb_typeof(coalesce(p_lines, '[]'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000';
  END IF;
  SELECT * INTO v_s FROM storefront_settings s WHERE s.tenant_id = v_o.tenant_id;
  FOR v_c IN SELECT * FROM jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) LOOP
    SELECT * INTO v_i FROM order_items i WHERE i.order_id = p_order AND i.id = (v_c->>'id')::uuid FOR UPDATE;
    v_q := (v_c->>'quantity')::numeric;
    IF NOT FOUND OR v_i.kind = 'fee' OR v_q IS NULL OR v_q < 0 OR v_q > v_i.quantity OR v_q <> round(v_q, 3)
       OR (v_i.kind = 'livestock' AND v_q <> trunc(v_q)) THEN
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'confirmed quantity';
    END IF;
    IF v_q = 0 THEN
      DELETE FROM order_items WHERE id = v_i.id;
      v_dropped := v_dropped || v_i.description;
    ELSIF v_q < v_i.quantity THEN
      UPDATE order_items SET ordered_quantity = coalesce(ordered_quantity, quantity), quantity = v_q,
        line_total = round(v_q * unit_price)::bigint WHERE id = v_i.id;
      v_lowered := v_lowered || (v_i.description || ' ' || rtrim(rtrim(v_q::text, '0'), '.'));
    END IF;
  END LOOP;
  SELECT coalesce(sum(i.line_total), 0) INTO v_items FROM order_items i WHERE i.order_id = p_order AND i.kind <> 'fee';
  IF NOT EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = p_order AND i.kind <> 'fee') THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'leave at least one item, or cancel the order';
  END IF;
  v_fee := 0;
  IF v_o.zone_id IS NOT NULL THEN
    SELECT * INTO v_z FROM delivery_zones z WHERE z.id = v_o.zone_id;
    v_fee := CASE WHEN v_z.free_over IS NOT NULL AND v_items >= v_z.free_over THEN 0 ELSE v_z.fee END;
  END IF;
  IF v_fee = 0 THEN
    DELETE FROM order_items WHERE order_id = p_order AND kind = 'fee';
  ELSIF EXISTS (SELECT 1 FROM order_items WHERE order_id = p_order AND kind = 'fee') THEN
    UPDATE order_items SET unit_price = v_fee, line_total = v_fee WHERE order_id = p_order AND kind = 'fee';
  ELSE
    IF v_s.fee_variant_id IS NULL THEN
      RAISE EXCEPTION 'delivery_unavailable' USING ERRCODE = 'AB000', DETAIL = 'no delivery fee item';
    END IF;
    INSERT INTO order_items (tenant_id, order_id, line_no, kind, variant_id, sku, description, quantity, unit_price, line_total)
    SELECT v_o.tenant_id, p_order, (SELECT max(line_no) + 1 FROM order_items WHERE order_id = p_order), 'fee',
      v.id, v.sku, CASE WHEN v_o.fulfilment = 'courier' THEN 'Shipping: ' ELSE 'Delivery: ' END || v_z.name, 1, v_fee, v_fee
    FROM product_variants v WHERE v.id = v_s.fee_variant_id;
  END IF;
  IF v_o.payment_mode = 'account' THEN
    v_credit := app_order_credit_available(v_o.tenant_id, v_o.customer_id, p_order);
    IF v_credit IS NULL THEN RAISE EXCEPTION 'credit_unavailable' USING ERRCODE = 'AB000'; END IF;
    IF v_credit < v_items + v_fee THEN RAISE EXCEPTION 'credit_limit_exceeded' USING ERRCODE = 'AB000'; END IF;
  END IF;
  IF v_o.payment_mode = 'online' AND v_items + v_fee < 2000 THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'online payment starts at 20.00';
  END IF;
  v_status := CASE WHEN v_o.payment_mode = 'online' THEN 'awaiting_payment' ELSE 'placed' END;
  UPDATE orders SET items_total = v_items, fee = v_fee, total = v_items + v_fee, status = v_status,
    confirmed_at = now(), confirmed_by = app_user_id(),
    hold_until = now() + make_interval(days => v_s.pickup_hold_days)
  WHERE id = p_order;
  INSERT INTO order_events (tenant_id, order_id, status, note, actor_user_id)
  VALUES (v_o.tenant_id, p_order, v_status, nullif(concat_ws(' ',
      CASE WHEN cardinality(v_lowered) > 0 THEN 'Confirmed less: ' || array_to_string(v_lowered, ', ') || '.' END,
      CASE WHEN cardinality(v_dropped) > 0 THEN 'Not available: ' || array_to_string(v_dropped, ', ') || '.' END,
      nullif(trim(p_note), '')), ''), app_user_id());
  INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (v_o.tenant_id, app_user_id(), 'order.confirmed', 'order', p_order,
    jsonb_build_object('total', v_items + v_fee, 'previousTotal', v_o.total, 'dropped', to_jsonb(v_dropped),
      'lowered', to_jsonb(v_lowered), 'status', v_status));
  RETURN v_status;
END $$;
--> statement-breakpoint

-- Order changes: emails and the in-app inbox now also for submitted and confirmed orders --------------------
CREATE OR REPLACE FUNCTION app_order_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_slug text;
  v_shop text;
  v_title text;
  v_confirmed boolean := TG_OP = 'UPDATE' AND OLD.status = 'submitted' AND NEW.status IN ('awaiting_payment', 'placed');
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status = OLD.status THEN RETURN NEW; END IF;
  -- A confirmation writes its own event (with what changed).
  IF NOT v_confirmed THEN
    INSERT INTO order_events (tenant_id, order_id, status, note, actor_user_id)
    VALUES (NEW.tenant_id, NEW.id, NEW.status, CASE WHEN NEW.status = 'cancelled' THEN NEW.cancelled_reason END,
            app_user_id());
  END IF;
  IF NEW.status = 'awaiting_payment' AND NOT v_confirmed THEN RETURN NEW; END IF;
  SELECT t.slug, s.display_name INTO v_slug, v_shop FROM tenants t JOIN storefront_settings s ON s.tenant_id = t.id
  WHERE t.id = NEW.tenant_id;
  INSERT INTO outbox_events (tenant_id, type, payload) VALUES (NEW.tenant_id, 'order.updated', jsonb_build_object(
    'orderId', NEW.id, 'number', NEW.number, 'status', NEW.status, 'fulfilment', NEW.fulfilment,
    'paymentStatus', NEW.payment_status, 'paymentMode', NEW.payment_mode, 'email', NEW.contact_email,
    'name', NEW.contact_name, 'shopName', v_shop, 'slug', v_slug, 'total', NEW.total, 'currency', NEW.currency,
    'reason', NEW.cancelled_reason, 'wholesale', NEW.wholesale_buyer_id IS NOT NULL, 'confirmed', v_confirmed,
    'channel', NEW.channel));
  v_title := CASE
    WHEN v_confirmed AND NEW.status = 'awaiting_payment' THEN 'Order ' || NEW.number || ' confirmed: pay now'
    WHEN v_confirmed THEN 'Order ' || NEW.number || ' confirmed'
    ELSE CASE NEW.status
      WHEN 'submitted' THEN 'Order ' || NEW.number || ' sent to the shop'
      WHEN 'placed' THEN 'Order ' || NEW.number || ' placed'
      WHEN 'ready' THEN 'Order ' || NEW.number || ' is ready for pickup'
      WHEN 'dispatched' THEN 'Order ' || NEW.number || ' is on its way'
      WHEN 'delivered' THEN 'Order ' || NEW.number || ' delivered'
      WHEN 'cancelled' THEN 'Order ' || NEW.number || ' cancelled'
      WHEN 'expired' THEN 'Order ' || NEW.number || ' expired' END END;
  IF v_title IS NOT NULL AND NOT (NEW.status = 'ready' AND NEW.fulfilment <> 'pickup') THEN
    INSERT INTO user_notifications (user_id, kind, title, body, data)
    VALUES (NEW.buyer_user_id, 'order', v_title, v_shop,
            jsonb_build_object('orderId', NEW.id, 'slug', v_slug, 'status', NEW.status));
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- Staff moves: a submitted order can only be cancelled by hand (confirming is app_order_confirm).
CREATE OR REPLACE FUNCTION app_guard_order() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user <> 'abos_app' THEN
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status IN ('submitted', 'awaiting_payment') AND NEW.status = 'cancelled')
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

-- Checkout knows the channel (the app returns through a deep link) ------------------------------------------
CREATE OR REPLACE FUNCTION app_order_checkout(p_order uuid) RETURNS jsonb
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
    'total', v_o.total, 'currency', v_o.currency, 'holdUntil', v_o.hold_until, 'channel', v_o.channel,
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

-- The buyer ------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_my_order(p_order uuid) RETURNS jsonb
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
    'createdAt', o.created_at, 'wholesale', o.wholesale_buyer_id IS NOT NULL, 'channel', o.channel,
    'business', CASE WHEN o.wholesale_buyer_id IS NULL THEN NULL
      ELSE (SELECT c.name FROM customers c WHERE c.id = o.customer_id) END,
    'lines', (SELECT jsonb_agg(jsonb_build_object('id', i.id, 'lineNo', i.line_no, 'kind', i.kind,
        'variantId', i.variant_id, 'listingId', i.listing_id, 'sku', i.sku, 'description', i.description,
        'quantity', i.quantity, 'orderedQuantity', coalesce(i.ordered_quantity, i.quantity),
        'unitPrice', i.unit_price, 'lineTotal', i.line_total) ORDER BY i.line_no)
      FROM order_items i WHERE i.order_id = o.id),
    'events', (SELECT jsonb_agg(jsonb_build_object('status', e.status, 'note', e.note, 'at', e.created_at,
        'by', NULL) ORDER BY e.created_at, e.id) FROM order_events e WHERE e.order_id = o.id),
    'shop', jsonb_build_object('slug', t.slug, 'name', s.display_name),
    'checkoutUrl', CASE WHEN o.status = 'awaiting_payment' AND o.hold_until > now() THEN
      (SELECT op.checkout_url FROM order_payments op WHERE op.order_id = o.id AND op.status = 'pending'
       ORDER BY op.created_at DESC LIMIT 1) END,
    'cancellable', o.payment_status = 'unpaid' AND o.status IN ('submitted', 'awaiting_payment', 'placed'))
  INTO v
  FROM orders o JOIN branches b ON b.id = o.branch_id JOIN tenants t ON t.id = o.tenant_id
  JOIN storefront_settings s ON s.tenant_id = o.tenant_id
  LEFT JOIN delivery_zones z ON z.id = o.zone_id
  WHERE o.id = p_order AND o.buyer_user_id = app_user_id();
  IF v IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000'; END IF;
  RETURN v;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_my_orders(p_slug text, p_before uuid, p_limit int) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v jsonb;
BEGIN
  IF app_user_id() IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING ERRCODE = 'AB000'; END IF;
  SELECT coalesce(jsonb_agg(x.j ORDER BY x.id DESC), '[]'::jsonb) INTO v FROM (
    SELECT o.id, jsonb_build_object('id', o.id, 'number', o.number,
      'shop', jsonb_build_object('slug', t.slug, 'name', s.display_name), 'status', o.status,
      'fulfilment', o.fulfilment, 'wholesale', o.wholesale_buyer_id IS NOT NULL, 'total', o.total,
      'currency', o.currency, 'createdAt', o.created_at) AS j
    FROM orders o JOIN tenants t ON t.id = o.tenant_id JOIN storefront_settings s ON s.tenant_id = o.tenant_id
    WHERE o.buyer_user_id = app_user_id() AND (p_slug IS NULL OR t.slug = lower(p_slug))
      AND (p_before IS NULL OR o.id < p_before)
    ORDER BY o.id DESC LIMIT p_limit) x;
  RETURN v;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_my_order_cancel(p_order uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_o orders%ROWTYPE;
  v jsonb;
BEGIN
  IF app_user_id() IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING ERRCODE = 'AB000'; END IF;
  SELECT * INTO v_o FROM orders o WHERE o.id = p_order AND o.buyer_user_id = app_user_id() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000'; END IF;
  IF v_o.payment_status <> 'unpaid' OR v_o.status NOT IN ('submitted', 'awaiting_payment', 'placed') THEN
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

-- The worker: submitted orders the shop never confirmed expire like unpaid ones ------------------------------
CREATE OR REPLACE FUNCTION app_orders_due(p_limit int) RETURNS TABLE (order_id uuid, tenant_id uuid, payment_mode text,
  checkouts text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF app_user_id() IS NOT NULL THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000'; END IF;
  RETURN QUERY
    SELECT o.id, o.tenant_id, o.payment_mode,
      coalesce((SELECT array_agg(op.checkout_id) FROM order_payments op
                WHERE op.order_id = o.id AND op.status = 'pending'), '{}'::text[])
    FROM orders o
    WHERE o.status IN ('submitted', 'awaiting_payment', 'placed', 'preparing', 'ready') AND o.payment_status = 'unpaid'
      AND o.hold_until IS NOT NULL AND o.hold_until <= now()
    ORDER BY o.hold_until LIMIT p_limit;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_order_expire(p_order uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_o orders%ROWTYPE;
BEGIN
  IF app_user_id() IS NOT NULL THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000'; END IF;
  SELECT * INTO v_o FROM orders o WHERE o.id = p_order FOR UPDATE;
  IF NOT FOUND OR v_o.status NOT IN ('submitted', 'awaiting_payment', 'placed', 'preparing', 'ready')
     OR v_o.payment_status <> 'unpaid' OR v_o.hold_until IS NULL OR v_o.hold_until > now() THEN
    RETURN false;
  END IF;
  UPDATE order_payments SET status = 'expired' WHERE order_id = p_order AND status = 'pending';
  UPDATE orders SET status = 'expired', hold_until = NULL WHERE id = p_order;
  INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (v_o.tenant_id, NULL, 'order.expired', 'order', p_order,
    jsonb_build_object('paymentMode', v_o.payment_mode, 'from', v_o.status));
  RETURN true;
END $$;
--> statement-breakpoint

-- The till: an order on account is charged whole to the business's account ----------------------------------
CREATE OR REPLACE FUNCTION app_order_handover(p_order uuid, p_sale uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_o orders%ROWTYPE;
  v_s sales%ROWTYPE;
  v_online bigint;
  v_account bigint;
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
  SELECT coalesce(sum(sp.amount) FILTER (WHERE sp.method = 'online'), 0),
         coalesce(sum(sp.amount) FILTER (WHERE sp.method = 'account'), 0)
  INTO v_online, v_account FROM sale_payments sp WHERE sp.sale_id = p_sale;
  v_expected := CASE WHEN v_o.payment_mode = 'online' AND v_o.payment_status = 'paid' THEN v_o.total ELSE 0 END;
  IF v_online <> v_expected OR (v_o.payment_mode = 'online' AND v_o.payment_status <> 'paid') THEN
    RAISE EXCEPTION 'order_mismatch' USING ERRCODE = 'AB000', DETAIL = 'online payment';
  END IF;
  IF v_o.payment_mode = 'account' AND v_account <> v_o.total THEN
    RAISE EXCEPTION 'order_mismatch' USING ERRCODE = 'AB000', DETAIL = 'charge the whole order to the account';
  END IF;
  v_status := CASE WHEN v_o.fulfilment = 'pickup' THEN 'completed' ELSE 'dispatched' END;
  UPDATE orders SET status = v_status, sale_id = p_sale, payment_status = 'paid', hold_until = NULL WHERE id = p_order;
  INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (v_o.tenant_id, app_user_id(), 'order.handed_over', 'order', p_order, jsonb_build_object('saleId', p_sale));
  RETURN v_status;
END $$;
--> statement-breakpoint
-- A voided sale puts its order back at the till (ready), unpaid again unless it was paid online.
CREATE OR REPLACE FUNCTION app_order_reopen() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.status = 'voided' AND OLD.status <> 'voided' THEN
    UPDATE orders o SET status = 'ready', sale_id = NULL,
      payment_status = CASE WHEN o.payment_mode IN ('at_pickup', 'account') THEN 'unpaid' ELSE o.payment_status END,
      hold_until = CASE WHEN o.payment_mode IN ('at_pickup', 'account')
        THEN now() + make_interval(days => (SELECT s.pickup_hold_days FROM storefront_settings s WHERE s.tenant_id = o.tenant_id))
        END
    WHERE o.sale_id = NEW.id AND o.tenant_id = NEW.tenant_id;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint

-- Wholesale buyers: the invitation link and the buyer's side --------------------------------------------------

-- What an invitation link shows (anyone holding the token). An open invitation past its date reads as expired.
CREATE FUNCTION app_buyer_invitation(p_token_hash text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'shop', jsonb_build_object('slug', CASE WHEN app_store_tenant(t.slug) IS NULL THEN NULL ELSE t.slug END,
      'name', coalesce(s.display_name, t.name)),
    'business', c.name, 'email', wb.email,
    'status', CASE WHEN wb.status = 'invited' AND wb.expires_at <= now() THEN 'expired' ELSE wb.status END,
    'expiresAt', wb.expires_at)
  FROM wholesale_buyers wb JOIN tenants t ON t.id = wb.tenant_id JOIN customers c ON c.id = wb.customer_id
  LEFT JOIN storefront_settings s ON s.tenant_id = t.id
  WHERE wb.token_hash = p_token_hash
$$;
--> statement-breakpoint
-- The signed-in person accepts or declines an invitation sent to their (confirmed) email address.
CREATE FUNCTION app_buyer_invitation_decide(p_token_hash text, p_accept boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_u users%ROWTYPE;
  v_b wholesale_buyers%ROWTYPE;
  v_other text;
BEGIN
  IF app_user_id() IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING ERRCODE = 'AB000'; END IF;
  SELECT * INTO v_u FROM users u WHERE u.id = app_user_id();
  IF v_u.email_verified_at IS NULL THEN RAISE EXCEPTION 'email_not_verified' USING ERRCODE = 'AB000'; END IF;
  SELECT * INTO v_b FROM wholesale_buyers wb WHERE wb.token_hash = p_token_hash FOR UPDATE;
  IF NOT FOUND OR v_b.status <> 'invited' OR v_b.expires_at <= now() THEN
    RAISE EXCEPTION 'invitation_invalid' USING ERRCODE = 'AB000';
  END IF;
  IF lower(v_u.email) <> lower(v_b.email) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000', DETAIL = 'sign in with the email address the invitation was sent to';
  END IF;
  IF p_accept THEN
    SELECT c.name INTO v_other FROM wholesale_buyers wb JOIN customers c ON c.id = wb.customer_id
    WHERE wb.tenant_id = v_b.tenant_id AND wb.user_id = v_u.id AND wb.status = 'active';
    IF v_other IS NOT NULL THEN
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000',
        DETAIL = format('you already order for %s at this shop; ask the shop to remove you first', v_other);
    END IF;
    UPDATE wholesale_buyers SET status = 'active', user_id = v_u.id, accepted_at = now(), token_hash = NULL,
      expires_at = NULL, updated_at = now() WHERE id = v_b.id;
  ELSE
    UPDATE wholesale_buyers SET status = 'declined', user_id = v_u.id, token_hash = NULL, expires_at = NULL,
      ended_at = now(), updated_at = now() WHERE id = v_b.id;
  END IF;
  INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (v_b.tenant_id, v_u.id, CASE WHEN p_accept THEN 'wholesale_buyer.accepted' ELSE 'wholesale_buyer.declined' END,
    'wholesale_buyer', v_b.id, jsonb_build_object('customerId', v_b.customer_id));
  RETURN jsonb_build_object('status', CASE WHEN p_accept THEN 'active' ELSE 'declined' END,
    'slug', (SELECT t.slug FROM tenants t WHERE t.id = v_b.tenant_id AND app_store_tenant(t.slug) IS NOT NULL));
END $$;
--> statement-breakpoint
-- The signed-in person at a storefront: may they order for a business, and with how much credit.
CREATE FUNCTION app_store_viewer(p_slug text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_t uuid := app_store_tenant(p_slug);
  v jsonb;
BEGIN
  IF v_t IS NULL THEN RAISE EXCEPTION 'store_unavailable' USING ERRCODE = 'AB000'; END IF;
  SELECT jsonb_build_object('buyerId', w.buyer_id, 'business', w.customer_name, 'hasPriceList', w.price_list_id IS NOT NULL,
    'creditAvailable', app_order_credit_available(v_t, w.customer_id, NULL))
  INTO v FROM app_wholesale_buyer_of(v_t, app_user_id()) w;
  RETURN jsonb_build_object('wholesale', v);
END $$;
--> statement-breakpoint
-- The customer app's linked shops that sell online, and whether the person may order there for a business.
CREATE FUNCTION app_my_stores() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v jsonb;
BEGIN
  IF app_user_id() IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING ERRCODE = 'AB000'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('linkId', x.link_id, 'slug', x.slug, 'name', x.name,
    'wholesale', x.wholesale) ORDER BY x.name), '[]'::jsonb) INTO v
  FROM (
    SELECT DISTINCT ON (t.id) l.id AS link_id, t.slug, s.display_name AS name,
      EXISTS (SELECT 1 FROM app_wholesale_buyer_of(t.id, app_user_id())) AS wholesale
    FROM customer_shop_links l JOIN tenants t ON t.id = l.tenant_id JOIN storefront_settings s ON s.tenant_id = t.id
    WHERE l.user_id = app_user_id() AND l.status = 'active' AND app_store_tenant(t.slug) IS NOT NULL
    ORDER BY t.id, l.linked_at DESC) x;
  RETURN v;
END $$;
--> statement-breakpoint
-- Staff changes to buyers: re-send (a new token and date) or remove; nothing else by hand.
CREATE FUNCTION app_guard_wholesale_buyer() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user = 'abos_app' AND NOT (
       (OLD.status = 'invited' AND NEW.status = 'invited' AND NEW.token_hash IS NOT NULL)
    OR (OLD.status IN ('invited', 'active') AND NEW.status = 'revoked')) THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000';
  END IF;
  IF NEW.status = 'revoked' THEN
    NEW.token_hash := NULL; NEW.expires_at := NULL; NEW.ended_at := now();
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER wholesale_buyers_guard BEFORE UPDATE ON wholesale_buyers FOR EACH ROW EXECUTE FUNCTION app_guard_wholesale_buyer();
--> statement-breakpoint

-- Push for in-app notifications (not reminders, which push themselves) --------------------------------------
-- Claims up to p_limit unsent notifications from the last day (marking them sent) and answers them with the
-- owner's live device tokens. Only the worker (no user) may call it.
CREATE FUNCTION app_notifications_push_claim(p_limit int) RETURNS TABLE (id uuid, title text, body text, data jsonb,
  tokens text[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF app_user_id() IS NOT NULL THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000'; END IF;
  RETURN QUERY
    WITH claimed AS (
      UPDATE user_notifications n SET pushed_at = now()
      WHERE n.id IN (SELECT n2.id FROM user_notifications n2
                     WHERE n2.pushed_at IS NULL AND n2.kind <> 'reminder' AND n2.created_at > now() - interval '1 day'
                     ORDER BY n2.created_at LIMIT p_limit FOR UPDATE SKIP LOCKED)
      RETURNING n.id, n.user_id, n.title, n.body, n.data)
    SELECT c.id, c.title, c.body, c.data,
      coalesce((SELECT array_agg(d.token) FROM push_devices d WHERE d.user_id = c.user_id AND d.disabled_at IS NULL),
               '{}'::text[])
    FROM claimed c;
END $$;
--> statement-breakpoint

-- Grants -----------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION app_wholesale_buyer_of(uuid, uuid), app_wholesale_price(uuid, uuid, numeric, bigint),
  app_order_credit_available(uuid, uuid, uuid),
  app_store_catalog(text, uuid, text, uuid, text, boolean, text, uuid, int, boolean),
  app_store_item(text, uuid, text, uuid, boolean), app_order_confirm(uuid, jsonb, text),
  app_buyer_invitation(text), app_buyer_invitation_decide(text, boolean), app_store_viewer(text), app_my_stores(),
  app_notifications_push_claim(int) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_wholesale_price(uuid, uuid, numeric, bigint),
  app_order_credit_available(uuid, uuid, uuid),
  app_store_catalog(text, uuid, text, uuid, text, boolean, text, uuid, int, boolean),
  app_store_item(text, uuid, text, uuid, boolean), app_order_confirm(uuid, jsonb, text),
  app_buyer_invitation(text), app_buyer_invitation_decide(text, boolean), app_store_viewer(text), app_my_stores(),
  app_notifications_push_claim(int) TO abos_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON wholesale_buyers TO abos_app;
--> statement-breakpoint
GRANT UPDATE (status, token_hash, expires_at, ended_at, updated_at) ON wholesale_buyers TO abos_app;
--> statement-breakpoint

-- Row-level security ------------------------------------------------------------------------------------------
ALTER TABLE wholesale_buyers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY wholesale_buyers_select ON wholesale_buyers FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member()
  AND (app_has_permission('wholesale_buyers.manage') OR app_has_permission('customers.read')));
--> statement-breakpoint
CREATE POLICY wholesale_buyers_insert ON wholesale_buyers FOR INSERT WITH CHECK (tenant_id = app_tenant_id()
  AND app_can('wholesale_buyers.manage', 'wholesale') AND status = 'invited' AND user_id IS NULL
  AND invited_by = app_user_id());
--> statement-breakpoint
CREATE POLICY wholesale_buyers_update ON wholesale_buyers FOR UPDATE
  USING (tenant_id = app_tenant_id() AND app_can('wholesale_buyers.manage', 'wholesale'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_can('wholesale_buyers.manage', 'wholesale'));
