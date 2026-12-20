-- ===========================================================================
-- 059 — Sales branches, kept separate from where stock is held
--
-- THE DISTINCTION THIS ENCODES
--
-- Ho is a place orders COME FROM, not a place stock SITS. Every item is still
-- picked and packed from the one Accra warehouse, and there is still exactly
-- one quantity per product. Modelling Ho as a warehouse would mean a second
-- stock count, which is the one thing the business explicitly does not have.
--
-- So two tables, deliberately not one:
--
--   branches               where a sale ORIGINATED    (Accra, Ho, ...)
--   fulfillment_locations  which stock pool served it (Central warehouse)
--
-- Today every branch is served by the same single location, so the second
-- table has one row and looks redundant. It is not: the day the business
-- genuinely opens a second warehouse, that is a row here and a different
-- value on an order -- not a schema migration across every historical sale.
-- Collapsing them now would make a sales region and a stock pool the same
-- idea, and they are not.
--
-- NOTHING HERE TOUCHES STOCK
--
-- record_sale already takes stock under `SELECT ... FOR UPDATE` followed by a
-- single decrementing UPDATE, which is what makes two cashiers racing the
-- last unit safe. Branch is metadata recorded alongside a sale; it does not
-- appear anywhere in that path, and it must not. One catalogue, one quantity,
-- whoever sold it.
--
-- BRANCHES ARE DATA
--
-- Nothing in the application should ever read `code = 'HO'`. Adding Kumasi is
-- an INSERT here, not a deploy. That is why the campaign URL is a column
-- (`slug`) rather than a route in the code.
--
-- REVERSIBLE
--
--   ALTER TABLE public.sales            DROP COLUMN IF EXISTS branch_id, DROP COLUMN IF EXISTS fulfillment_location_id;
--   ALTER TABLE public.whatsapp_orders  DROP COLUMN IF EXISTS branch_id, DROP COLUMN IF EXISTS fulfillment_location_id;
--   DROP FUNCTION IF EXISTS public.set_default_origin() CASCADE;
--   DROP TABLE IF EXISTS public.branches, public.fulfillment_locations;
--
-- No existing column is altered, no id changes, no row is rewritten beyond
-- the one-time backfill of the two new columns.
-- ===========================================================================

BEGIN;

