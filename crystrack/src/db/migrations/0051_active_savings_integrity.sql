BEGIN;
-- Requires the Wealth soft-delete column and 0050. Keep historical rows
-- available to History/export, but out of current balances and budgets.
CREATE VIEW crystrack_overview.active_entries WITH (security_invoker=true) AS
  SELECT * FROM public.money_entries WHERE deleted_at IS NULL;
REVOKE ALL ON crystrack_overview.active_entries FROM PUBLIC,anon,authenticated,service_role;

-- Only rewrite the reviewed PL/pgSQL bodies from 0021, optional 0032,
-- 0018 and 0050. Pin pg_proc.prosrc (UTF-8, LF) rather than the server's
-- rendering of the CREATE statement. Even a new owner filter needs review.
DO $$
DECLARE
  expected record;
  fn pg_catalog.pg_proc;
  definition text;
BEGIN
  FOR expected IN SELECT * FROM (VALUES
    ('public.wealth_overview_read()', false, 's', NULL::text[],
     '83d3b1150fe6504911753d5a66a93d2129c4b81cf5095d7594799433fa777250'),
    ('public.wealth_overview_week_read()', true, 's', NULL::text[],
     '0b2635e0a549834cb80893a736aaf5ea6d34f05b31fcffbc321c6b6999ab91b6'),
    ('public.wealth_budget_month(date)', false, 'v', ARRAY['p_month'],
     '9b21b29e80863b755991dbf8c01e26256dfd244f3ed7fb27f41bb2fe10b090c2'),
    ('public.allocate_general_savings(uuid,numeric,uuid)', false, 'v',
     ARRAY['p_target_id','p_amount','p_request_id'],
     'd7c6d45a68025a902cc79d416061c9f80848899abfbfb2521dd9dd7099d63475')
  ) AS readers(signature,optional,volatility,arguments,source_hash) LOOP
    SELECT * INTO fn FROM pg_catalog.pg_proc
      WHERE oid=to_regprocedure(expected.signature);
    IF NOT FOUND THEN
      IF expected.optional AND NOT EXISTS (
        SELECT FROM pg_catalog.pg_proc WHERE pronamespace='public'::regnamespace
          AND proname='wealth_overview_week_read'
      ) THEN CONTINUE; END IF;
      RAISE EXCEPTION 'Missing or incompatible ledger reader %',expected.signature;
    END IF;

    IF fn.prokind<>'f' OR fn.prolang<>(SELECT oid FROM pg_catalog.pg_language WHERE lanname='plpgsql')
       OR fn.prorettype<>'jsonb'::regtype OR fn.proretset OR fn.proisstrict
       OR fn.proleakproof OR fn.proparallel<>'u' OR fn.prosupport<>0
       OR fn.provolatile::text<>expected.volatility OR NOT fn.prosecdef
       OR fn.proconfig IS DISTINCT FROM ARRAY['search_path=""']
       OR fn.proargnames IS DISTINCT FROM expected.arguments
       OR pg_get_expr(fn.proargdefaults,0) IS DISTINCT FROM
          (CASE WHEN fn.proname='wealth_budget_month' THEN 'NULL::date' END)
       OR encode(sha256(convert_to(replace(fn.prosrc,E'\r\n',E'\n'),'UTF8')),'hex')<>expected.source_hash
    THEN RAISE EXCEPTION 'Review installed ledger reader %',expected.signature; END IF;

    -- CREATE OR REPLACE keeps the original owner, grants, OID and attributes.
    definition:=pg_get_functiondef(fn.oid);
    EXECUTE replace(definition,'FROM public.money_entries','FROM crystrack_overview.active_entries');
  END LOOP;
END $$;

-- Allocation keeps source rows unlinked. The legacy guard counts them
-- as General even after a goal has claimed some or all of their value.
-- Check the final ledger and trigger-maintained balances in the same
-- transaction, including changes to unrelated, unallocated contributions.
CREATE FUNCTION crystrack_overview.check_allocated_balance() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  owner_id uuid:=coalesce(NEW.user_id,OLD.user_id);
  saved numeric;
  assigned numeric;
BEGIN
  IF NOT EXISTS (SELECT FROM public.savings_goal_allocation_requests WHERE user_id=owner_id) THEN
    RETURN NULL;
  END IF;
  SELECT coalesce(sum(CASE WHEN coalesce(flow_kind,type::text)='saving' THEN amount ELSE -amount END),0)
    INTO saved FROM public.money_entries WHERE user_id=owner_id AND deleted_at IS NULL
    AND coalesce(flow_kind,type::text) IN ('saving','savings_release');
  SELECT coalesce(sum(current_amount),0) INTO assigned FROM public.finance_targets
    WHERE user_id=owner_id AND status='active';
  IF saved < assigned THEN
    RAISE EXCEPTION 'Amount exceeds unallocated General savings. Check the selected goal.'
      USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION crystrack_overview.check_allocated_balance() FROM PUBLIC,anon,authenticated,service_role;
-- The existing BEFORE guards take owner lock 7 before ledger mutations.
CREATE TRIGGER savings_after_release AFTER INSERT ON public.money_entries
  FOR EACH ROW WHEN (NEW.flow_kind='savings_release')
  EXECUTE FUNCTION crystrack_overview.check_allocated_balance();
CREATE TRIGGER savings_after_change AFTER UPDATE ON public.money_entries
  FOR EACH ROW WHEN (coalesce(OLD.flow_kind,OLD.type::text)='saving' OR NEW.flow_kind='savings_release')
  EXECUTE FUNCTION crystrack_overview.check_allocated_balance();
CREATE TRIGGER savings_after_delete AFTER DELETE ON public.money_entries
  FOR EACH ROW WHEN (coalesce(OLD.flow_kind,OLD.type::text)='saving')
  EXECUTE FUNCTION crystrack_overview.check_allocated_balance();
COMMIT;
