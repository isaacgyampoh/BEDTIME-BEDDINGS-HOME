-- 069: the API hears about schema changes
--
-- WHY THIS EXISTS
-- Migration 067 added products.branch_id. The database took it immediately,
-- and reads of the column worked at once -- PostgREST passes a select list
-- straight to Postgres. Writes did not. PostgREST builds an INSERT/UPDATE
-- column list from an in-memory schema cache, and that cache was loaded
-- before the column existed, so every attempt to save a product came back:
--
--   PGRST204  Could not find the 'branch_id' column of 'products'
--             in the schema cache
--
-- The shop could not add a product for ~12 hours and nothing in the logs
-- said why, because the failure never reached the database.
--
-- A stock Supabase install ships two event triggers that NOTIFY PostgREST
-- whenever DDL runs. This self-hosted stack has none -- `select count(*)
-- from pg_event_trigger` returned 0 in bedtime, everytinroom, myfood and
-- coldstore alike. Reloading has therefore been a manual step that is only
-- remembered when something is already broken.
--
-- This installs the triggers for bedtime. Event triggers are per-database,
-- so the other apps on this server are untouched.
--
-- The functions live in `extensions`, not `public`: PGRST_DB_SCHEMAS=public,
-- and nothing that need not be reachable over HTTP should sit there.
--
-- Idempotent: safe to run again.

CREATE OR REPLACE FUNCTION extensions.pgrst_ddl_watch()
RETURNS event_trigger
LANGUAGE plpgsql
AS $$
DECLARE
  cmd record;
BEGIN
  FOR cmd IN SELECT * FROM pg_event_trigger_ddl_commands()
  LOOP
    IF cmd.command_tag IN (
      'CREATE SCHEMA', 'ALTER SCHEMA',
      'CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO', 'ALTER TABLE',
      'CREATE FOREIGN TABLE', 'ALTER FOREIGN TABLE',
      'CREATE VIEW', 'ALTER VIEW',
      'CREATE MATERIALIZED VIEW', 'ALTER MATERIALIZED VIEW',
      'CREATE FUNCTION', 'ALTER FUNCTION',
      'CREATE TRIGGER',
      'CREATE TYPE', 'ALTER TYPE',
      'CREATE RULE',
      'COMMENT'
    )
    -- a temp table is nobody's business but the session that made it
    AND cmd.schema_name IS DISTINCT FROM 'pg_temp'
    THEN
      NOTIFY pgrst, 'reload schema';
    END IF;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION extensions.pgrst_drop_watch()
RETURNS event_trigger
LANGUAGE plpgsql
AS $$
DECLARE
  obj record;
BEGIN
  FOR obj IN SELECT * FROM pg_event_trigger_dropped_objects()
  LOOP
    IF obj.object_type IN (
      'schema', 'table', 'foreign table', 'view', 'materialized view',
      'function', 'trigger', 'type', 'rule'
    )
    AND obj.is_temporary IS false
    THEN
      NOTIFY pgrst, 'reload schema';
    END IF;
  END LOOP;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_event_trigger WHERE evtname = 'pgrst_ddl_watch') THEN
    CREATE EVENT TRIGGER pgrst_ddl_watch
      ON ddl_command_end
      EXECUTE FUNCTION extensions.pgrst_ddl_watch();
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_event_trigger WHERE evtname = 'pgrst_drop_watch') THEN
    CREATE EVENT TRIGGER pgrst_drop_watch
      ON sql_drop
      EXECUTE FUNCTION extensions.pgrst_drop_watch();
  END IF;
END;
$$;

-- and bring the cache up to date right now, for whatever has already changed
NOTIFY pgrst, 'reload schema';