-- ── where a sale came from ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.branches (
  id           text PRIMARY KEY DEFAULT short_id(),
  code         text UNIQUE NOT NULL,          -- ACCRA, HO  (stable, for humans)
  name         text NOT NULL,                 -- Accra
  display_name text,                          -- Accra / Makati
  slug         text UNIQUE NOT NULL,          -- accra, ho  -> the campaign URL
  region       text,
  active       boolean NOT NULL DEFAULT true,
  is_default   boolean NOT NULL DEFAULT false,
  sort_order   integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.branches IS
  'A sales origin, not a warehouse. Stock is central; see fulfillment_locations.';
COMMENT ON COLUMN public.branches.slug IS
  'Campaign URL segment. /ho opens the shop already in the Ho context.';

-- Exactly one default, enforced rather than assumed: two defaults would make
-- which branch an untagged order belongs to a matter of row order.
DROP INDEX IF EXISTS branches_one_default;
CREATE UNIQUE INDEX branches_one_default ON public.branches ((is_default)) WHERE is_default;

-- ── which stock pool served it ────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.fulfillment_locations (
  id         text PRIMARY KEY DEFAULT short_id(),
  code       text UNIQUE NOT NULL,
  name       text NOT NULL,
  active     boolean NOT NULL DEFAULT true,
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.fulfillment_locations IS
  'Where stock is physically held and packed. One row today; the seam for a second warehouse later.';

DROP INDEX IF EXISTS fulfillment_one_default;
CREATE UNIQUE INDEX fulfillment_one_default ON public.fulfillment_locations ((is_default)) WHERE is_default;

-- ── seed ──────────────────────────────────────────────────────────────────
INSERT INTO public.fulfillment_locations (code, name, is_default)
VALUES ('CENTRAL', 'Central Accra warehouse', true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.branches (code, name, display_name, slug, region, is_default, sort_order)
VALUES
  ('ACCRA', 'Accra', 'Accra / Makati', 'accra', 'Greater Accra', true, 1),
  ('HO',    'Ho',    'Ho',             'ho',    'Volta',         false, 2)
ON CONFLICT (code) DO NOTHING;

-- ── record the origin on anything that is a sale ──────────────────────────
ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS branch_id text REFERENCES public.branches(id),
  ADD COLUMN IF NOT EXISTS fulfillment_location_id text REFERENCES public.fulfillment_locations(id);

ALTER TABLE public.whatsapp_orders
  ADD COLUMN IF NOT EXISTS branch_id text REFERENCES public.branches(id),
  ADD COLUMN IF NOT EXISTS fulfillment_location_id text REFERENCES public.fulfillment_locations(id);

-- Everything that already exists was sold before Ho existed, so it belongs to
-- the default branch and the only warehouse there has ever been. This is the
-- one write over historical rows, and it adds a value where there was none --
-- it changes no total, no date, no id and no status, so existing reports read
-- exactly as they did.
UPDATE public.sales
   SET branch_id = (SELECT id FROM public.branches WHERE is_default),
       fulfillment_location_id = (SELECT id FROM public.fulfillment_locations WHERE is_default)
 WHERE branch_id IS NULL;

UPDATE public.whatsapp_orders
   SET branch_id = (SELECT id FROM public.branches WHERE is_default),
       fulfillment_location_id = (SELECT id FROM public.fulfillment_locations WHERE is_default)
 WHERE branch_id IS NULL;

-- ── anything inserted from now on carries an origin ───────────────────────
-- A default expression cannot be used: it would hard-code today's default
-- branch id into the column definition, and the point of is_default is that
-- it can move. A trigger reads it at insert time instead.
CREATE OR REPLACE FUNCTION public.set_default_origin()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.branch_id IS NULL THEN
    NEW.branch_id := (SELECT id FROM public.branches WHERE is_default);
  END IF;
  IF NEW.fulfillment_location_id IS NULL THEN
    NEW.fulfillment_location_id := (SELECT id FROM public.fulfillment_locations WHERE is_default);
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_origin_sales ON public.sales;
CREATE TRIGGER trg_origin_sales BEFORE INSERT ON public.sales
  FOR EACH ROW EXECUTE FUNCTION public.set_default_origin();

DROP TRIGGER IF EXISTS trg_origin_orders ON public.whatsapp_orders;
CREATE TRIGGER trg_origin_orders BEFORE INSERT ON public.whatsapp_orders
  FOR EACH ROW EXECUTE FUNCTION public.set_default_origin();

-- Backfilled and defaulted, so it can be required from here on. A sale with
-- no origin is a reporting hole nobody notices until the quarter ends.
ALTER TABLE public.sales            ALTER COLUMN branch_id SET NOT NULL;
ALTER TABLE public.whatsapp_orders  ALTER COLUMN branch_id SET NOT NULL;

-- ── reporting reads by branch and date; make that cheap ───────────────────
CREATE INDEX IF NOT EXISTS sales_branch_date_idx           ON public.sales (branch_id, date DESC);
CREATE INDEX IF NOT EXISTS whatsapp_orders_branch_date_idx ON public.whatsapp_orders (branch_id, date DESC);

-- ── who may read what ─────────────────────────────────────────────────────
-- The shop front has to show a customer which branch they are shopping from,
-- and a campaign link has to resolve a slug before anyone signs in, so the
-- branch list is public. It holds no customer data: a name, a code and a
-- slug. Writing is staff-only.
ALTER TABLE public.branches ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS branches_read ON public.branches;
CREATE POLICY branches_read ON public.branches
  FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS branches_write ON public.branches;
CREATE POLICY branches_write ON public.branches
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

ALTER TABLE public.fulfillment_locations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS fulfillment_read ON public.fulfillment_locations;
CREATE POLICY fulfillment_read ON public.fulfillment_locations
  FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS fulfillment_write ON public.fulfillment_locations;
CREATE POLICY fulfillment_write ON public.fulfillment_locations
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

GRANT SELECT ON public.branches, public.fulfillment_locations TO anon, authenticated;
GRANT INSERT, UPDATE ON public.branches, public.fulfillment_locations TO authenticated;
-- No DELETE for anyone: a branch with orders must be deactivated, not removed,
-- or its history loses the thing that says where it came from. The foreign
-- keys would refuse anyway; this makes the intent explicit.
REVOKE DELETE ON public.branches, public.fulfillment_locations FROM anon, authenticated;

COMMIT;

-- Verify:
--   SELECT code, name, slug, active, is_default FROM branches ORDER BY sort_order;
--   SELECT branch_id, count(*) FROM sales GROUP BY 1;             -- all on ACCRA
--   SELECT count(*) FROM sales WHERE branch_id IS NULL;           -- 0
--   INSERT INTO sales (...) with no branch_id -> trigger fills the default
