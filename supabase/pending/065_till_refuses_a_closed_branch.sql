-- A till pointed at a closed branch must STOP, not sell somewhere else.
--
-- resolve_branch falls back to the default, which is right for a customer
-- holding a stale campaign link -- they simply shop the main branch. It is
-- wrong for a cashier: a Ho till that keeps taking money and files it under
-- the main branch corrupts exactly the record the branch exists to keep.
--
-- So record_sale checks first. Only an explicit, recognised, closed branch is
-- refused; passing nothing still means the default branch, as it always has.
--
-- Patched by rewriting the one line, because the rest of record_sale is long,
-- correct and not what is changing here. pg_get_functiondef emits no trailing
-- semicolon, hence the concatenation -- without it the next statement runs
-- into the function body.
DO $$
DECLARE src text; patched text;
BEGIN
  SELECT pg_get_functiondef(
    'public.record_sale(jsonb,text,text,numeric,text,text,numeric,numeric,text)'::regprocedure
  ) INTO src;

  IF position('branch_is_open' IN src) > 0 THEN
    RAISE NOTICE 'record_sale already refuses a closed branch; nothing to do';
    RETURN;
  END IF;

  IF position('v_branch := resolve_branch(p_branch);' IN src) = 0 THEN
    RAISE EXCEPTION 'record_sale does not look as expected; refusing to patch it';
  END IF;

  patched := replace(
    src,
    'v_branch := resolve_branch(p_branch);',
    $patch$
  -- Asked for a branch by name? Then it has to be open. Saying nothing still
  -- means the default branch, exactly as before.
  v_branch := branch_named(p_branch);
  IF v_branch IS NOT NULL AND NOT branch_is_open(v_branch) THEN
    RETURN json_build_object(
      'success', false,
      'error', (SELECT b.name FROM public.branches b WHERE b.id = v_branch)
               || ' is closed. An owner has to reopen it before this till can sell.');
  END IF;
  v_branch := resolve_branch(p_branch);
$patch$
  );

  EXECUTE patched || ';';
  RAISE NOTICE 'record_sale now refuses a closed branch';
END $$;
