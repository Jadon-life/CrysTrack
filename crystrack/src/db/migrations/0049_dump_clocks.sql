BEGIN;
-- task_date remains the calendar key. Only timed one-offs have an instant.
ALTER TABLE public.recurring_tasks ADD COLUMN task_at timestamptz,
  ADD COLUMN task_timezone text,
  ADD CONSTRAINT task_clock_shape CHECK (
    (task_at IS NULL AND task_timezone IS NULL) OR
    (task_at IS NOT NULL AND task_timezone IS NOT NULL AND task_date IS NOT NULL
     AND (task_at AT TIME ZONE task_timezone)::date=task_date));

-- Preserve the installed transactional writer, grants and unrelated Wealth
-- logic. Fail closed on an incompatible 0045 body rather than overwriting it.
DO $patch$
DECLARE
  body text:=pg_get_functiondef('public.dump_item_file(uuid,jsonb)'::regprocedure);
  needle text;
  replacements text[][]:=ARRAY[
    ARRAY['capture_zone text;', 'capture_zone text; stated_clock text;'],
    ARRAY[$a$WHEN question IN ('Which date applies?$a$,
          $a$WHEN question IN ('Choose a date for this time before confirming.', 'Which date applies?$a$],
    ARRAY[$a$  frequency := item.extracted->>'frequency';$a$, $a$  frequency := item.extracted->>'frequency';
  IF kind IN ('task','assignment') THEN
    stated_clock := original.extracted #>> '{semantic,temporal,clockTime}';
    IF stated_clock IS NOT NULL THEN
      IF stated_clock !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' OR
        NOT EXISTS(SELECT FROM pg_catalog.pg_timezone_names WHERE name=original.extracted #>> '{semantic,timezone}') THEN
        RAISE EXCEPTION 'Invalid time or timezone.' USING ERRCODE='PT400';
      END IF;
      IF (kind='assignment' OR coalesce(frequency,'one_off') IN ('','one_off')) AND item.event_date IS NULL THEN
        RAISE EXCEPTION 'Choose a date for this time before confirming.' USING ERRCODE='PT400';
      END IF;
      IF item.event_date IS NOT NULL AND
        ((item.event_date + stated_clock::time) AT TIME ZONE (original.extracted #>> '{semantic,timezone}'))
         AT TIME ZONE (original.extracted #>> '{semantic,timezone}') <> item.event_date + stated_clock::time THEN
        RAISE EXCEPTION 'This clock time does not exist on that day.' USING ERRCODE='PT400';
      END IF;
    END IF;
  END IF;$a$],
    ARRAY[$a$event_time := (item.event_date + time '12:00') AT TIME ZONE saved_zone;
      IF (event_time AT TIME ZONE saved_zone)::date IS DISTINCT FROM item.event_date THEN$a$,
          $a$event_time := (item.event_date + coalesce(stated_clock::time,time '12:00'))
        AT TIME ZONE (CASE WHEN stated_clock IS NULL THEN saved_zone ELSE capture_zone END);
      IF stated_clock IS NULL AND (event_time AT TIME ZONE saved_zone)::date IS DISTINCT FROM item.event_date THEN$a$],
    ARRAY[$a$    END IF;
  ELSIF kind = 'note' THEN$a$, $a$    END IF;
    IF stated_clock IS NOT NULL THEN
      IF schedule_days IS NOT NULL THEN
        UPDATE public.recurring_tasks SET preferred_time=stated_clock WHERE id=p_id AND user_id=owner_id;
      ELSIF coalesce(frequency,'one_off') IN ('','one_off') THEN
        UPDATE public.recurring_tasks SET task_at=(task_date + stated_clock::time) AT TIME ZONE capture_zone,
          task_timezone=capture_zone WHERE id=p_id AND user_id=owner_id;
      ELSE
        RAISE EXCEPTION 'Review this schedule before filing.' USING ERRCODE='PT400';
      END IF;
      IF NOT FOUND THEN RAISE EXCEPTION 'Missing timed task' USING ERRCODE='PT409'; END IF;
    END IF;
  ELSIF kind = 'note' THEN$a$]
  ];
  i integer;
BEGIN
  FOR i IN 1..array_length(replacements,1) LOOP
    needle:=replacements[i][1];
    IF array_length(string_to_array(body,needle),1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'Unexpected Dump writer at clock patch %',i;
    END IF;
    body:=replace(body,needle,replacements[i][2]);
  END LOOP;
  EXECUTE body;
END $patch$;
COMMIT;
