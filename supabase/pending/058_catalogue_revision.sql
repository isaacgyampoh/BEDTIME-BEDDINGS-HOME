-- ===========================================================================
-- 058 — A revision counter per catalogue resource
--
-- WHAT THIS IS FOR
--
-- A till has to find out that a price, a product or a promotion changed,
-- without re-downloading the catalogue to discover that nothing did. 721
-- products is ~200 KB a poll; at one poll a minute per terminal that is
-- pointless traffic forever.
--
-- This is the cheapest possible question: one table, four rows, a bigint
-- each. A till asks "what revision are you on?" -- about 120 bytes -- and
-- refetches ONLY the resources whose number moved.
--
-- WHY NOT updated_at, AND WHY NOT REALTIME
--
-- products, promos and bundles have `created_at` but no `updated_at`, so a
-- timestamp cannot see an edit -- changing a price leaves every timestamp
-- and the row count exactly as they were, which is precisely the change that
-- matters most here. Adding updated_at to each table would work for edits
-- but still misses DELETE.
--
-- Realtime would have been the obvious answer and is not available: this
-- database had no `supabase_realtime` publication at all (fixed in 057), and
-- with one it still refuses to subscribe because its `realtime` schema is at
-- 20240321100241 while the running Realtime v2.148.3 expects a much later
-- one -- `realtime.list_changes` is missing `slot_changes_count`. Another
-- tenant on the same server is on 20261009120000, so this database's schema
-- is roughly twenty months behind the container that reads it. Repairing
-- that is surgery on a shared service; a revision counter is four rows and
-- cannot break anyone else.
--
-- A counter also behaves correctly where a websocket does not: a till that
-- was asleep, offline, or simply not listening finds out the moment it asks,
-- instead of having missed the broadcast.
--
-- REVERSIBLE
--
--   DROP TABLE IF EXISTS public.catalogue_revision CASCADE;
--   DROP FUNCTION IF EXISTS public.bump_catalogue_revision() CASCADE;
--
-- The triggers go with the function. Nothing else is touched: no existing
-- table is altered, no row is rewritten, no id changes.
-- ===========================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.catalogue_revision (
  resource    text PRIMARY KEY,
  revision    bigint NOT NULL DEFAULT 1,
  changed_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.catalogue_revision IS
  'One row per catalogue resource. Bumped by trigger on any change so a till can detect staleness in one tiny request. See supabase/pending/058.';

INSERT INTO public.catalogue_revision (resource) VALUES
  ('products'), ('promos'), ('bundles'), ('settings')
ON CONFLICT (resource) DO NOTHING;

-- The bumper. TG_ARGV[0] names the resource so one function serves them all.
CREATE OR REPLACE FUNCTION public.bump_catalogue_revision()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.catalogue_revision
     SET revision = revision + 1, changed_at = now()
   WHERE resource = TG_ARGV[0];
  RETURN NULL;              -- AFTER trigger; the return value is ignored
END $$;

-- STATEMENT-level, not row-level: importing fifty products should move the
-- counter once, not fifty times. A till only needs to know THAT something
-- changed; it then refetches that resource.
DROP TRIGGER IF EXISTS trg_rev_products ON public.products;
CREATE TRIGGER trg_rev_products
  AFTER INSERT OR UPDATE OR DELETE ON public.products
  FOR EACH STATEMENT EXECUTE FUNCTION public.bump_catalogue_revision('products');

DROP TRIGGER IF EXISTS trg_rev_promos ON public.promos;
CREATE TRIGGER trg_rev_promos
  AFTER INSERT OR UPDATE OR DELETE ON public.promos
  FOR EACH STATEMENT EXECUTE FUNCTION public.bump_catalogue_revision('promos');

DROP TRIGGER IF EXISTS trg_rev_bundles ON public.bundles;
CREATE TRIGGER trg_rev_bundles
  AFTER INSERT OR UPDATE OR DELETE ON public.bundles
  FOR EACH STATEMENT EXECUTE FUNCTION public.bump_catalogue_revision('bundles');

DROP TRIGGER IF EXISTS trg_rev_settings ON public.store_settings;
CREATE TRIGGER trg_rev_settings
  AFTER INSERT OR UPDATE OR DELETE ON public.store_settings
  FOR EACH STATEMENT EXECUTE FUNCTION public.bump_catalogue_revision('settings');

-- Readable by anyone who can read the catalogue it describes, and by nobody
-- for writing: only the triggers move it, and they are SECURITY DEFINER.
ALTER TABLE public.catalogue_revision ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS catalogue_revision_read ON public.catalogue_revision;
CREATE POLICY catalogue_revision_read ON public.catalogue_revision
  FOR SELECT TO anon, authenticated USING (true);

GRANT SELECT ON public.catalogue_revision TO anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.catalogue_revision FROM anon, authenticated;

COMMIT;

-- Verify:
--   SELECT * FROM public.catalogue_revision;
--   UPDATE products SET name = name WHERE id = (SELECT id FROM products LIMIT 1);
--   SELECT * FROM public.catalogue_revision WHERE resource='products';  -- +1
