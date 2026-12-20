-- A till sells only its own branch's products.
--
-- 067 gave products an owner and stopped the SHOP front offering one branch's
-- catalogue to another. The till was deliberately left alone that night: Ho's
-- counter was mid-campaign and taking real money, and emptying its product
-- grid would have stopped it selling outright. That was a timing decision, not
-- a design one, and this closes it.
--
-- The screen filters already. This is the half that matters, because a branch
-- id and a product id arriving from a browser are never to be trusted: a till
-- pointed at Ho cannot ring up a main-branch product even if something hands
-- it one, and the stock it moves is therefore always its own branch's stock.
--
-- Bundles are left alone on purpose. A bundle carries its own price and its
-- components are checked for stock as they always were; the screen already
-- declines to offer a bundle whose products this branch does not stock.
--
-- Idempotent: it checks for itself before applying.

DO $patch$
DECLARE
  src     TEXT;
  patched TEXT;
  needle  TEXT;
BEGIN
  SELECT pg_get_functiondef(oid) INTO src
    FROM pg_proc WHERE proname = 'record_sale'
    ORDER BY oid DESC LIMIT 1;
  IF src IS NULL THEN
    RAISE EXCEPTION 'record_sale not found';
  END IF;
  IF position('is not sold at' IN src) > 0 THEN
    RAISE NOTICE 'record_sale already refuses another branch''s product';
    RETURN;
  END IF;

  -- The unpriced guard from 066 sits right after the product is looked up,
  -- which is exactly where the branch has to be checked too.
  needle := 'v_unit := product_effective_price(v_pid, p_type, v_branch);';
  IF position(needle IN src) = 0 THEN
    RAISE EXCEPTION 'record_sale does not look the way this patch expects';
  END IF;

  patched := replace(src, needle,
    '-- This till''s branch has to own the product. Selling another branch''s
      -- stock would move a quantity that is not this counter''s to move.
      IF NOT EXISTS (
        SELECT 1 FROM products WHERE id = v_pid AND branch_id = v_branch
      ) THEN
        RETURN json_build_object(''success'', false, ''error'',
          ''"'' || v_name || ''" is not sold at this branch. Add it under Products first.'');
      END IF;
      ' || needle);

  EXECUTE patched || ';';
  RAISE NOTICE 'record_sale now refuses another branch''s product';
END
$patch$;
