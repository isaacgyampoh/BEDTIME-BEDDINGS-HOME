-- A product belongs to a branch.
--
-- Until now it did not. There was one catalogue of 721 products with no branch
-- column at all, so "show Ho's products" had no answer to give and the shop
-- front showed every product to every branch. That was not a fallback -- there
-- was no rule saying "if Ho has none, use the main branch's", and nothing to
-- delete. There was simply no such thing as a Ho product.
--
-- Now there is. Every existing product belongs to the main branch, because
-- that is whose catalogue it has always been and whose stock figure it carries.
-- Ho starts with none, which is the correct and intended answer: its storefront
-- is empty until the owner adds products to it by hand.
--
-- branch_id is NOT NULL with no default on purpose. A product that forgets to
-- say which branch it belongs to would be invisible in every branch, which is
-- the kind of silence this codebase has been bitten by before; better that the
-- insert fails and says so.
--
-- Stock needs no second table: a Ho product is its own row with its own
-- quantity, so selling out at Ho has no bearing on the main branch. That is
-- the whole of "separate inventory" and it costs one column.

ALTER TABLE products ADD COLUMN IF NOT EXISTS branch_id TEXT;

-- The main branch owns everything that already exists.
UPDATE products
   SET branch_id = (SELECT id FROM branches WHERE is_default ORDER BY sort_order LIMIT 1)
 WHERE branch_id IS NULL;

DO $$
DECLARE missing INT;
BEGIN
  SELECT count(*) INTO missing FROM products WHERE branch_id IS NULL;
  IF missing > 0 THEN
    RAISE EXCEPTION 'CANNOT CONTINUE: % products have no branch', missing;
  END IF;
END $$;

ALTER TABLE products ALTER COLUMN branch_id SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'products_branch_fk') THEN
    ALTER TABLE products
      ADD CONSTRAINT products_branch_fk FOREIGN KEY (branch_id) REFERENCES branches(id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS products_branch_idx ON products (branch_id);

-- ---- the shop front must not be talked past ------------------------------
-- Never trust a branch or a product id coming from the browser: a Ho cart
-- carrying a main-branch product id has to be refused by the server, not just
-- hidden by the page. This is the same complaint list that already catches a
-- withdrawn product, an unpriced one and one short of stock.
DO $patch$
DECLARE
  src     TEXT;
  patched TEXT;
  needle  TEXT;
BEGIN
  SELECT pg_get_functiondef(oid) INTO src
    FROM pg_proc WHERE proname = 'public_order_create'
    ORDER BY oid DESC LIMIT 1;
  IF src IS NULL THEN
    RAISE EXCEPTION 'public_order_create not found';
  END IF;
  IF position('is not sold at' IN src) > 0 THEN
    RAISE NOTICE 'public_order_create already checks the branch owns the product';
    RETURN;
  END IF;

  -- Carry the owning branch through the join.
  needle := 'pr.price AS retail, pr.wholesale_price AS wp,';
  IF position(needle IN src) = 0 THEN
    RAISE EXCEPTION 'public_order_create does not look the way this patch expects';
  END IF;
  patched := replace(src, needle, 'pr.branch_id AS owner, ' || needle);

  needle := 'WHEN unit IS NULL OR unit <= 0 THEN name || '' is not priced yet and cannot be ordered''';
  IF position(needle IN patched) = 0 THEN
    RAISE EXCEPTION 'the unpriced check is missing; apply 066 first';
  END IF;
  patched := replace(patched, needle,
    needle || '
                 WHEN owner IS DISTINCT FROM v_branch THEN name || '' is not sold at this branch''');

  patched := replace(patched,
    'WHERE name IS NULL OR qty > COALESCE(stock, 0) OR unit IS NULL OR unit <= 0',
    'WHERE name IS NULL OR qty > COALESCE(stock, 0) OR unit IS NULL OR unit <= 0'
      || ' OR owner IS DISTINCT FROM v_branch');

  EXECUTE patched || ';';
  RAISE NOTICE 'public_order_create now refuses a product the branch does not sell';
END
$patch$;

-- ---- the shop has to be able to READ the column it filters on ------------
-- anon holds COLUMN-level SELECT on products, not table-level: ten columns,
-- deliberately excluding cost_price and group_tag so the public shop cannot
-- read what the business pays for things. A new column is not covered by
-- that grant, so the moment the storefront asked for branch_id every product
-- query failed outright with "permission denied for table products" -- not an
-- empty catalogue, no catalogue, for every branch including the main one.
-- Granting the single column keeps the cost price exactly as private as it was.
GRANT SELECT (branch_id) ON products TO anon;
