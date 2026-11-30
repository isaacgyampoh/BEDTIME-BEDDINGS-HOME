#!/usr/bin/env bash
# Replay the whole migration history into a throwaway local database, then apply
# the staged files in supabase/pending/ on top and exercise the paths they touch.
#
# This exists because the alternative is finding out on a live shop. It needs a
# local Postgres (Postgres.app is fine) and touches nothing but its own two
# scratch databases. Usage: ./scripts/verify-sql-locally.sh
set -uo pipefail
PATH="/Applications/Postgres.app/Contents/Versions/latest/bin:$PATH"
DB=bedtime_057_check
HARNESS="${TMPDIR:-/tmp}/bedtime-057-harness"
MIG=supabase/migrations
say () { printf '%s\n' "$*"; }

command -v psql >/dev/null || { say "no psql on PATH"; exit 1; }

# ---------------------------------------------------------------- shims
# A plain Postgres has no pg_cron, no pg_net and no supabase_realtime, and keeps
# pgcrypto's crypt()/gen_salt() in a schema the migrations do not name.
mkdir -p "$HARNESS"
cat > "$HARNESS/prelude.sql" <<'SQL'
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS storage;
CREATE SCHEMA IF NOT EXISTS cron;
CREATE SCHEMA IF NOT EXISTS net;
CREATE EXTENSION IF NOT EXISTS pgcrypto    WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA extensions;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon')          THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role')  THEN CREATE ROLE service_role NOLOGIN; END IF;
END $$;
GRANT USAGE ON SCHEMA public, extensions TO anon, authenticated, service_role;
-- Supabase hands anon and authenticated full rights on everything in `public`
-- and keeps doing so for tables created later. The migrations then take rights
-- away selectively, so without this baseline a REVOKE proves nothing.
GRANT ALL ON ALL TABLES    IN SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES    TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.uuid_generate_v4() RETURNS uuid LANGUAGE sql AS $$ SELECT extensions.uuid_generate_v4() $$;
CREATE OR REPLACE FUNCTION public.crypt(text,text)   RETURNS text LANGUAGE sql AS $$ SELECT extensions.crypt($1,$2) $$;
CREATE OR REPLACE FUNCTION public.gen_salt(text,int)  RETURNS text LANGUAGE sql AS $$ SELECT extensions.gen_salt($1,$2) $$;
CREATE OR REPLACE FUNCTION public.gen_salt(text)      RETURNS text LANGUAGE sql AS $$ SELECT extensions.gen_salt($1) $$;
CREATE TABLE IF NOT EXISTS cron.job (jobid bigserial primary key, jobname text, schedule text, command text, active boolean default true);
CREATE TABLE IF NOT EXISTS cron.job_run_details (jobid bigint, runid bigserial, status text, return_message text, start_time timestamptz default now(), end_time timestamptz);
CREATE OR REPLACE FUNCTION cron.schedule(job_name text, schedule text, command text) RETURNS bigint LANGUAGE sql AS $$ INSERT INTO cron.job(jobname,schedule,command) VALUES ($1,$2,$3) RETURNING jobid $$;
CREATE OR REPLACE FUNCTION cron.schedule(schedule text, command text) RETURNS bigint LANGUAGE sql AS $$ INSERT INTO cron.job(jobname,schedule,command) VALUES (NULL,$1,$2) RETURNING jobid $$;
CREATE OR REPLACE FUNCTION cron.unschedule(job_name text) RETURNS boolean LANGUAGE sql AS $$ DELETE FROM cron.job WHERE jobname=$1 RETURNING true $$;
CREATE OR REPLACE FUNCTION cron.unschedule(job_id bigint)  RETURNS boolean LANGUAGE sql AS $$ DELETE FROM cron.job WHERE jobid=$1 RETURNING true $$;
CREATE OR REPLACE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}', params jsonb DEFAULT '{}', headers jsonb DEFAULT '{}', timeout_milliseconds int DEFAULT 5000) RETURNS bigint LANGUAGE sql AS $$ SELECT 1::bigint $$;
CREATE TABLE IF NOT EXISTS net._http_response (id bigint, status_code int, content text, created timestamptz default now(), error_msg text);
CREATE OR REPLACE FUNCTION auth.uid()  RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'anon'::text $$;
CREATE TABLE IF NOT EXISTS storage.buckets (id text primary key, name text, public boolean default false);
CREATE TABLE IF NOT EXISTS storage.objects (id uuid default extensions.uuid_generate_v4() primary key, bucket_id text, name text, owner uuid, created_at timestamptz default now(), metadata jsonb);
SQL

