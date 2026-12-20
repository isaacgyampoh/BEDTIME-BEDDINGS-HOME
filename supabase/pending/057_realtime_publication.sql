-- ===========================================================================
-- 057 — Restore the realtime publication
--
-- WHAT WAS WRONG
--
-- `SELECT * FROM pg_publication` returned NOTHING on this database. There is
-- no `supabase_realtime` publication, so every postgres_changes subscription
-- the POS makes -- products, sales, whatsapp_orders -- has been receiving
-- nothing at all since the migration. The websocket connects and
-- authenticates (the gateway log shows 101 Switching Protocols), the Realtime
-- container is healthy, and it sits there logging connection metrics because
-- there is no publication for it to read.
--
-- app-full-resync.sh drops and recreates `public`, which takes the
-- publication with it, and nothing recreated it. The same is true of the
-- other tenant on this platform, so it is a platform gap rather than a
-- one-off: no self-hosted app here has ever had working postgres_changes.
--
-- WHY IT LOOKED FINE ON THE WEB AND NOT ON THE TILL
--
-- The web POS is reloaded often -- a new tab, a sign-in, a refresh -- and
-- every reload calls loadAll(). A desktop till runs in kiosk mode for days,
-- so without realtime it never learns that a price or a promotion changed.
-- Same bug; only the usage pattern differs.
--
-- WHY ONLY THESE FOUR TABLES
--
-- The catalogue: exactly what has to reach an open till the moment it
-- changes, and exactly what the POS already subscribes to or should.
--
-- `sales` and `whatsapp_orders` are deliberately LEFT OUT. They carry
-- customer names, phone numbers, addresses and payment references, and the
-- POS opens its realtime socket with the public anon key in the query string.
-- Realtime is supposed to apply row policies per subscriber, but "supposed
-- to" is not a thing to take on trust with customer data when the same
-- information already reaches the till by other means: orders refresh on the
-- 20-second reconciliation poll and on every user action. The catalogue
-- tables are already readable by anon through PostgREST, so publishing them
-- discloses nothing that the shop front does not already serve.
--
-- REPLICA IDENTITY
--
-- All four are `d` (default -- the primary key), which is what postgres_changes
-- needs to identify a changed row. FULL is only required if a subscriber needs
-- the OLD values of an UPDATE, and nothing here does: the handlers refetch.
--
-- REVERSIBLE
--
--   DROP PUBLICATION IF EXISTS supabase_realtime;
--
-- Dropping it also drops any replication slot Realtime made from it, so WAL
-- is not retained afterwards.
-- ===========================================================================

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    RAISE NOTICE 'supabase_realtime already exists; leaving it alone';
  ELSE
    -- Catalogue only. See the note above before adding a table that holds
    -- customer data.
    CREATE PUBLICATION supabase_realtime
      FOR TABLE public.products,
                public.promos,
                public.bundles,
                public.store_settings;
    RAISE NOTICE 'created supabase_realtime for the catalogue tables';
  END IF;
END $$;

COMMIT;

-- Verify:
--   SELECT tablename FROM pg_publication_tables WHERE pubname='supabase_realtime';
--     -> bundles, products, promos, store_settings
--
--   Then change a product and watch an open POS update without a reload.
--
-- Watch once after applying, because a publication whose slot is never
-- consumed retains WAL:
--   SELECT slot_name, active, pg_size_pretty(pg_current_wal_lsn()-restart_lsn)
--   FROM pg_replication_slots;
