-- Isolated PG17 only, synthetic Phase 5 accounts, migrations 0047 and 0048 installed.
-- Run with psql -X -v ON_ERROR_STOP=1 -f tests/funded-savings-pg17.sql
BEGIN;
\ir wealth-guards-pg17.sql
ALTER TABLE wealth_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY settings_owner ON wealth_settings FOR ALL TO authenticated
  USING(user_id=auth.uid()) WITH CHECK(user_id=auth.uid());
GRANT INSERT,UPDATE ON wealth_settings TO authenticated;
CREATE TRIGGER wealth_settings_guard BEFORE INSERT OR UPDATE ON wealth_settings
  FOR EACH ROW EXECUTE FUNCTION wealth_guard();

CREATE FUNCTION pg_temp.assert_reversed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.current_amount IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'Wrong residual balance %',OLD.current_amount; END IF;
  IF current_setting('test.interrupt',true)='yes' THEN RAISE EXCEPTION 'Interrupted' USING ERRCODE='ZX001'; END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER zz_check_balance BEFORE DELETE ON finance_targets FOR EACH ROW EXECUTE FUNCTION pg_temp.assert_reversed();
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"f5a50000-0000-4000-8000-000000000001","role":"authenticated"}';
DO $$
DECLARE
  owner_claims text:=current_setting('request.jwt.claims');
  t uuid; removed uuid; history jsonb; snapshot_after jsonb;
BEGIN
  INSERT INTO finance_targets(user_id,title,target_amount,current_amount)
    VALUES(auth.uid(),'Empty',10000,0) RETURNING id INTO t;
  DELETE FROM savings_goal_removals WHERE id=t RETURNING id INTO removed;
  IF removed IS DISTINCT FROM t THEN RAISE EXCEPTION 'Empty deletion'; END IF;

  INSERT INTO finance_targets(user_id,title,target_amount,current_amount,locked_until)
    VALUES(auth.uid(),'Protected',10000,0,current_date+2) RETURNING id INTO t;
  PERFORM wealth_write_entry(NULL,jsonb_build_object('flowKind','saving','amount',5000,'targetId',t));
  BEGIN
    DELETE FROM finance_targets WHERE id=t;
    RAISE EXCEPTION 'Missing database guard';
  EXCEPTION WHEN check_violation THEN IF SQLERRM<>'Protected savings target' THEN RAISE; END IF; END;
  BEGIN
    DELETE FROM savings_goal_removals WHERE id=t;
    RAISE EXCEPTION 'Lock ignored';
  EXCEPTION WHEN check_violation THEN IF SQLERRM<>'Protected savings target' THEN RAISE; END IF; END;
  IF NOT EXISTS(SELECT FROM finance_targets WHERE id=t AND current_amount=5000) THEN RAISE EXCEPTION 'Lock damaged'; END IF;
  RAISE NOTICE 'PASS empty deletion, direct and scoped locked rejection 23514';

  INSERT INTO finance_targets(user_id,title,target_amount,current_amount)
    VALUES(auth.uid(),'Funded',10000,0) RETURNING id INTO t;
  PERFORM wealth_write_entry(NULL,jsonb_build_object('flowKind','saving','amount',5000,'targetId',t));
  INSERT INTO wealth_settings(user_id,target_id,spend_save_bps) VALUES(auth.uid(),t,1000);
  PERFORM wealth_write_entry(NULL,'{"flowKind":"expense","amount":1000}');
  PERFORM wealth_write_entry(NULL,jsonb_build_object('flowKind','savings_release','amount',200,'targetId',t));
  IF NOT EXISTS(SELECT FROM money_entries WHERE target_id=t AND parent_entry_id IS NOT NULL AND amount=100)
    THEN RAISE EXCEPTION 'Missing child'; END IF;
  BEGIN
    DELETE FROM savings_goal_removals WHERE id=t;
    RAISE EXCEPTION 'Configuration ignored';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
  UPDATE wealth_settings SET target_id=NULL WHERE user_id=auth.uid();
  PERFORM set_config('request.jwt.claims','{"sub":"f5a50000-0000-4000-8000-000000000002","role":"authenticated"}',true);
  DELETE FROM savings_goal_removals WHERE id=t;
  IF FOUND THEN RAISE EXCEPTION 'Foreign deletion'; END IF;
  PERFORM set_config('request.jwt.claims',owner_claims,true);
  PERFORM set_config('test.interrupt','yes',true);
  BEGIN
    DELETE FROM savings_goal_removals WHERE id=t;
    RAISE EXCEPTION 'Missing interruption';
  EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
  IF NOT EXISTS(SELECT FROM finance_targets WHERE id=t AND current_amount=4900)
    OR (SELECT count(*) FROM money_entries WHERE target_id=t)<>3 THEN RAISE EXCEPTION 'Rollback failed'; END IF;
  RAISE NOTICE 'PASS configured conflict, foreign denied, forced rollback retained 4900 and three links';
  PERFORM set_config('test.interrupt','no',true);
  SELECT jsonb_agg(to_jsonb(m)-'revision'-'target_id' ORDER BY id) INTO history FROM money_entries m;
  DELETE FROM savings_goal_removals WHERE id=t RETURNING id INTO removed;
  IF removed IS DISTINCT FROM t OR EXISTS(SELECT FROM finance_targets WHERE id=t)
    OR EXISTS(SELECT FROM money_entries WHERE target_id=t) THEN RAISE EXCEPTION 'Deletion failed'; END IF;
  SELECT jsonb_agg(to_jsonb(m)-'revision'-'target_id' ORDER BY id) INTO snapshot_after FROM money_entries m;
  IF history IS DISTINCT FROM snapshot_after THEN RAISE EXCEPTION 'History changed'; END IF;
  DELETE FROM savings_goal_removals WHERE id=t;
  IF FOUND THEN RAISE EXCEPTION 'Repeated deletion'; END IF;
  RAISE NOTICE 'PASS 5000 + derived 100 - release 200 reversed to zero, ledger retained, repeat missing';
END $$;
ROLLBACK;