# pg_cron and pg_net cannot be installed here, so the CREATE EXTENSION lines are
# neutralised in COPIES. The migrations themselves are never edited.
rm -rf "$HARNESS/mig"; mkdir -p "$HARNESS/mig"; cp $MIG/0*.sql "$HARNESS/mig/"
perl -0pi -e 's/CREATE EXTENSION IF NOT EXISTS\s+"?(pg_cron|pg_net)"?[^;]*;/-- [harness] $1 is Supabase-only;/gi' "$HARNESS"/mig/*.sql

dropdb --if-exists "$DB" >/dev/null 2>&1
createdb "$DB" || exit 1
psql -q -d "$DB" -c "ALTER DATABASE $DB SET search_path = public, extensions, cron, net;" >/dev/null
# supabase_realtime must exist BEFORE 001 runs, or 001 dies on its last statement
psql -q -d "$DB" -c "CREATE PUBLICATION supabase_realtime;" >/dev/null 2>&1
psql -q -d "$DB" -v ON_ERROR_STOP=1 -f "$HARNESS/prelude.sql" >/dev/null || exit 1

# ------------------------------------------------- the history, once, in order
say "== replaying the migration history =="
fail=0
for f in $(ls "$HARNESS"/mig/0*.sql | sort | grep -vE '04[2-7]_'); do
  out=$(psql -q -d "$DB" -v ON_ERROR_STOP=1 -f "$f" 2>&1) || {
    fail=$((fail+1)); printf '   FAIL %-38s %s\n' "$(basename "$f")" "$(echo "$out" | grep -m1 ERROR | cut -c1-90)"; }
done
say "   failures: $fail"
# Nothing may re-run 001 afterwards: its CREATE OR REPLACE would undo 016's
# hardening of record_sale, which is what makes 042 safe.
secdef=$(psql -q -A -t -d "$DB" -c "select prosecdef from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and proname='record_sale'")
say "   record_sale is SECURITY DEFINER: $secdef   <- 042 depends on this"
[ "$secdef" = "t" ] || { say "   ABORT: it is not, so revoking INSERT on sales would break the till"; exit 1; }

# ----------------------------------------------------- apply-now.sql, then use it

# ---------------------------------------------- production's applied state, then 057
for f in apply-now.sql apply-after-sessions.sql 055_orders_and_margins_not_public.sql 056_one_order_per_payment_reference.sql 057_products_cost_private.sql; do
  out=$(psql -q -d "$DB" -v ON_ERROR_STOP=1 -f "supabase/pending/$f" 2>&1) && say "   applied $f" || { say "   FAILED $f:"; echo "$out" | grep -m3 ERROR; exit 1; }
done
psql -q -d "$DB" -c "INSERT INTO products (id, name, category, cost_price, price, quantity) VALUES ('t057a','Harness pillow','Bedding',42,85,3)" >/dev/null 2>&1 \
  || psql -q -d "$DB" -c "INSERT INTO products (name, category, cost_price, price, quantity) VALUES ('Harness pillow','Bedding',42,85,3)" >/dev/null

say ""; say "== 057: the public shop (anon) =="
pass=0; failn=0
t () {  # t <expect: ok|denied> <role> <sql> <label>
  out=$(psql -q -A -t -d "$DB" -v ON_ERROR_STOP=1 -c "SET ROLE $2; $3" 2>&1); rc=$?
  if { [ "$1" = ok ] && [ $rc = 0 ]; } || { [ "$1" = denied ] && echo "$out" | grep -q "permission denied"; }; then pass=$((pass+1)); say "   PASS $4"
  else failn=$((failn+1)); say "   FAIL $4 -> $(echo "$out" | head -1)"; fi
}
t ok     anon "SELECT id,name,category,description,price,wholesale_price,wholesale_min_qty,quantity,image,created_at FROM products ORDER BY created_at DESC" "storefront catalogue query (storefront/src/App.jsx:240)"
t ok     anon "SELECT id,name,quantity FROM products"                                    "storefront stock re-check at checkout (App.jsx:410)"
t ok     anon "SELECT id,name,category,price,wholesale_price,wholesale_min_qty,quantity,image FROM products ORDER BY name" "public catalogue page (src/pages/Catalog.jsx)"
t denied anon "SELECT cost_price FROM products"                                          "anon cannot read cost_price"
t denied anon "SELECT * FROM products"                                                   "anon select * refused (cannot sneak cost_price)"
t denied anon "SELECT group_tag FROM products"                                           "anon cannot read internal group_tag"
t denied anon "UPDATE products SET price = 1"                                            "anon cannot change prices"
t denied anon "SELECT count(*) FROM product_price_history"                               "anon cannot read margin history"
t ok     anon "SELECT count(*) FROM bundles"                                             "bundles still public"
t ok     anon "SELECT count(*) FROM promos"                                              "promos still public"
say ""; say "== 057: staff (authenticated) =="
t ok authenticated "SELECT id,name,category,cost_price,price,wholesale_price,wholesale_min_qty,quantity,image,group_tag,description FROM products" "till product load (src/hooks/useStore.js:308)"
t ok authenticated "SELECT * FROM products"                                               "staff select *"
t ok authenticated "UPDATE products SET price = price WHERE name = 'Harness pillow'"      "staff can edit products"
cols=$(psql -q -A -t -d "$DB" -c "select string_agg(column_name, ',' order by column_name) from information_schema.column_privileges where table_name='products' and grantee='anon' and privilege_type='SELECT'")
say ""; say "   anon may read: $cols"
say "   result: $pass passed, $failn failed"
dropdb --if-exists "$DB" >/dev/null 2>&1
[ "$failn" = 0 ]
