-- Isolated synthetic DB with 0045, no finance_entry_submit, and the two
-- Phase 5 owners + Dump below. Run psql -v triggered=0 and again with 1.
-- Reproduce the documented Wealth effects, never replace installed guards.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF to_regprocedure('public.finance_entry_submit(uuid,text,numeric,timestamptz,text,text,text,uuid)') IS NOT NULL
    THEN RAISE EXCEPTION 'Requires fallback schema'; END IF;
END $$;
\if :triggered
-- Historical Wealth fixture from 7bd5fef8c0f93f03b3671506b86027705b26a80b,
-- crystrack/src/db/migrations/0009_wealth_suite.sql. Keep wealth_guard's full
-- body, including the timezone, account, owner and old/new impact branches.
-- Create only, never replace. Delete SQLSTATE adjusted from historical 23514
-- to P0001 per review. Release blocker: compare with deployed function and
-- trigger definitions on a sanitized clone before claiming exact parity.
-- Also verify funded deletion there. Historical wealth_guard rejects the
-- ON DELETE SET NULL update when the old target is already gone (42501).
SET LOCAL search_path=public;
INSERT INTO profiles(user_id,timezone,current_timezone)
  VALUES ('f5a50000-0000-4000-8000-000000000001','UTC','America/Los_Angeles')
  ON CONFLICT (user_id) DO UPDATE SET current_timezone=excluded.current_timezone;
