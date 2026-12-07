-- Catalog pictures for species listings: RLS like product_images, and the storefront functions now return
-- the listing pictures (they returned none before). Same signatures, so the grants from 0044 stay.

GRANT SELECT, INSERT, UPDATE, DELETE ON species_listing_images TO abos_app;
--> statement-breakpoint
ALTER TABLE species_listing_images ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY species_listing_images_select ON species_listing_images FOR SELECT
  USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY species_listing_images_write ON species_listing_images FOR ALL
  USING (tenant_id = app_tenant_id() AND app_can('livestock.manage', 'livestock.basic'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_can('livestock.manage', 'livestock.basic'));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_store_catalog(p_slug text, p_branch uuid, p_kind text, p_category uuid, p_q text,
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
      (SELECT i.storage_key FROM product_images i WHERE i.product_id = p.id ORDER BY i.sort_order, i.id LIMIT 1) AS image_key,
      p.name || ' ' || coalesce(p.brand, '') || ' ' || coalesce(p.description, '') AS haystack
    FROM storefront_items si JOIN products p ON p.id = si.product_id
    LEFT JOIN product_categories c ON c.id = p.category_id
    WHERE si.tenant_id = v_t AND si.published AND p.status = 'active' AND p.kind = 'product'
    UNION ALL
    SELECT 'livestock', l.id, l.name, NULL, NULL, si.featured, l.price, NULL,
      app_listing_saleable(v_t, v_wh, l.id) - app_order_reserved(v_t, v_wh, NULL, l.id) > 0,
      (SELECT i.storage_key FROM species_listing_images i WHERE i.listing_id = l.id ORDER BY i.sort_order, i.id LIMIT 1),
      l.name || ' ' || coalesce(l.scientific_name, '')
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
CREATE OR REPLACE FUNCTION app_store_item(p_slug text, p_branch uuid, p_kind text, p_id uuid, p_wholesale boolean) RETURNS jsonb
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
      'imageKeys', coalesce((SELECT jsonb_agg(i.storage_key ORDER BY i.sort_order, i.id) FROM species_listing_images i
                             WHERE i.listing_id = l.id), '[]'::jsonb))
    INTO v
    FROM storefront_items si JOIN species_listings l ON l.id = si.listing_id
    LEFT JOIN species s ON s.id = l.species_id
    LEFT JOIN knowledge_versions kv ON kv.entity_type = 'species' AND kv.entity_id = s.id AND kv.version = s.published_version
    WHERE si.tenant_id = v_t AND si.listing_id = p_id AND si.published AND l.status = 'active';
  END IF;
  IF v IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000'; END IF;
  RETURN v;
END $$;

