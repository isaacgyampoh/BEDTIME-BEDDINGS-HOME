-- ===========================================================================
-- 062 — resolve_branch must accept a branch it has already resolved
--
-- THE BUG, caught by the Ho promotion test
--
-- record_sale resolves the branch once and then passes that id down to
-- product_effective_price, which resolves it again. resolve_branch matched
-- only `code` and `slug` -- not `id` -- so the second call found nothing,
-- fell back to the default branch, and priced a Ho sale at the Accra price.
--
-- The symptom was not a wrong price on the receipt. It was a REFUSED SALE:
--
--   product_effective_price(..., 'ho')  ->  70     (asked directly)
--   inside record_sale                  ->  100    (asked with the id)
--   result: "Prices changed since these items were added", expected 100,
--           submitted 70
--
-- A Ho customer at a promoted price could not check out at all. The
-- protection that refuses a cart whose total disagrees with the server --
-- which is exactly what should happen when a browser lies -- fired against
-- an honest cart, because the two halves of the server disagreed with each
-- other.
--
-- THE FIX, AND WHY THIS SHAPE
--
-- Resolution becomes idempotent: resolve_branch(resolve_branch(x)) =
-- resolve_branch(x). An id, a code and a slug all name the same branch and
-- all resolve to its id. That is the property that makes it safe to pass a
-- branch through any number of layers without each one having to know
-- whether it holds a raw request or an already-checked value -- which is
-- precisely the assumption that broke here.
--
-- The security behaviour is unchanged: the branch must still EXIST and be
-- ACTIVE, and anything else still falls back to the default. Accepting an id
-- grants nothing extra -- ids are already returned to the browser on every
-- order -- because what is accepted is still only a branch that is real and
-- active.
--
-- REVERSIBLE: re-create the 060 version, which omits the id match.
-- ===========================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.resolve_branch(p_branch text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT b.id FROM public.branches b
      WHERE b.active
        AND (b.id = btrim(coalesce(p_branch,''))
          OR lower(b.code) = lower(btrim(coalesce(p_branch,'')))
          OR lower(b.slug) = lower(btrim(coalesce(p_branch,''))))
      LIMIT 1),
    (SELECT b.id FROM public.branches b WHERE b.is_default LIMIT 1)
  );
$$;

COMMENT ON FUNCTION public.resolve_branch(text) IS
  'Turn an id, code or slug from an untrusted caller into a real, active branch id. Idempotent. Unknown or inactive falls back to the default.';

COMMIT;

-- Verify:
--   SELECT resolve_branch('ho') = resolve_branch(resolve_branch('ho'));  -- t
--   SELECT product_effective_price(<product>, 'Retail', resolve_branch('ho'));
--     -- must equal the price asked for with the slug
