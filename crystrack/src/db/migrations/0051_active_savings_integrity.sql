BEGIN;
-- Requires the Wealth soft-delete column and 0050. Keep historical rows
-- available to History/export, but out of current balances and budgets.
CREATE VIEW crystrack_overview.active_entries WITH (security_invoker=true) AS
  SELECT * FROM public.money_entries WHERE deleted_at IS NULL;
REVOKE ALL ON crystrack_overview.active_entries FROM PUBLIC,anon,authenticated,service_role;

-- Keep the installed owner filters, coverage checks, grants and snapshot
-- boundaries. Abort the transaction on unexpected dependencies.
DO $$
DECLARE
  signature regprocedure;
  body text;
BEGIN
  FOREACH signature IN ARRAY ARRAY[
    'public.wealth_overview_read()'::regprocedure,
    'public.wealth_overview_week_read()'::regprocedure,
    'public.wealth_budget_month(date)'::regprocedure,
    'public.allocate_general_savings(uuid,numeric,uuid)'::regprocedure
  ] LOOP
    body := pg_get_functiondef(signature);
    IF position('FROM public.money_entries ' in body)=0
       OR NOT (SELECT prosecdef FROM pg_proc WHERE oid=signature) THEN
      RAISE EXCEPTION 'Review installed ledger reader %',signature;
    END IF;
    EXECUTE replace(replace(body, 'FROM public.money_entries ', 'FROM crystrack_overview.active_entries '),
      E'FROM public.money_entries\n', E'FROM crystrack_overview.active_entries\n');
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
