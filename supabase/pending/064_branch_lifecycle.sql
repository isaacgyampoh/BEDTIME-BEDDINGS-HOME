-- A branch has a lifecycle, not an on/off switch.
--
-- Ho is opening for a campaign and will close again afterwards, perhaps to
-- reopen, perhaps permanently. "Closed" must never mean "deleted": the sales,
-- the orders, the receipts, the promotions and the reporting all stay exactly
-- where they are, and reopening is one click, not a rebuild.
--
--   draft     set up, never traded
--   active    trading, subject to its operating window
--   inactive  temporarily closed, everything kept
--   archived  closed for good, everything kept
--
-- `active boolean` is KEPT and kept in step by a trigger, in both directions.
-- Every query and policy written against it goes on working untouched, and
-- nothing can set one without the other drifting into disagreement.

BEGIN;

ALTER TABLE public.branches
  ADD COLUMN IF NOT EXISTS status       text,
  ADD COLUMN IF NOT EXISTS active_from  timestamptz,
  ADD COLUMN IF NOT EXISTS active_until timestamptz;

UPDATE public.branches
   SET status = CASE WHEN active THEN 'active' ELSE 'inactive' END
 WHERE status IS NULL;

ALTER TABLE public.branches
  ALTER COLUMN status SET DEFAULT 'active',
  ALTER COLUMN status SET NOT NULL;

DO $$ BEGIN
  ALTER TABLE public.branches ADD CONSTRAINT branches_status_valid
    CHECK (status IN ('draft', 'active', 'inactive', 'archived'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- An operating period that ends before it starts is a typo, not a schedule.
DO $$ BEGIN
  ALTER TABLE public.branches ADD CONSTRAINT branches_window_ordered
    CHECK (active_from IS NULL OR active_until IS NULL OR active_until > active_from);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- The shop cannot be left with nowhere to trade from.
DO $$ BEGIN
  ALTER TABLE public.branches ADD CONSTRAINT branches_default_is_active
    CHECK (NOT is_default OR status = 'active');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE OR REPLACE FUNCTION public.sync_branch_status()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'active' THEN
      NEW.active := false;
    ELSIF NOT NEW.active THEN
      NEW.status := 'inactive';
    END IF;
  ELSE
    -- A status change is the richer statement, so it wins when both move.
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      NEW.active := (NEW.status = 'active');
    ELSIF NEW.active IS DISTINCT FROM OLD.active THEN
      NEW.status := CASE WHEN NEW.active THEN 'active' ELSE 'inactive' END;
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS branches_sync_status ON public.branches;
CREATE TRIGGER branches_sync_status
  BEFORE INSERT OR UPDATE ON public.branches
  FOR EACH ROW EXECUTE FUNCTION public.sync_branch_status();

-- Is this branch trading right now?
--
-- Derived, never stored. A stored "open" flag needs something to run at the
-- closing instant, and a job that does not run on time is a branch that does
-- not close. The window is read at the moment the question is asked.
CREATE OR REPLACE FUNCTION public.branch_is_open(p_id text, p_at timestamptz DEFAULT now())
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.branches b
     WHERE b.id = p_id
       AND b.status = 'active'
       AND (b.active_from  IS NULL OR p_at >= b.active_from)
       AND (b.active_until IS NULL OR p_at <= b.active_until)
  );
$$;

-- The branch a caller ASKED for, open or not, or NULL if they named nothing
-- recognisable. The difference between "asked for a closed branch" and "asked
-- for nothing" is what lets the till refuse instead of quietly selling the
-- sale as somewhere else.
CREATE OR REPLACE FUNCTION public.branch_named(p_branch text)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT b.id FROM public.branches b
   WHERE btrim(coalesce(p_branch, '')) <> ''
     AND (b.id = btrim(p_branch)
       OR lower(b.code) = lower(btrim(p_branch))
       OR lower(b.slug) = lower(btrim(p_branch)))
   LIMIT 1;
$$;

-- resolve_branch now honours the operating window as well as the status, so a
-- closed branch cannot price a sale, cannot carry a promotion and cannot be
-- stamped on an order. Unknown or closed still falls back to the default,
-- which is what keeps the shop front working for a customer holding a stale
-- campaign link: they shop the main branch instead of hitting an error.
CREATE OR REPLACE FUNCTION public.resolve_branch(p_branch text)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT COALESCE(
    (SELECT b.id FROM public.branches b
      WHERE b.status = 'active'
        AND (b.active_from  IS NULL OR now() >= b.active_from)
        AND (b.active_until IS NULL OR now() <= b.active_until)
        AND (b.id = btrim(coalesce(p_branch, ''))
          OR lower(b.code) = lower(btrim(coalesce(p_branch, '')))
          OR lower(b.slug) = lower(btrim(coalesce(p_branch, ''))))
      LIMIT 1),
    (SELECT b.id FROM public.branches b WHERE b.is_default LIMIT 1)
  );
$$;

GRANT EXECUTE ON FUNCTION public.branch_is_open(text, timestamptz) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.branch_named(text) TO anon, authenticated;

COMMIT;
