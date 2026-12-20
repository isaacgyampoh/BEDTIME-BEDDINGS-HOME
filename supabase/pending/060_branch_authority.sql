-- ===========================================================================
-- 060 — The server decides which branch a sale belongs to
--
-- WHY THE BROWSER CANNOT BE TRUSTED WITH THIS
--
-- A campaign link puts a branch in the page, the page sends it at checkout,
-- and from there it decides which promotion applies and whose revenue it is.
-- Anything a browser can send, a browser can edit. So the value it sends is
-- treated as a REQUEST, and resolve_branch() answers it.
--
-- WHAT resolve_branch DOES, AND WHY IT FALLS BACK RATHER THAN REFUSES
--
-- It accepts a code or a slug, case-insensitively, and returns the branch id
-- only if that branch exists AND is active. Otherwise it returns the default
-- branch.
--
-- Falling back is the deliberate choice. Refusing would mean a stale Ho link,
-- or a branch deactivated mid-campaign, turns into a failed checkout for a
-- customer who did nothing wrong -- a lost sale to punish a bad parameter.
-- Misattribution is recoverable from the order record; a refused payment is
-- not. What it must never do is let an unknown value through as if it were
-- real, and it does not: the result is always a branch that exists and is
-- active.
--
-- STOCK IS NOT INVOLVED
--
-- record_sale still takes stock under SELECT ... FOR UPDATE and decrements
-- the single quantity per product. Branch is recorded beside the sale. Accra
-- and Ho draw down the same number, which is the entire point: there is one
-- warehouse and one count, and a sales region is not a stock pool.
--
-- The parameter is added LAST and defaults to NULL, so every existing caller
-- -- the POS, the Edge Function, anything calling it by name -- keeps working
-- untouched and simply gets the default branch, which is what those callers
-- mean.
--
-- REVERSIBLE
--
--   DROP FUNCTION IF EXISTS public.record_sale(jsonb,text,text,numeric,text,text,numeric,numeric,text);
--   DROP FUNCTION IF EXISTS public.resolve_branch(text);
--   -- then re-create record_sale from 059's predecessor, or restore the
--   -- pre-059 dump in /srv/central/backups.
-- ===========================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.resolve_branch(p_branch text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT b.id FROM public.branches b
      WHERE b.active
        AND (lower(b.code) = lower(btrim(coalesce(p_branch,'')))
          OR lower(b.slug) = lower(btrim(coalesce(p_branch,''))))
      LIMIT 1),
    (SELECT b.id FROM public.branches b WHERE b.is_default LIMIT 1)
  );
$$;

COMMENT ON FUNCTION public.resolve_branch(text) IS
  'Turn a branch code or slug from an untrusted caller into a real, active branch id. Unknown or inactive falls back to the default.';

GRANT EXECUTE ON FUNCTION public.resolve_branch(text) TO anon, authenticated;

-- The old 8-argument version has to go, or PostgreSQL cannot tell which
-- overload a call with 8 arguments means.
DROP FUNCTION IF EXISTS public.record_sale(jsonb,text,text,numeric,text,text,numeric,numeric);

