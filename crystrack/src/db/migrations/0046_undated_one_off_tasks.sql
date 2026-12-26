BEGIN;
-- Requires 0034 only. Empty schedules can also be legacy routines. Explicitly
-- identify undated one-offs without reclassifying any existing definitions.
ALTER TABLE public.recurring_tasks
  ADD COLUMN task_undated boolean NOT NULL DEFAULT false,
  DROP CONSTRAINT task_date_shape,
  ADD CONSTRAINT task_date_shape CHECK (
    (task_date IS NULL AND task_date_role IS NULL AND NOT task_tentative
      AND (task_undated OR task_completed_at IS NULL))
    OR (NOT task_undated AND task_date IS NOT NULL AND task_date_role IS NOT NULL AND isfinite(task_date)));

CREATE OR REPLACE FUNCTION public.set_dated_task(p_id uuid,p_revision integer,p_done boolean)
RETURNS public.recurring_tasks LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE t public.recurring_tasks; owner_id uuid := auth.uid(); local_day date;
BEGIN
  local_day := (public.daily_context()->>'day')::date;
  SELECT * INTO STRICT t FROM public.recurring_tasks WHERE id=p_id AND user_id=owner_id
    AND active AND archived_at IS NULL AND (task_date IS NOT NULL OR task_undated) FOR UPDATE;
  -- daily_context holds the same owner lock as schedule changes. A routine
  -- must always use its daily outcome, even if a caller marks it undated.
  IF t.task_undated AND (
    EXISTS (SELECT FROM public.task_schedules WHERE task_id=p_id)
    OR EXISTS (SELECT FROM public.routine_schedule_versions
               WHERE user_id=owner_id AND routine_key=p_id AND schedule <> '[]'::jsonb)
    OR EXISTS (SELECT FROM public.daily_routine_records WHERE user_id=owner_id AND routine_key=p_id)
    OR EXISTS (SELECT FROM public.task_occurrences WHERE task_id=p_id)
  ) THEN RAISE EXCEPTION 'Use the daily outcome for a routine'; END IF;
  IF owner_id IS NULL OR p_done IS NULL OR p_revision IS NULL OR p_revision<0 THEN RAISE EXCEPTION 'Invalid change'; END IF;
  -- A firm scheduled task is not a deadline. Do not complete it before its day.
  IF p_done AND t.task_completed_at IS NULL AND NOT t.task_tentative
    AND t.task_date_role='scheduled' AND t.task_date>local_day THEN
    RAISE EXCEPTION 'Scheduled day has not arrived';
  END IF;
  IF (t.task_completed_at IS NOT NULL)=p_done AND t.task_revision=p_revision+1 THEN RETURN t; END IF;
  IF t.task_revision<>p_revision OR (t.task_completed_at IS NOT NULL)=p_done THEN RAISE EXCEPTION 'Stale change'; END IF;
  UPDATE public.recurring_tasks SET task_completed_at=CASE WHEN p_done THEN now() END,
    task_revision=task_revision+1 WHERE id=p_id AND user_id=owner_id RETURNING * INTO STRICT t;
  IF p_done THEN
    INSERT INTO public.activity_events(user_id,type,entity_type,entity_id,metadata_json)
    VALUES(owner_id,'task_completed','task',p_id,jsonb_build_object('title',t.title,'status','completed',CASE WHEN t.task_undated THEN 'undated_task' ELSE 'dated_task' END,true,
      'date',local_day));
  ELSE
    DELETE FROM public.activity_events WHERE user_id=owner_id AND entity_id=p_id AND entity_type='task'
      AND type='task_completed' AND metadata_json->>(CASE WHEN t.task_undated THEN 'undated_task' ELSE 'dated_task' END)='true';
  END IF;
  RETURN t;
END $$;
REVOKE ALL ON FUNCTION public.set_dated_task(uuid,integer,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.set_dated_task(uuid,integer,boolean) TO authenticated;
COMMIT;
