-- ===========================================================================
-- 063 — Web orders carry the branch they were placed through
--
-- The campaign link is the whole point: somebody opens /ho, buys, and that
-- order must be a Ho order even though it is packed in Accra.
--
-- THE BRANCH IS NOT INFERRED FROM THE DELIVERY ADDRESS. A customer can live
-- in Kumasi and buy through the Ho campaign; where the parcel goes says
-- nothing about which campaign earned the sale. The explicit branch is what
-- counts, and resolve_branch() is what decides whether the one the browser
-- asked for is real and active.
--
-- The promo join here is a second, independent copy of the pricing rules --
-- public_order_create prices a web basket, record_sale prices a till sale --
-- so branch scope and the exact window have to be applied in both. Missing
-- one would mean a Ho-only promotion that works at the counter and not on
-- the website, or worse, the other way round.
--
-- Prices are still computed here and compared with what the browser claimed;
-- nothing about that changes. A Ho price reaches a Ho basket because the
-- SERVER resolved the branch, not because the page said so.
--
-- REVERSIBLE: restore public_order_create from the pre-063 dump.
-- ===========================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.public_order_create(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  r          whatsapp_orders%ROWTYPE;
  v_items    JSONB;
  v_total    NUMERIC(10,2);
  v_branch   TEXT;
  v_claimed  NUMERIC(10,2);
  v_bad      TEXT;
BEGIN
  IF coalesce(trim(p->>'customer_name'), '') = ''
     OR coalesce(trim(p->>'customer_phone'), '') = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Name and phone are required');
  END IF;

  -- The browser sends items as a JSON *string* inside the payload, so unwrap
  -- it when that is what arrived.
  v_items := CASE WHEN jsonb_typeof(p->'items') = 'string'
                  THEN (p->>'items')::jsonb ELSE p->'items' END;
  IF v_items IS NULL OR jsonb_typeof(v_items) <> 'array' OR jsonb_array_length(v_items) = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'The order has no items');
  END IF;

  -- Which branch this order came from. The browser may ASK (a campaign link
  -- puts it in the page); resolve_branch decides, and returns a branch that
  -- exists and is active or the default. It is NOT read from the delivery
  -- address: someone can live anywhere and still buy through the Ho campaign.
  v_branch := resolve_branch(p->>'branch');

  WITH lines AS (
    SELECT e->>'productId' AS pid,
           GREATEST(1, COALESCE((e->>'qty')::int, 1)) AS qty
      FROM jsonb_array_elements(v_items) e
  ),
  -- Every promotion running today, cheapest price per product.
  live_promo AS (
    SELECT it->>'productId' AS pid, MIN((it->>'promoPrice')::numeric) AS price
      FROM promos pr,
           LATERAL jsonb_array_elements(
             CASE WHEN jsonb_typeof(pr.items) = 'string'
                  THEN (pr.items #>> '{}')::jsonb ELSE pr.items END) it
     WHERE pr.active IS TRUE
       AND (pr.start_date IS NULL OR pr.start_date <= CURRENT_DATE)
       AND (pr.end_date   IS NULL OR pr.end_date   >= CURRENT_DATE)
       AND (pr.starts_at  IS NULL OR pr.starts_at  <= now())
       AND (pr.ends_at    IS NULL OR pr.ends_at    >= now())
       -- Branch scope: no promo_branches rows means every branch, so every
       -- promotion that existed before branches did still applies everywhere.
       AND (
         NOT EXISTS (SELECT 1 FROM promo_branches pb WHERE pb.promo_id = pr.id)
         OR EXISTS (SELECT 1 FROM promo_branches pb
                     WHERE pb.promo_id = pr.id AND pb.branch_id = v_branch)
       )
       AND COALESCE((it->>'promoPrice')::numeric, 0) > 0
     GROUP BY 1
  ),
  joined AS (
    SELECT l.pid, l.qty, pr.name, pr.category, pr.quantity AS stock,
           pr.price AS retail, pr.wholesale_price AS wp,
           COALESCE(pr.wholesale_min_qty, 0) AS wm, lp.price AS promo
      FROM lines l
      LEFT JOIN products pr ON pr.id = l.pid
      LEFT JOIN live_promo lp ON lp.pid = l.pid
  ),
  priced AS (
    SELECT j.*,
           -- The same order of precedence the customer was shown.
           COALESCE(
             j.promo,
             CASE WHEN j.wp > 0 AND j.wm > 0
                       AND SUM(j.qty) OVER (PARTITION BY j.category) >= j.wm
                  THEN j.wp END,
             j.retail
           ) AS unit
      FROM joined j
  )
  SELECT
    (SELECT string_agg(x, '; ') FROM (
        SELECT CASE
                 WHEN name IS NULL THEN 'One item is no longer sold'
                 WHEN qty > COALESCE(stock, 0) THEN name || ' has only ' || COALESCE(stock, 0) || ' left'
               END AS x
          FROM priced
         WHERE name IS NULL OR qty > COALESCE(stock, 0)
      ) bad),
    (SELECT ROUND(SUM(unit * qty), 2) FROM priced)
  INTO v_bad, v_total;

  IF v_bad IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', v_bad);
  END IF;

  -- What the browser believed. A mismatch means the price moved between the
  -- cart and the order, so the customer is sent back to look rather than
  -- charged a figure they never saw.
  v_claimed := NULLIF(p->>'total', '')::numeric;
  IF v_claimed IS NOT NULL AND abs(v_claimed - v_total) > 0.01 THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Prices have changed since these items went into the cart. Please check the order and try again.',
      'expected_total', v_total);
  END IF;

  INSERT INTO whatsapp_orders
    (order_no, date, customer_name, customer_phone, items, subtotal, total,
     address, notes, status, source, details_filled, branch_id)
  VALUES
    (p->>'order_no', now(),
     left(trim(p->>'customer_name'), 120),
     left(trim(p->>'customer_phone'), 40),
     v_items,
     v_total, v_total,          -- both computed here; neither is taken on trust
     nullif(trim(coalesce(p->>'address', '')), ''),
     left(coalesce(p->>'notes', ''), 500),
     'Pending', 'web', true,
     v_branch)
  RETURNING * INTO r;

  RETURN jsonb_build_object('success', true, 'id', r.id,
                            'ussd_code', r.ussd_code, 'order_no', r.order_no,
                            'total', v_total);
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'public_order_create failed: % (%)', SQLERRM, SQLSTATE;
  RETURN jsonb_build_object('success', false, 'error', 'Could not place the order: ' || SQLERRM);
END;
$function$;

GRANT EXECUTE ON FUNCTION public.public_order_create(jsonb) TO anon, authenticated;

COMMIT;
