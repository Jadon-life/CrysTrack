-- Post-upgrade checks against the committed 0050 rows. The checks below
-- run in a separate transaction, without changing any guard or grant.
BEGIN;
DO $$
DECLARE
  item record;
  fn pg_proc;
  relation regclass;
BEGIN
  IF (SELECT atttypid FROM pg_attribute WHERE attrelid='public.finance_targets'::regclass
        AND attname='locked_until') IS DISTINCT FROM 'date'::regtype
     OR NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.money_entries'::regclass
        AND confrelid='public.wealth_bills'::regclass)
     OR EXISTS (SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='finance_entry_submit')
  THEN RAISE EXCEPTION 'Wrong legacy Wealth baseline'; END IF;

  FOR item IN SELECT * FROM (VALUES
    ('money_entries','wealth_ledger_guard','public.wealth_guard()'),
    ('finance_targets','wealth_target_guard','public.wealth_guard()'),
    ('finance_targets','wealth_target_delete_guard','public.wealth_protect_target_delete()'),
    ('money_entries','wealth_spend_save_trigger','public.wealth_spend_save()'),
    ('money_entries','savings_after_release','crystrack_overview.check_allocated_balance()'),
    ('money_entries','savings_after_change','crystrack_overview.check_allocated_balance()'),
    ('money_entries','savings_after_delete','crystrack_overview.check_allocated_balance()'),
    ('savings_goal_allocation_requests','remember_allocation','crystrack_overview.remember_allocation()')
  ) AS triggers(tbl,name,handler) LOOP
    IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid=to_regclass('public.'||item.tbl)
      AND tgname=item.name AND tgfoid=to_regprocedure(item.handler) AND tgenabled='O')
    THEN RAISE EXCEPTION 'Missing or disabled trigger %',item.name; END IF;
  END LOOP;

  FOR item IN SELECT * FROM (VALUES
    ('public.submit_wealth_commitment(uuid,text,jsonb)',false,true),
    ('public.owner_capture_key()',true,true),
    ('public.submit_savings_allocation(uuid,numeric,uuid,jsonb)',true,true),
    ('public.reopen_assignment(uuid,integer)',true,true),
    ('public.edit_task_details(uuid,integer,text,date,text)',false,true),
    ('public.set_goal_details(uuid,integer,text,boolean)',false,true),
    ('public.wealth_budget_submit(text,date,text,text,integer,uuid,text,jsonb)',true,true),
    ('public.wealth_bill_submit(text,uuid,integer,uuid,text,jsonb,jsonb)',true,true),
    ('crystrack_overview.check_source_quote(jsonb,text)',false,false),
    ('crystrack_overview.check_allocated_balance()',true,false),
    ('crystrack_overview.remember_allocation()',true,false)
  ) AS routines(signature,definer,exposed) LOOP
    SELECT * INTO STRICT fn FROM pg_proc WHERE oid=to_regprocedure(item.signature);
    IF fn.prosecdef<>item.definer OR fn.proconfig IS DISTINCT FROM ARRAY['search_path=""']
       OR has_function_privilege('anon',fn.oid,'EXECUTE')
       OR has_function_privilege('authenticated',fn.oid,'EXECUTE')<>item.exposed
    THEN RAISE EXCEPTION 'Unexpected function privileges %',item.signature; END IF;
  END LOOP;
  FOREACH relation IN ARRAY ARRAY['crystrack_overview.capture_keys'::regclass,
      'crystrack_overview.allocation_receipts'::regclass,'crystrack_bills.requests'::regclass,
      'crystrack_budgets.requests'::regclass,'public.savings_goal_allocations'::regclass,
      'public.savings_goal_allocation_requests'::regclass] LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=relation)
       OR has_table_privilege('authenticated',relation,'SELECT,INSERT,UPDATE,DELETE')
       OR has_table_privilege('anon',relation,'SELECT,INSERT,UPDATE,DELETE')
    THEN RAISE EXCEPTION 'Private table exposed %',relation; END IF;
  END LOOP;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.wealth_commitment_receipts'::regclass)
     OR has_table_privilege('anon','public.wealth_commitment_receipts','SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('authenticated','public.wealth_commitment_receipts','UPDATE,DELETE')
     OR NOT EXISTS (SELECT FROM pg_class WHERE oid='crystrack_overview.active_entries'::regclass
       AND 'security_invoker=true'=ANY(reloptions))
     OR has_table_privilege('authenticated','crystrack_overview.active_entries','SELECT')
  THEN RAISE EXCEPTION 'Unexpected receipt or ledger permissions'; END IF;
  PERFORM entry_origin FROM public.money_entries LIMIT 0;
  PERFORM lifecycle_revision FROM public.goals LIMIT 0;
  PERFORM source_quote FROM crystrack_bills.requests LIMIT 0;
  PERFORM source_quote FROM crystrack_budgets.requests LIMIT 0;
END $$;

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"fa000000-0000-4000-8000-000000000001","role":"authenticated"}';
DO $$
DECLARE
  goal uuid:='fa000000-0000-4000-8000-000000000003';
  receipt uuid:='fa000000-0000-4000-8000-000000000004';
  grant_a jsonb:=public.owner_capture_key();
  grant_b jsonb;
  spent numeric;
  expense uuid;
