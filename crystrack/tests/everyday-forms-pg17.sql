-- Isolated PG17 Phase 5 synthetic accounts on main with 0034.
-- Reproduce the reviewed lock semantics in a rollback-only fixture.
BEGIN;
ALTER TABLE public.finance_targets ADD COLUMN locked_until timestamptz;
CREATE FUNCTION pg_temp.wealth_protect_target_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.locked_until > now() THEN RAISE EXCEPTION 'Target locked'; END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER wealth_target_delete_guard BEFORE DELETE ON public.finance_targets
  FOR EACH ROW EXECUTE FUNCTION pg_temp.wealth_protect_target_delete();
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"f5a50000-0000-4000-8000-000000000001","role":"authenticated"}';
DO $$
declare who uuid:=auth.uid(); x uuid; t uuid; undated uuid;
begin
perform public.daily_context();
insert into recurring_tasks(user_id,title,active,task_date,task_date_role,reminder_config)
values(who,'Synthetic one-off',true,current_date+3,'deadline','{"enabled":false}') returning id into x;
if exists(select from task_schedules where task_id=x) then raise exception 'weekday schedule';end if;
perform public.set_dated_task(x,0,true);
perform public.set_dated_task(x,1,false);
if not exists(select from recurring_tasks where id=x and task_completed_at is null and task_revision=2) then raise exception 'reopen';end if;
raise notice 'PASS one-off without schedule, early completion and reopen';
insert into recurring_tasks(user_id,title,active,task_date,task_date_role,reminder_config)
values(who,'Someday',true,null,null,'{"enabled":false}') returning id into undated;
perform public.daily_context();
if not exists(select from recurring_tasks where id=undated and active and archived_at is null
    and task_date is null and task_date_role is null)
  or exists(select from task_schedules where task_id=undated)
  or exists(select from daily_routine_records where routine_key=undated)
  or exists(select from task_occurrences where task_id=undated)
  or exists(select from routine_schedule_versions where routine_key=undated and schedule<>'[]'::jsonb)
then raise exception 'Unexpected undated schedule';end if;
raise notice 'PASS active undated row, no schedule or daily occurrence';
insert into finance_targets(user_id,title,target_amount,current_amount) values(who,'Synthetic goal',1000,5.25) returning id into t;
insert into money_entries(user_id,type,flow_kind,amount,date,target_id) values(who,'saving','saving',5.25,now(),t) returning id into x;
perform set_config('request.jwt.claims','{"sub":"f5a50000-0000-4000-8000-000000000002","role":"authenticated"}',true);
delete from finance_targets where id=t;
if found then raise exception 'foreign delete';end if;
perform set_config('request.jwt.claims',jsonb_build_object('sub',who)::text,true);
update finance_targets set locked_until=now()+interval '1 day' where id=t;
begin
  delete from finance_targets where id=t and user_id=who;
  raise exception 'Deletion should fail';
exception when raise_exception then
  if sqlerrm <> 'Target locked' then raise; end if;
end;
if not exists(select from money_entries where id=x and target_id=t and amount=5.25)
   or not exists(select from finance_targets where id=t and current_amount=5.25)
then raise exception 'Changed locked savings';end if;
raise notice 'PASS locked target and contribution unchanged';
-- Model an expired lock on this synthetic row.
update finance_targets set locked_until=now()-interval '1 day' where id=t;
delete from finance_targets where id=t and user_id=who;
if not found or not exists(select from money_entries where id=x and amount=5.25 and type='saving' and target_id is null) then raise exception 'ledger lost';end if;
delete from finance_targets where id=t and user_id=who;
if found then raise exception 'repeated delete';end if;
raise notice 'PASS foreign denied, owner delete, repeat missing, ledger retained and link cleared';
end $$;rollback;
