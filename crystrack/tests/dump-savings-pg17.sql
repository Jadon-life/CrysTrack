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
\ir wealth-guards-pg17.sql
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
begin
  perform public.dump_item_file(ids[3],'{"action":"confirm"}');
  raise exception 'Synthetic interruption' using errcode='ZX001';
exception when sqlstate 'ZX001' then null; end;
if exists(select from money_entries where id=ids[3]) or exists(select from activity_events where entity_id=ids[3])
  or exists(select from finance_targets where id=ids[2] and current_amount<>0) then raise exception 'Partial write'; end if;
result:=public.dump_item_file(ids[3],'{"action":"confirm"}');
if public.dump_item_file(ids[3],'{"action":"confirm"}')->>'replayed' is distinct from 'true' then raise exception 'replay';end if;
if not exists(select from money_entries m join finance_targets t on t.id=m.target_id where m.id=ids[3] and t.id=ids[2] and m.amount=5000 and t.current_amount=5000) then raise exception 'deposit';end if;
if (select count(*) from money_entries where target_id=ids[2])<>1 then raise exception 'duplicate ledger effect'; end if;
if (select count(*) from activity_events where user_id=auth.uid() and entity_id=ids[3] and type='finance_entry')<>1
  or not exists(select from activity_events where entity_id=ids[3] and entity_type='finance'
    and metadata_json->>'flowKind'='saving' and (metadata_json->>'amount')::numeric=5000)
then raise exception 'Noncanonical event'; end if;
raise notice 'PASS rollback, single positive finance event';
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
  EXCEPTION WHEN SQLSTATE '23514' THEN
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