CREATE TABLE IF NOT EXISTS wealth_accounts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 name varchar(100) NOT NULL CHECK(length(btrim(name))>0), kind varchar(20) NOT NULL CHECK(kind IN ('cash','bank','savings','usd_wallet')),
 opening_balance decimal(12,2) NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS wealth_bills (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 title varchar(150) NOT NULL CHECK(length(btrim(title))>0), amount decimal(12,2) NOT NULL CHECK(amount>0), next_due date NOT NULL,
 frequency varchar(20) NOT NULL CHECK(frequency IN ('weekly','monthly','quarterly','yearly')),category varchar(100) NOT NULL DEFAULT 'Bills',
 active boolean NOT NULL DEFAULT true,last_paid_on date,created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE finance_targets ADD COLUMN IF NOT EXISTS locked_until date;
CREATE TABLE IF NOT EXISTS wealth_settings (
 user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,spend_save_bps integer NOT NULL DEFAULT 0 CHECK(spend_save_bps BETWEEN 0 AND 10000),
 target_id uuid REFERENCES finance_targets(id) ON DELETE RESTRICT,low_balance decimal(12,2) NOT NULL DEFAULT 0 CHECK(low_balance>=0)
);
ALTER TABLE money_entries ADD COLUMN IF NOT EXISTS account_id uuid REFERENCES wealth_accounts(id) ON DELETE RESTRICT;
ALTER TABLE money_entries ADD COLUMN IF NOT EXISTS destination_account_id uuid REFERENCES wealth_accounts(id) ON DELETE RESTRICT;
ALTER TABLE money_entries ADD COLUMN IF NOT EXISTS bill_due_on date;
ALTER TABLE money_entries ADD COLUMN IF NOT EXISTS parent_entry_id uuid REFERENCES money_entries(id) ON DELETE RESTRICT;
ALTER TABLE money_entries ADD COLUMN IF NOT EXISTS import_key varchar(200);
ALTER TABLE money_entries ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE money_entries ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1;
ALTER TABLE money_entries ADD COLUMN IF NOT EXISTS savings_bps integer NOT NULL DEFAULT 0 CHECK(savings_bps BETWEEN 0 AND 10000);

ALTER TABLE wealth_accounts ENABLE ROW LEVEL SECURITY;
CREATE POLICY wealth_owner ON wealth_accounts FOR ALL TO authenticated USING(user_id=auth.uid()) WITH CHECK(user_id=auth.uid());
GRANT SELECT, INSERT ON wealth_accounts TO authenticated;
GRANT SELECT ON wealth_bills, wealth_settings TO authenticated;
CREATE FUNCTION wealth_guard() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=public AS $$
DECLARE uid uuid:=auth.uid(); owner uuid; zone text; saved numeric; old_impact numeric:=0; new_impact numeric:=0; delta numeric; target uuid; lockday date; s wealth_settings;
BEGIN
 IF uid IS NULL OR NEW.user_id<>uid THEN RAISE EXCEPTION 'Unauthorized' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(uid::text,7));
 SELECT coalesce(current_timezone,timezone,'UTC') INTO zone FROM profiles WHERE user_id=uid;
 zone:=coalesce(zone,'UTC');
 IF TG_TABLE_NAME='wealth_circle_contributions' THEN
  IF NOT EXISTS(SELECT 1 FROM wealth_circles c WHERE c.id=NEW.circle_id AND c.user_id=uid AND NEW.member_index<jsonb_array_length(c.members) AND NEW.round<=jsonb_array_length(c.members) AND NEW.amount=c.contribution) THEN RAISE EXCEPTION 'Check circle contribution' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF TG_TABLE_NAME='wealth_settings' THEN
  IF NEW.target_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM finance_targets WHERE id=NEW.target_id AND user_id=uid) THEN RAISE EXCEPTION 'Target inaccessible' USING ERRCODE='42501'; END IF;
  RETURN NEW;
 END IF;
 IF TG_TABLE_NAME='finance_targets' THEN
  IF TG_OP='UPDATE' AND OLD.locked_until IS NOT NULL AND OLD.locked_until>(now() AT TIME ZONE zone)::date AND (NEW.locked_until IS NULL OR NEW.locked_until<OLD.locked_until OR NEW.current_amount<OLD.current_amount) THEN RAISE EXCEPTION 'Savings are protected until unlock day' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF TG_OP='UPDATE' THEN
  IF NEW.id<>OLD.id OR NEW.user_id<>OLD.user_id OR NEW.created_at<>OLD.created_at OR NEW.parent_entry_id IS DISTINCT FROM OLD.parent_entry_id OR NEW.import_key IS DISTINCT FROM OLD.import_key OR NEW.bill_id IS DISTINCT FROM OLD.bill_id OR NEW.bill_due_on IS DISTINCT FROM OLD.bill_due_on THEN RAISE EXCEPTION 'Immutable ledger identity' USING ERRCODE='23514'; END IF;
  IF (OLD.debt_id IS NOT NULL OR OLD.expected_flow_id IS NOT NULL) THEN RAISE EXCEPTION 'Use the originating debt or expected flow' USING ERRCODE='23514'; END IF;
  IF OLD.parent_entry_id IS NOT NULL AND pg_trigger_depth()=1 THEN RAISE EXCEPTION 'Edit the parent expense' USING ERRCODE='23514'; END IF;
  IF NEW.savings_bps<>OLD.savings_bps THEN RAISE EXCEPTION 'Saving rule is captured at creation' USING ERRCODE='23514'; END IF;
  NEW.revision:=OLD.revision+1;
  IF OLD.parent_entry_id IS NULL AND OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL AND OLD.deleted_at<now()-interval '10 minutes' THEN RAISE EXCEPTION 'Undo expired' USING ERRCODE='23514'; END IF;
 END IF;
 IF NEW.account_id IS NULL THEN
  SELECT id INTO NEW.account_id FROM wealth_accounts WHERE user_id=uid ORDER BY created_at,id LIMIT 1;
  IF NEW.account_id IS NULL THEN INSERT INTO wealth_accounts(user_id,name,kind) VALUES(uid,'Cash','cash') RETURNING id INTO NEW.account_id; END IF;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM wealth_accounts WHERE id=NEW.account_id AND user_id=uid) OR (NEW.destination_account_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM wealth_accounts WHERE id=NEW.destination_account_id AND user_id=uid)) THEN RAISE EXCEPTION 'Account inaccessible' USING ERRCODE='42501'; END IF;
 IF (NEW.date AT TIME ZONE zone)::date>(now() AT TIME ZONE zone)::date THEN RAISE EXCEPTION 'Use expected money for future dates' USING ERRCODE='23514'; END IF;
 IF NEW.amount<=0 OR NEW.amount<>round(NEW.amount,2) OR NEW.date IS NULL THEN RAISE EXCEPTION 'Invalid ledger amount or date' USING ERRCODE='23514'; END IF;
 NEW.flow_kind:=coalesce(NEW.flow_kind,NEW.type::text);
 IF NEW.flow_kind='transfer' AND (NEW.destination_account_id IS NULL OR NEW.destination_account_id=NEW.account_id) THEN
  -- Legacy informational transfers have no cash impact and are preserved by the backfill.
  RAISE EXCEPTION 'Choose two different accounts' USING ERRCODE='23514';
 END IF;
 IF NEW.flow_kind<>'transfer' AND NEW.destination_account_id IS NOT NULL THEN RAISE EXCEPTION 'Destination is only for transfers' USING ERRCODE='23514'; END IF;
 IF NEW.bill_id IS NOT NULL AND (NEW.flow_kind<>'expense' OR NOT EXISTS(SELECT 1 FROM wealth_bills WHERE id=NEW.bill_id AND user_id=uid)) THEN RAISE EXCEPTION 'Bill inaccessible' USING ERRCODE='42501'; END IF;
 IF NEW.target_id IS NOT NULL AND NEW.flow_kind NOT IN ('saving','savings_release') THEN RAISE EXCEPTION 'Target is only for savings' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' AND NEW.parent_entry_id IS NOT NULL AND (pg_trigger_depth()=1 OR NOT EXISTS(SELECT 1 FROM money_entries WHERE id=NEW.parent_entry_id AND user_id=uid)) THEN RAISE EXCEPTION 'Derived allocation' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' AND NEW.flow_kind='expense' AND NEW.parent_entry_id IS NULL THEN
  SELECT * INTO s FROM wealth_settings WHERE user_id=uid;
  NEW.savings_bps:=coalesce(s.spend_save_bps,0);
 END IF;
 -- Exact target deltas, reversed on edits/deletion and reapplied on undo. Serialize each user's writes.
 FOR target IN SELECT DISTINCT v FROM unnest(ARRAY[CASE WHEN TG_OP='UPDATE' THEN OLD.target_id ELSE NULL END,NEW.target_id]) v WHERE v IS NOT NULL LOOP
  old_impact:=0;new_impact:=0;
  SELECT locked_until INTO lockday FROM finance_targets WHERE id=target AND user_id=uid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Target inaccessible' USING ERRCODE='42501'; END IF;
  IF TG_OP='UPDATE' AND OLD.target_id=target AND OLD.deleted_at IS NULL THEN old_impact:=CASE OLD.flow_kind WHEN 'saving' THEN OLD.amount WHEN 'savings_release' THEN -OLD.amount ELSE 0 END; END IF;
  IF NEW.target_id=target AND NEW.deleted_at IS NULL THEN new_impact:=CASE NEW.flow_kind WHEN 'saving' THEN NEW.amount WHEN 'savings_release' THEN -NEW.amount ELSE 0 END; END IF;
  delta:=new_impact-old_impact;
  IF delta<0 AND lockday>(now() AT TIME ZONE zone)::date THEN RAISE EXCEPTION 'Savings are protected until unlock day' USING ERRCODE='23514'; END IF;
  UPDATE finance_targets SET current_amount=coalesce(current_amount,0)+delta WHERE id=target AND coalesce(current_amount,0)+delta>=0;
  IF NOT FOUND THEN RAISE EXCEPTION 'Savings target balance is too low' USING ERRCODE='23514'; END IF;
 END LOOP;
 IF NEW.flow_kind='savings_release' AND NEW.deleted_at IS NULL THEN
  SELECT coalesce(sum(CASE flow_kind WHEN 'saving' THEN amount WHEN 'savings_release' THEN -amount ELSE 0 END),0) INTO saved FROM money_entries WHERE user_id=uid AND deleted_at IS NULL AND id<>NEW.id;
  IF NEW.amount>saved THEN RAISE EXCEPTION 'Savings balance is too low' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER wealth_ledger_guard BEFORE INSERT OR UPDATE ON money_entries FOR EACH ROW EXECUTE FUNCTION wealth_guard();
