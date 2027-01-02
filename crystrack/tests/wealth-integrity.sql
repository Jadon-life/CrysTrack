-- Synthetic authenticated PostgreSQL exercise, always rolled back.
BEGIN;
INSERT INTO auth.users(id,email) VALUES
 ('fe110000-0000-4000-8000-000000000001','qa-one@example.invalid'),
 ('fe110000-0000-4000-8000-000000000002','qa-two@example.invalid');
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"fe110000-0000-4000-8000-000000000001","role":"authenticated"}';
DO $$
DECLARE
  owner_claims text:=current_setting('request.jwt.claims');
  t uuid; src uuid; removed uuid; loan uuid; plan uuid;
  account_a uuid; account_b uuid; expense uuid;
  key uuid:=gen_random_uuid();
  payload jsonb; report jsonb;
BEGIN
  INSERT INTO finance_targets(user_id,title,target_amount,current_amount)
    VALUES(auth.uid(),'QA goal',10000,0) RETURNING id INTO t;
  SELECT (wealth_write_entry(NULL,'{"flowKind":"saving","amount":1000}')).id INTO src;
  SELECT (wealth_write_entry(NULL,'{"flowKind":"saving","amount":1500}')).id INTO removed;
  UPDATE money_entries SET deleted_at=now() WHERE id=removed;
  report:=public.wealth_overview_read();
  IF (report->>'count')::int IS DISTINCT FROM 1
    OR (report#>>'{buckets,0,amount}')::numeric IS DISTINCT FROM 1000
    THEN RAISE EXCEPTION 'Removed money in overview'; END IF;
  IF to_regprocedure('public.wealth_overview_week_read()') IS NOT NULL THEN
    report:=public.wealth_overview_week_read();
    IF (report->>'count')::int IS DISTINCT FROM 1 OR jsonb_array_length(report#>'{week,entries}') IS DISTINCT FROM 1
      OR (report#>>'{buckets,0,amount}')::numeric IS DISTINCT FROM 1000
      THEN RAISE EXCEPTION 'Removed money in weekly overview'; END IF;
  END IF;
  PERFORM allocate_general_savings(t,800,key);
  PERFORM allocate_general_savings(t,800,key);
  BEGIN
    PERFORM wealth_write_entry(NULL,'{"flowKind":"savings_release","amount":300}');
    RAISE EXCEPTION 'Allocated funds released twice';
  EXCEPTION WHEN check_violation THEN
    IF sqlerrm NOT LIKE 'Amount exceeds unallocated%' THEN RAISE; END IF;
  END;
  PERFORM wealth_write_entry(NULL,'{"flowKind":"savings_release","amount":200}');
  BEGIN
    PERFORM allocate_general_savings(t,1,gen_random_uuid());
    RAISE EXCEPTION 'Allocated deleted funds';
  EXCEPTION WHEN SQLSTATE 'PT400' THEN NULL; END;
  IF NOT EXISTS(SELECT FROM finance_targets WHERE id=t AND current_amount=800 AND target_amount=10000)
    OR (SELECT count(*) FROM money_entries)<>3 THEN RAISE EXCEPTION 'Reconciliation failed'; END IF;
  DELETE FROM savings_goal_removals WHERE id=t;
  IF NOT EXISTS(SELECT FROM money_entries WHERE id=src AND amount=1000)
    THEN RAISE EXCEPTION 'Deleted original entry'; END IF;
  key:=gen_random_uuid();
  payload:='{"kind":"liability","counterparty":"Synthetic","amount":130.01}';
  loan:=(submit_wealth_commitment(key,'declare',payload)->>'id')::uuid;
  IF (submit_wealth_commitment(key,'declare',payload)->>'id')::uuid<>loan
    OR EXISTS(SELECT FROM money_entries WHERE debt_id=loan) THEN RAISE EXCEPTION 'Invented borrowing'; END IF;
  BEGIN
    PERFORM submit_wealth_commitment(key,'borrow_lend',payload);
    RAISE EXCEPTION 'Reused key';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
  PERFORM set_config('request.jwt.claims','{"sub":"fe110000-0000-4000-8000-000000000002","role":"authenticated"}',true);
  IF EXISTS(SELECT FROM money_entries WHERE id=src) OR EXISTS(SELECT FROM wealth_debts WHERE id=loan)
    OR EXISTS(SELECT FROM wealth_commitment_receipts WHERE request_id=key) THEN RAISE EXCEPTION 'Cross-account read'; END IF;
  BEGIN
    PERFORM submit_wealth_commitment(key,'repay',jsonb_build_object('id',loan,'amount',30));
    RAISE EXCEPTION 'Cross-account payment' USING ERRCODE='ZX001';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Open debt not found' THEN RAISE; END IF; END;
  PERFORM set_config('request.jwt.claims',owner_claims,true);
  key:=gen_random_uuid();
  payload:=jsonb_build_object('id',loan,'amount',30.01);
  PERFORM submit_wealth_commitment(key,'repay',payload);
  PERFORM submit_wealth_commitment(key,'repay',payload);
  IF NOT EXISTS(SELECT FROM wealth_debts WHERE id=loan AND outstanding_amount=100)
    OR (SELECT count(*) FROM money_entries WHERE debt_id=loan AND flow_kind='liability_repayment')<>1 THEN RAISE EXCEPTION 'Wrong repayment'; END IF;
  payload:='{"kind":"receivable","amount":50,"counterparty":"QA"}';
  loan:=(submit_wealth_commitment(gen_random_uuid(),'borrow_lend',payload)->>'id')::uuid;
  PERFORM submit_wealth_commitment(gen_random_uuid(),'repay',jsonb_build_object('id',loan,'amount',50));
  IF NOT EXISTS(SELECT FROM money_entries WHERE debt_id=loan AND flow_kind='lend') OR
    NOT EXISTS(SELECT FROM money_entries WHERE debt_id=loan AND flow_kind='receivable_repayment') THEN RAISE EXCEPTION 'Wrong debt direction'; END IF;
  payload:='{"title":"QA forecast","direction":"income","amount":20,"frequency":"monthly"}';
  plan:=(submit_wealth_commitment(gen_random_uuid(),'plan',payload)->>'id')::uuid;
  key:=gen_random_uuid();
  payload:=jsonb_build_object('id',plan,'amount',25);
  PERFORM submit_wealth_commitment(key,'confirm',payload);
  PERFORM submit_wealth_commitment(key,'confirm',payload);
  IF (SELECT count(*) FROM money_entries WHERE expected_flow_id=plan AND amount=25)<>1
    OR EXISTS(SELECT FROM money_entries m WHERE (SELECT count(*) FROM activity_events a
      WHERE a.entity_id=m.id AND a.type='finance_entry')<>1) THEN RAISE EXCEPTION 'Duplicate or missing history'; END IF;
  SELECT id INTO STRICT account_a FROM wealth_accounts WHERE user_id=auth.uid();
  INSERT INTO wealth_accounts(user_id,name,kind) VALUES(auth.uid(),'Second','bank') RETURNING id INTO account_b;
  PERFORM wealth_write_entry(NULL,jsonb_build_object('flowKind','transfer','amount',25,
    'accountId',account_a,'destinationAccountId',account_b));
  IF NOT EXISTS(SELECT FROM money_entries WHERE account_id=account_a AND destination_account_id=account_b
      AND flow_kind='transfer' AND amount=25) THEN RAISE EXCEPTION 'Transfer mismatch'; END IF;
  INSERT INTO wealth_settings(user_id,spend_save_bps) VALUES(auth.uid(),1000);
  SELECT (wealth_write_entry(NULL,'{"flowKind":"expense","amount":10.05}')).id INTO expense;
  IF (SELECT count(*) FROM money_entries WHERE parent_entry_id=expense AND flow_kind='saving' AND amount=1.01)<>1
    THEN RAISE EXCEPTION 'Wrong automatic saving'; END IF;
  PERFORM wealth_write_entry(expense,'{}',1,'delete');
  IF EXISTS(SELECT FROM money_entries WHERE parent_entry_id=expense AND deleted_at IS NULL)
    THEN RAISE EXCEPTION 'Stale automatic saving'; END IF;
END $$;
ROLLBACK;