BEGIN
  IF grant_a->>'owner' IS DISTINCT FROM auth.uid()::text OR grant_a IS DISTINCT FROM public.owner_capture_key()
    OR octet_length(decode(grant_a->>'material','base64')) IS DISTINCT FROM 32
  THEN RAISE EXCEPTION 'Unstable owner key'; END IF;
  IF (allocate_general_savings(goal,800.25,receipt)->>'replayed')::boolean IS DISTINCT FROM true
    OR (submit_savings_allocation(goal,800.25,receipt,NULL)->>'replayed')::boolean IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Pre-upgrade receipt did not replay'; END IF;
  BEGIN
    PERFORM submit_savings_allocation(goal,800.26,receipt,NULL);
    RAISE EXCEPTION 'Changed receipt accepted';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;

  PERFORM wealth_write_entry(NULL,jsonb_build_object('flowKind','saving','amount',500,'targetId',goal));
  IF NOT EXISTS(SELECT FROM finance_targets WHERE id=goal AND current_amount=1300.25 AND target_amount=5000)
     OR (SELECT sum(amount) FROM money_entries WHERE user_id=auth.uid())<>1500.25
  THEN RAISE EXCEPTION 'Wrong balance or duplicate contribution'; END IF;
  SELECT (wealth_write_entry(NULL,'{"flowKind":"expense","amount":45.25,"category":"Food"}')).id INTO expense;
  UPDATE money_entries SET deleted_at=now() WHERE id=expense;
  SELECT (x->>'spent')::numeric INTO STRICT spent
    FROM jsonb_array_elements(wealth_budget_month(NULL)->'items') x WHERE x->>'category'='Food';
  IF spent IS DISTINCT FROM 0 OR (wealth_overview_read()->>'count')::int IS DISTINCT FROM 2
    THEN RAISE EXCEPTION 'Deleted expense affected live balances'; END IF;

  PERFORM set_config('request.jwt.claims','{"sub":"fa000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
  grant_b:=public.owner_capture_key();
  IF grant_b->>'owner' IS DISTINCT FROM auth.uid()::text OR grant_b->>'material' IS NOT DISTINCT FROM grant_a->>'material'
     OR EXISTS (SELECT FROM finance_targets WHERE id=goal)
     OR EXISTS (SELECT FROM money_entries WHERE user_id<>auth.uid())
     OR (wealth_overview_read()->>'count')::int IS DISTINCT FROM 0
  THEN RAISE EXCEPTION 'Cross-account exposure'; END IF;
  BEGIN
    PERFORM submit_savings_allocation(goal,800.25,receipt,NULL);
    RAISE EXCEPTION 'Other owner used allocation receipt';
  EXCEPTION WHEN SQLSTATE 'PT404' THEN NULL; END;
END $$;
ROLLBACK;
