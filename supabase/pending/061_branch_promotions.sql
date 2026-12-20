-- ===========================================================================
-- 061 — Promotions that belong to a branch
--
-- THE REQUIREMENT
--
-- The same product, the same single stock count, but GHS X in Accra and
-- GHS Y in Ho while a campaign runs. No duplicate products, no duplicate
-- inventory.
--
-- HOW SCOPE IS MODELLED
--
-- `promo_branches` is a join table, and the absence of rows means "every
-- branch". That direction matters: every promotion that exists today
-- continues to apply everywhere without being touched, and a promotion is
-- narrowed by ADDING a row rather than by remembering to add one. The
-- failure mode of forgetting is "it applies everywhere", which is the
-- status quo, instead of "it silently applies nowhere".
--
-- WHY THE PRICE IS DECIDED IN HERE
--
-- product_effective_price() is already what record_sale trusts -- the line
-- is stored with "the price the DATABASE says, not the browser", and a cart
-- whose total disagrees is refused. Making that function branch-aware is
-- therefore the whole of the security story: an Accra customer cannot be
-- given a Ho price by editing anything, because nothing they send is used
-- to choose the price. They can only ask for a branch, and resolve_branch()
-- decides whether that branch is real and active.
--
-- TIMEZONE
--
-- start_date/end_date are DATE and are compared with CURRENT_DATE. The
-- database runs in UTC and Ghana is UTC+0 with no daylight saving, so the
-- server's date IS the Accra date -- verified, not assumed. starts_at and
-- ends_at are timestamptz for campaigns that must begin at a particular
-- hour; being absolute instants they carry no ambiguity at all. When set
-- they take precedence over the whole-day columns.
--
-- Expired promotions stop and scheduled ones start by themselves, because
-- the window is evaluated on every price lookup rather than written into a
-- row by a job that might not run.
--
-- REVERSIBLE
--
--   DROP TABLE IF EXISTS public.promo_branches;
--   ALTER TABLE public.promos DROP COLUMN IF EXISTS starts_at, DROP COLUMN IF EXISTS ends_at;
--   -- then restore product_effective_price/record_sale from the pre-061 dump.
-- ===========================================================================

BEGIN;

-- ── which branches a promotion applies to ────────────────────────────────
CREATE TABLE IF NOT EXISTS public.promo_branches (
  promo_id  text NOT NULL REFERENCES public.promos(id)   ON DELETE CASCADE,
  branch_id text NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  PRIMARY KEY (promo_id, branch_id)
);

COMMENT ON TABLE public.promo_branches IS
  'Narrows a promotion to particular branches. NO ROWS for a promo means it applies to every branch.';

CREATE INDEX IF NOT EXISTS promo_branches_branch_idx ON public.promo_branches (branch_id);

-- ── an optional precise window ───────────────────────────────────────────
ALTER TABLE public.promos
  ADD COLUMN IF NOT EXISTS starts_at timestamptz,
  ADD COLUMN IF NOT EXISTS ends_at   timestamptz;

COMMENT ON COLUMN public.promos.starts_at IS
  'Optional exact start. Takes precedence over start_date when set.';

-- ── the price, per branch ────────────────────────────────────────────────
-- The 2-argument version has to go or a 2-argument call becomes ambiguous
-- against a 3-argument one with a default.
DROP FUNCTION IF EXISTS public.product_effective_price(text, text);

CREATE OR REPLACE FUNCTION public.product_effective_price(
  p_product_id text,
  p_type       text,
  p_branch     text DEFAULT NULL
)
RETURNS numeric
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  v_prod   RECORD;
  v_promo  NUMERIC;
  v_branch TEXT;
