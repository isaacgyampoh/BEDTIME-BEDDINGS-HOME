-- ===========================================================================
-- 057 — Product cost prices are staff-only
--
-- Found 30 Nov 2026 (Nexus Control onboarding): with no key at all,
--   GET https://api.bedtimehome.com/rest/v1/products
-- returned every product WITH cost_price, i.e. the margin on every item.
--
-- WHY
-- 004 created `products_select ... TO anon USING (true)` and 043 kept it on
-- purpose ("it is a shop"). A row policy cannot hide a column, and anon held
-- table-wide SELECT, so the shop's read access included cost_price.
--
-- FIX (column privileges, enforced by PostgreSQL; Realtime also filters change
-- payloads by column privilege, so live updates stop carrying cost_price too)
--   anon          SELECT only on the columns the public pages request:
--                 storefront/src/App.jsx  id,name,category,description,price,
--                   wholesale_price,wholesale_min_qty,quantity,image,created_at
--                 src/pages/Catalog.jsx   (a subset of the above)
--   authenticated unchanged — staff sessions (043) keep every column.
-- group_tag (internal grouping) is not granted either: no public page reads it.
--
-- Nothing in the shop changes: every public products query names its columns,
-- and no public page selects *. SECURITY DEFINER functions are unaffected.
-- ===========================================================================
BEGIN;

REVOKE SELECT ON public.products FROM anon;
GRANT SELECT (id, name, category, description, price, wholesale_price,
              wholesale_min_qty, quantity, image, created_at)
  ON public.products TO anon;

-- Writes were already staff-only (043); make the grants say so too.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.products FROM anon;

-- Staff keep full read access.
GRANT SELECT ON public.products TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- Verify (anonymous):
--   GET /rest/v1/products?select=id,name,price,quantity,image   -> 200
--   GET /rest/v1/products?select=cost_price                       -> 401/42501
--   GET /rest/v1/products                       (select *)        -> 401/42501
-- Verify (staff session): select=id,cost_price                    -> 200
