-- Nothing sells for nothing.
--
-- "4m Single Curtains Rod (black)" sat on the shop front with a price of
-- GHS 0.00 and twelve in stock. Every guard in the sell path held: the browser
-- was not trusted, the database priced the line itself, the claimed total
-- matched the computed one -- and the computed one was zero, so the order
-- would have been accepted and the rod given away. Correct arithmetic over a
-- price nobody had set yet.
--
-- A missing price is not a price of zero. Until an owner sets one the product
-- is not for sale, and that has to be decided HERE, because the data can go
-- bad again long after any screen has been fixed.
--
-- Free lines that are genuinely intended stay possible: a discount still
-- reduces a sale's total, and a bundle still carries its own price. This is
-- only about a product whose own price has never been set.
--
-- Idempotent: both patches check for themselves before applying.

-- ---- the till ------------------------------------------------------------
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
  IF position('has no price yet' IN src) > 0 THEN
    RAISE NOTICE 'record_sale already refuses an unpriced product';
    RETURN;
  END IF;

  needle := 'v_unit := product_effective_price(v_pid, p_type, v_branch);';
  IF position(needle IN src) = 0 THEN
    RAISE EXCEPTION 'record_sale does not look the way this patch expects';
  END IF;

  patched := replace(src, needle,
    needle || '
      -- A product with no price set is not for sale at any till. Selling it
      -- for nothing is not a discount, it is a giveaway nobody authorised.
      IF v_unit IS NULL OR v_unit <= 0 THEN
        RETURN json_build_object(''success'', false, ''error'',
          ''"'' || v_name || ''" has no price yet. Set its price in Products before selling it.'');
      END IF;');

  EXECUTE patched || ';';
  RAISE NOTICE 'record_sale now refuses an unpriced product';
END
$patch$;

-- ---- the shop front ------------------------------------------------------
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
  IF position('is not priced yet' IN src) > 0 THEN
    RAISE NOTICE 'public_order_create already refuses an unpriced product';
    RETURN;
  END IF;

  -- The existing complaint list: an item that vanished, or one short of stock.
  needle := 'WHEN qty > COALESCE(stock, 0) THEN name || '' has only '' || COALESCE(stock, 0) || '' left''';
  IF position(needle IN src) = 0 THEN
    RAISE EXCEPTION 'public_order_create does not look the way this patch expects';
  END IF;

  patched := replace(src, needle,
    needle || '
                 WHEN unit IS NULL OR unit <= 0 THEN name || '' is not priced yet and cannot be ordered''');

  -- ...and the rows it is drawn from have to be selected too.
  patched := replace(patched,
    'WHERE name IS NULL OR qty > COALESCE(stock, 0)',
    'WHERE name IS NULL OR qty > COALESCE(stock, 0) OR unit IS NULL OR unit <= 0');

  EXECUTE patched || ';';
  RAISE NOTICE 'public_order_create now refuses an unpriced product';
END
$patch$;