CREATE TRIGGER wealth_target_guard BEFORE INSERT OR UPDATE ON finance_targets FOR EACH ROW EXECUTE FUNCTION wealth_guard();
CREATE FUNCTION wealth_protect_target_delete() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=public AS $$
DECLARE zone text;BEGIN
 SELECT coalesce(current_timezone,timezone,'UTC') INTO zone FROM profiles WHERE user_id=auth.uid();
 IF OLD.locked_until>(now() AT TIME ZONE coalesce(zone,'UTC'))::date THEN RAISE EXCEPTION 'Protected savings target' USING ERRCODE='P0001'; END IF;RETURN OLD;
END $$;
CREATE TRIGGER wealth_target_delete_guard BEFORE DELETE ON finance_targets FOR EACH ROW EXECUTE FUNCTION wealth_protect_target_delete();
\endif
SET LOCAL request.jwt.claims='{"sub":"f5a50000-0000-4000-8000-000000000002","role":"authenticated"}';
insert into public.finance_targets(user_id,title,target_amount) values('f5a50000-0000-4000-8000-000000000002','Earpiece',10);
SET LOCAL request.jwt.claims='{}';
INSERT INTO public.dump_items(id,dump_id,user_id,position,raw_segment,proposed_type,title,amount,currency,confidence,extracted)
SELECT gen_random_uuid(),'f5a50000-0000-4000-8000-000000000011','f5a50000-0000-4000-8000-000000000001',n,raw,kind,title,amount,currency,.9,extracted
FROM jsonb_to_recordset('[{"n":800,"raw":"I want to save for an earpiece","title":"Earpiece","kind":"goal","amount":null,"currency":null,"extracted":{"category":"savings_target","question":"Enter the savings goal amount in NGN before confirming.","semantic":{"version":2,"disposition":"clarify","role":"target","frame":{"id":0,"start":0,"end":30,"raw":"I want to save for an earpiece","speaker":"owner","actor":"owner","recipient":null,"ownership":"self","predicate":"save","object":"for an earpiece","attributed":false,"negative":false,"modality":"planned","money":[]},"temporal":{"date":null,"certainty":"unknown","role":null,"frequency":null},"capturedAt":"2026-01-01T12:00:00.000Z","timezone":"Africa/Lagos"}}},{"n":801,"raw":"I want to save ₦50,000 for an earpiece","title":"Earpiece","kind":"goal","amount":50000,"currency":"NGN","extracted":{"category":"savings_target","question":null,"semantic":{"version":2,"disposition":"confirm","role":"target","frame":{"id":0,"start":0,"end":38,"raw":"I want to save ₦50,000 for an earpiece","speaker":"owner","actor":"owner","recipient":null,"ownership":"self","predicate":"save","object":"₦50,000 for an earpiece","attributed":false,"negative":false,"modality":"planned","money":[{"raw":"₦50,000","start":15,"value":"50000.00","currency":"NGN","invalid":false}]},"temporal":{"date":null,"certainty":"unknown","role":null,"frequency":null},"capturedAt":"2026-01-01T12:00:00.000Z","timezone":"Africa/Lagos"}}},{"n":802,"raw":"I saved ₦5,000 towards my earpiece","title":"Earpiece","kind":"goal","amount":5000,"currency":"NGN","extracted":{"category":"savings","question":null,"semantic":{"version":2,"disposition":"confirm","role":"contribution","frame":{"id":0,"start":0,"end":34,"raw":"I saved ₦5,000 towards my earpiece","speaker":"owner","actor":"owner","recipient":null,"ownership":"self","predicate":"saved","object":"₦5,000 towards my earpiece","attributed":false,"negative":false,"modality":"actual","money":[{"raw":"₦5,000","start":8,"value":"5000.00","currency":"NGN","invalid":false}]},"temporal":{"date":null,"certainty":"unknown","role":null,"frequency":null},"capturedAt":"2026-01-01T12:00:00.000Z","timezone":"Africa/Lagos"}}},{"n":803,"raw":"I might save ₦5,000 next week","title":"Savings goal","kind":"goal","amount":5000,"currency":"NGN","extracted":{"category":"savings_target","question":"Tentative savings plan. Confirm your intention before recording anything.","semantic":{"version":2,"disposition":"blocked","role":"target","frame":{"id":0,"start":0,"end":29,"raw":"I might save ₦5,000 next week","speaker":"owner","actor":"owner","recipient":null,"ownership":"self","predicate":"save","object":"₦5,000 next week","attributed":false,"negative":false,"modality":"uncertain","money":[{"raw":"₦5,000","start":13,"value":"5000.00","currency":"NGN","invalid":false}]},"temporal":{"date":"2026-01-08","certainty":"tentative","role":null,"frequency":null},"capturedAt":"2026-01-01T12:00:00.000Z","timezone":"Africa/Lagos"}}}]'::jsonb) AS x(n int,raw text,title text,kind text,amount numeric,currency text,extracted jsonb);
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"f5a50000-0000-4000-8000-000000000001","role":"authenticated"}';
DO $$
declare ids uuid[]; result jsonb; r integer;
begin
select array_agg(id order by position) into ids from dump_items where position between 800 and 803 and dump_id='f5a50000-0000-4000-8000-000000000011';
foreach r in array array[1,3,4] loop
begin
perform public.dump_item_file(ids[r],'{"action":"confirm","correctedType":"goal"}');
raise exception 'unsafe %',r;
exception when sqlstate 'PT400' then null; end;
end loop;
result:=public.dump_item_file(ids[2],'{"action":"confirm"}');
if not exists(select 1 from finance_targets where id=ids[2] and current_amount=0 and target_amount=50000) or exists(select 1 from money_entries where id=any(ids)) then raise exception 'target failed';end if;
result:=public.dump_item_file(ids[3],'{"action":"confirm"}');
if public.dump_item_file(ids[3],'{"action":"confirm"}')->>'replayed' is distinct from 'true' then raise exception 'replay';end if;
if not exists(select from money_entries m join finance_targets t on t.id=m.target_id where m.id=ids[3] and t.id=ids[2] and m.amount=5000 and t.current_amount=5000) then raise exception 'deposit';end if;
if (select count(*) from money_entries where target_id=ids[2])<>1 then raise exception 'duplicate ledger effect'; end if;
raise notice 'PASS parsed unpriced, foreign-only, tentative blocked; target zero; linked 5000 and replay';
end $$;
\if :triggered
DO $$
DECLARE target uuid; entry uuid; local_day date := (now() AT TIME ZONE 'America/Los_Angeles')::date;
BEGIN
  SELECT m.target_id,m.id INTO STRICT target,entry
    FROM money_entries m JOIN wealth_accounts a ON a.id=m.account_id AND a.user_id=m.user_id
    JOIN dump_items i ON i.id=m.id
    WHERE i.dump_id='f5a50000-0000-4000-8000-000000000011' AND i.position=802
      AND m.user_id=auth.uid() AND m.flow_kind='saving' AND a.kind='cash';
  UPDATE finance_targets SET locked_until=local_day+1 WHERE id=target;
  BEGIN
    DELETE FROM finance_targets WHERE id=target;
    RAISE EXCEPTION 'Expected protected target';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'Protected savings target' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE money_entries SET amount=4000 WHERE id=entry;
    RAISE EXCEPTION 'Expected protected savings';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'Savings are protected until unlock day' THEN RAISE; END IF;
  END;
  IF NOT EXISTS(SELECT FROM finance_targets WHERE id=target AND current_amount=5000)
    OR NOT EXISTS(SELECT FROM money_entries WHERE id=entry AND amount=5000)
    THEN RAISE EXCEPTION 'Protected savings changed'; END IF;
  RAISE NOTICE 'PASS owner account, local-date delete lock and protected ledger reversal';
END $$;
\endif
rollback;