BEGIN
  SELECT price, wholesale_price INTO v_prod FROM products WHERE id = p_product_id;
  IF NOT FOUND THEN RETURN NULL; END IF;

  -- Always a real, active branch -- never whatever the caller sent.
  v_branch := resolve_branch(p_branch);

  SELECT MIN((it->>'promoPrice')::NUMERIC) INTO v_promo
    FROM promos pr
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE jsonb_typeof(pr.items) WHEN 'array' THEN pr.items ELSE '[]'::jsonb END
    ) AS it
   WHERE pr.active = true
     -- Whole-day window. CURRENT_DATE is the Accra date: the database runs
     -- in UTC and Ghana is UTC+0 all year. A missing bound is unbounded, so
     -- that a promo with no dates prices the same here as it does on the POS
     -- screen -- otherwise every sale of it is rejected as "stale".
     AND COALESCE(pr.start_date, '-infinity'::date) <= CURRENT_DATE
     AND COALESCE(pr.end_date,    'infinity'::date) >= CURRENT_DATE
     -- Exact window, when one is set. timestamptz against now() is absolute.
     AND (pr.starts_at IS NULL OR pr.starts_at <= now())
     AND (pr.ends_at   IS NULL OR pr.ends_at   >= now())
     -- Branch scope: no rows means every branch.
     AND (
       NOT EXISTS (SELECT 1 FROM promo_branches pb WHERE pb.promo_id = pr.id)
       OR EXISTS (SELECT 1 FROM promo_branches pb
                   WHERE pb.promo_id = pr.id AND pb.branch_id = v_branch)
     )
     AND it->>'productId' = p_product_id
     AND COALESCE((it->>'promoPrice')::NUMERIC, 0) > 0;

  IF v_promo IS NOT NULL AND v_promo > 0 THEN
    RETURN v_promo;
  END IF;

  IF p_type = 'Wholesale' AND COALESCE(v_prod.wholesale_price, 0) > 0 THEN
    RETURN v_prod.wholesale_price;
  END IF;

  RETURN v_prod.price;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.product_effective_price(text, text, text) TO anon, authenticated;

-- ── what a shop front should show, for one branch ────────────────────────
-- So the website never has to decide which promotions it is entitled to.
CREATE OR REPLACE FUNCTION public.active_promos(p_branch text DEFAULT NULL)
RETURNS SETOF public.promos
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT pr.* FROM promos pr
   WHERE pr.active = true
     AND COALESCE(pr.start_date, '-infinity'::date) <= CURRENT_DATE
     AND COALESCE(pr.end_date,    'infinity'::date) >= CURRENT_DATE
     AND (pr.starts_at IS NULL OR pr.starts_at <= now())
     AND (pr.ends_at   IS NULL OR pr.ends_at   >= now())
     AND (
       NOT EXISTS (SELECT 1 FROM promo_branches pb WHERE pb.promo_id = pr.id)
       OR EXISTS (SELECT 1 FROM promo_branches pb
                   WHERE pb.promo_id = pr.id AND pb.branch_id = resolve_branch(p_branch))
     );
$$;

GRANT EXECUTE ON FUNCTION public.active_promos(text) TO anon, authenticated;

-- Staff manage scope; nobody else writes it.
ALTER TABLE public.promo_branches ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS promo_branches_read ON public.promo_branches;
CREATE POLICY promo_branches_read ON public.promo_branches
  FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS promo_branches_write ON public.promo_branches;
CREATE POLICY promo_branches_write ON public.promo_branches
  FOR ALL TO authenticated USING (true) WITH CHECK (true);
GRANT SELECT ON public.promo_branches TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.promo_branches TO authenticated;

-- ── record_sale prices for the branch that is buying ─────────────────────
DROP FUNCTION IF EXISTS public.record_sale(jsonb,text,text,numeric,text,text,numeric,numeric,text);

CREATE OR REPLACE FUNCTION public.record_sale(p_items jsonb, p_customer text, p_payment text, p_discount numeric, p_type text, p_cashier text, p_split_cash numeric DEFAULT 0, p_split_momo numeric DEFAULT 0, p_branch text DEFAULT NULL::text)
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
  -- Resolved before pricing, because what a line costs now depends on which
  -- branch is buying: a Ho-only promotion must not price an Accra sale.
  v_branch := resolve_branch(p_branch);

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

      v_unit := product_effective_price(v_pid, p_type, v_branch);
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

-- A promotion change must reach every open till, so count it as a catalogue
-- change like any other (see 058).
DROP TRIGGER IF EXISTS trg_rev_promo_branches ON public.promo_branches;
CREATE TRIGGER trg_rev_promo_branches
  AFTER INSERT OR UPDATE OR DELETE ON public.promo_branches
  FOR EACH STATEMENT EXECUTE FUNCTION public.bump_catalogue_revision('promos');

COMMIT;
