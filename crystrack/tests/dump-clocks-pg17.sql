-- Synthetic Phase 5 PostgreSQL 17 fixture with 0045 and 0049 only.
\set ON_ERROR_STOP on
BEGIN;
INSERT INTO public.dump_items(id,dump_id,user_id,position,raw_segment,proposed_type,title,event_date,date_certainty,confidence,extracted)
SELECT gen_random_uuid(),'f5a50000-0000-4000-8000-000000000011','f5a50000-0000-4000-8000-000000000001',
  n,raw,kind,title,day::date,CASE WHEN day IS NULL THEN 'unknown' ELSE 'confirmed' END,.9,
  jsonb_build_object('dateRole','deadline','question',question,'frequency',freq,'weekday',weekday,
    'semantic',jsonb_build_object('version',2,'timezone','Africa/Lagos','temporal',jsonb_build_object('clockTime',clock),
    'disposition',CASE WHEN question IS NULL THEN 'confirm' ELSE 'clarify' END,'role','none',
    'frame','{"actor":"owner","ownership":"self","attributed":false,"negative":false,"modality":"planned"}'::jsonb))
FROM (VALUES
 (901,'I must finish writing by Sunday 11pm','task','Finish Writing','2026-12-27','23:00',null,null,null),
 (902,'Submit MTH101 assignment by Friday 8:30 AM','assignment','Submit MTH 101 Assignment','2026-12-25','08:30',null,null,null),
 (903,'Practise programming every Sunday at 8pm','task','Practise Programming',null,'20:00','weekly',0,null),
 (904,'Finish writing by 11pm','task','Finish Writing',null,'23:00',null,null,'Choose a date for this time before confirming.')
) AS v(n,raw,kind,title,day,clock,freq,weekday,question);
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"f5a50000-0000-4000-8000-000000000001","role":"authenticated"}';
DO $$
DECLARE ids uuid[]; req jsonb:='{"action":"confirm"}';
BEGIN
 SELECT array_agg(id ORDER BY position) INTO ids FROM dump_items WHERE position BETWEEN 901 AND 904 AND dump_id='f5a50000-0000-4000-8000-000000000011';
 PERFORM dump_item_file(ids[1],req);
 PERFORM dump_item_file(ids[1],req);
 IF NOT EXISTS(SELECT FROM recurring_tasks WHERE id=ids[1] AND task_at='2026-12-27 22:00Z'
    AND task_timezone='Africa/Lagos' AND task_date_role='deadline' AND preferred_time IS NULL)
    THEN RAISE EXCEPTION 'Task clock lost'; END IF;
 PERFORM dump_item_file(ids[2],req);
 IF NOT EXISTS(SELECT FROM assignments WHERE id=ids[2] AND deadline='2026-12-25 07:30Z')
    THEN RAISE EXCEPTION 'Assignment clock lost'; END IF;
 IF (SELECT count(*) FROM reminders WHERE entity_id=ids[2] AND scheduled_for IN ('2026-12-24 07:30Z','2026-12-25 05:30Z'))<>2 THEN RAISE EXCEPTION 'Wrong assignment reminders'; END IF;
 PERFORM dump_item_file(ids[3],req);
 IF NOT EXISTS(SELECT FROM recurring_tasks JOIN task_schedules ON task_id=recurring_tasks.id
    WHERE task_id=ids[3] AND weekday=0 AND task_at IS NULL AND preferred_time='20:00')
    THEN RAISE EXCEPTION 'Routine clock lost'; END IF;
 BEGIN
   PERFORM dump_item_file(ids[4],req);
   RAISE EXCEPTION 'Missing date accepted';
 EXCEPTION WHEN SQLSTATE 'PT400' THEN NULL; END;
 PERFORM dump_item_file(ids[4],req||'{"correctedType":"task","eventDate":"2026-12-30","dateCertainty":"confirmed","dateRole":"deadline"}'::jsonb);
 IF NOT EXISTS(SELECT FROM recurring_tasks WHERE id=ids[4] AND task_at='2026-12-30 22:00Z')
   THEN RAISE EXCEPTION 'Reviewed clock lost'; END IF;
 RAISE NOTICE 'PASS timed task, replay, assignment, Sunday routine, missing date rejected and resolved';
END $$;
ROLLBACK;