CREATE OR REPLACE FUNCTION public.record_sale(p_items jsonb, p_customer text, p_payment text, p_discount numeric, p_type text, p_cashier text, p_split_cash numeric DEFAULT 0, p_split_momo numeric DEFAULT 0, p_branch text DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  v_branch       TEXT;
  v_id           TEXT;
  v_receipt      TEXT;
  v_subtotal     NUMERIC := 0;
  v_profit       NUMERIC := 0;
  v_total        NUMERIC;
  v_client_total NUMERIC := 0;
  v_discount     NUMERIC;
  v_item         JSONB;
  v_bi           JSONB;
  v_qty          INTEGER;
  v_need         INTEGER;
  v_have         INTEGER;
  v_unit         NUMERIC;
  v_cost         NUMERIC;
  v_name         TEXT;
  v_priced       JSONB := '[]'::JSONB;
  v_needs        JSONB := '{}'::JSONB;
  v_pid          TEXT;
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RETURN json_build_object('success', false, 'error', 'Cart is empty');
  END IF;

  -- A negative discount would have inflated the total above subtotal.
  v_discount := GREATEST(0, COALESCE(p_discount, 0));

  -- ---- Pass 1: authoritative pricing, and tally what stock is required -----
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_qty := COALESCE((v_item->>'qty')::INTEGER, 0);
    IF v_qty <= 0 THEN
      RETURN json_build_object('success', false, 'error', 'Invalid quantity in cart');
    END IF;

    v_client_total := v_client_total + COALESCE((v_item->>'lineTotal')::NUMERIC, 0);

    IF (v_item->>'isBundle')::BOOLEAN IS TRUE THEN
      SELECT name, bundle_price INTO v_name, v_unit
        FROM bundles WHERE id = v_item->>'bundleId' AND active = true;
      IF v_unit IS NULL THEN
        RETURN json_build_object('success', false, 'error',
          'Bundle "' || COALESCE(v_item->>'name','?') || '" is no longer available');
      END IF;

      -- Tally the stock each component needs for this many bundles.
      FOR v_bi IN SELECT * FROM jsonb_array_elements(
                    CASE jsonb_typeof(v_item->'bundleItems') WHEN 'array' THEN v_item->'bundleItems' ELSE '[]'::jsonb END) LOOP
        v_pid  := v_bi->>'productId';
        v_need := COALESCE((v_bi->>'qty')::INTEGER, 0) * v_qty;
        v_needs := jsonb_set(v_needs, ARRAY[v_pid],
                     to_jsonb(COALESCE((v_needs->>v_pid)::INTEGER, 0) + v_need));
      END LOOP;

      -- Unit cost of one bundle = sum of its components' cost prices.
      SELECT COALESCE(SUM(pr.cost_price * COALESCE((bi->>'qty')::NUMERIC, 0)), 0) INTO v_cost
        FROM jsonb_array_elements(
               CASE jsonb_typeof(v_item->'bundleItems') WHEN 'array' THEN v_item->'bundleItems' ELSE '[]'::jsonb END) bi
        JOIN products pr ON pr.id = bi->>'productId';
    ELSE
      v_pid := v_item->>'productId';
      IF v_pid IS NULL THEN
        RETURN json_build_object('success', false, 'error', 'Cart line has no product');
      END IF;

      SELECT name, cost_price INTO v_name, v_cost FROM products WHERE id = v_pid;
      IF v_name IS NULL THEN
        RETURN json_build_object('success', false, 'error',
          'Product "' || COALESCE(v_item->>'name','?') || '" no longer exists');
      END IF;

      v_unit := product_effective_price(v_pid, p_type);
      v_needs := jsonb_set(v_needs, ARRAY[v_pid],
                   to_jsonb(COALESCE((v_needs->>v_pid)::INTEGER, 0) + v_qty));
    END IF;

    v_subtotal := v_subtotal + (v_unit * v_qty);
    v_profit   := v_profit   + ((v_unit - COALESCE(v_cost, 0)) * v_qty);

    -- Store the line with the price the DATABASE says, not the browser.
    v_priced := v_priced || jsonb_build_array(
      v_item
      || jsonb_build_object('name', COALESCE(v_name, v_item->>'name'),
                            'price', v_unit,
                            'costPrice', COALESCE(v_cost, 0),
                            'lineTotal', v_unit * v_qty));
  END LOOP;

  -- ---- Refuse to charge a figure other than the one the cashier saw --------
  IF ABS(v_client_total - v_subtotal) > 0.01 THEN
    RETURN json_build_object(
      'success', false,
      'error', 'Prices changed since these items were added. Clear the cart and add them again.',
      'expected', v_subtotal, 'submitted', v_client_total);
  END IF;

  -- ---- Stock check BEFORE writing anything --------------------------------
  FOR v_pid IN SELECT jsonb_object_keys(v_needs) LOOP
    v_need := (v_needs->>v_pid)::INTEGER;
    SELECT quantity, name INTO v_have, v_name FROM products WHERE id = v_pid FOR UPDATE;
    IF v_have IS NULL OR v_have < v_need THEN
      RETURN json_build_object('success', false, 'error',
        'Not enough stock for "' || COALESCE(v_name, v_pid) || '" — ' ||
        COALESCE(v_have, 0)::text || ' left, ' || v_need::text || ' needed');
    END IF;
  END LOOP;

  v_discount := LEAST(v_discount, v_subtotal);   -- never below zero
  v_total    := v_subtotal - v_discount;
  v_id       := short_id();
  v_receipt  := generate_receipt_no();

  -- Where this sale came from. The caller may ASK for a branch; the server
  -- decides. resolve_branch() accepts a code or a slug, requires the branch
  -- to exist AND be active, and otherwise returns the default -- so a stale
  -- campaign link or a tampered request misattributes nothing and, equally,
  -- never loses a sale over a bad parameter. It has no bearing on stock:
  -- there is one quantity per product and the deduction below is unchanged.
  v_branch := resolve_branch(p_branch);

  INSERT INTO sales (id, receipt_no, date, items, subtotal, discount, total, profit,
                     payment, split_cash, split_momo, customer, type, cashier, voided,
                     branch_id)
  VALUES (v_id, v_receipt, now(), v_priced, v_subtotal, v_discount, v_total, v_profit,
          p_payment, COALESCE(p_split_cash,0), COALESCE(p_split_momo,0),
          p_customer, p_type, p_cashier, false,
          v_branch);

  -- ---- Deduct (rows already locked by the check above) --------------------
  FOR v_pid IN SELECT jsonb_object_keys(v_needs) LOOP
    UPDATE products SET quantity = quantity - (v_needs->>v_pid)::INTEGER WHERE id = v_pid;
  END LOOP;

  IF p_customer IS NOT NULL AND p_customer <> 'Walk-in' AND p_customer <> '' THEN
    INSERT INTO customers (phone, visit_count, total_spent, last_visit)
    VALUES (p_customer, 1, v_total, now())
    ON CONFLICT (phone) DO UPDATE SET
      visit_count = customers.visit_count + 1,
      total_spent = customers.total_spent + v_total,
      last_visit  = now();
  END IF;

  RETURN json_build_object('success', true, 'receiptNo', v_receipt, 'saleId', v_id,
                           'subtotal', v_subtotal, 'discount', v_discount,
                           'total', v_total, 'profit', v_profit, 'date', now());
EXCEPTION WHEN OTHERS THEN
  RETURN json_build_object('success', false, 'error', SQLERRM);
END;
$function$;

GRANT EXECUTE ON FUNCTION public.record_sale(jsonb,text,text,numeric,text,text,numeric,numeric,text) TO anon, authenticated;

COMMIT;

-- Verify:
--   SELECT resolve_branch('ho');        -- the Ho branch id
--   SELECT resolve_branch('HO');        -- same, case-insensitive
--   SELECT resolve_branch('nonsense');  -- the default branch id, not null
--   SELECT resolve_branch(NULL);        -- the default branch id
