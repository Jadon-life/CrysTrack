BEGIN;
-- One-off Dump tasks (deadline, scheduled day or tentative) use civil dates.
-- They are not recurring routines and do not create protected daily occurrences.
ALTER TABLE public.recurring_tasks
  ADD COLUMN task_date date,
  ADD COLUMN task_date_role text CHECK (task_date_role IN ('deadline','scheduled')),
  ADD COLUMN task_tentative boolean NOT NULL DEFAULT false,
  ADD COLUMN task_completed_at timestamptz,
  ADD COLUMN task_revision integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT task_date_shape CHECK (
    (task_date IS NULL AND task_date_role IS NULL AND NOT task_tentative AND task_completed_at IS NULL)
    OR (task_date IS NOT NULL AND task_date_role IS NOT NULL AND isfinite(task_date)));

-- Resolve pending timezone transitions and acquire the daily owner lock
-- before any item/task lock. The definition triggers capture an empty
-- schedule. No one-off is added to the frozen daily routine set.
CREATE FUNCTION public.file_dated_task(p_item uuid, p_review jsonb)
RETURNS public.dump_items LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE card public.dump_items; owner_id uuid := auth.uid();
BEGIN
  PERFORM public.daily_context();
  SELECT * INTO STRICT card FROM public.dump_items WHERE user_id=owner_id AND id=p_item FOR UPDATE;
  IF card.status='confirmed' AND card.final_type='task' AND card.created_record_id=p_item
    AND card.title=p_review->>'title' AND card.event_date=(p_review->>'event_date')::date
    AND card.date_certainty=p_review->>'date_certainty'
    AND card.extracted->>'dateRole'=p_review->>'dateRole'
    AND card.course_code IS NOT DISTINCT FROM (p_review->>'course_code')
    AND EXISTS (SELECT 1 FROM public.recurring_tasks WHERE id=p_item AND user_id=owner_id AND task_date IS NOT NULL)
  THEN RETURN card; END IF;
  IF owner_id IS NULL OR card.status NOT IN ('proposed','needs_review')
    OR coalesce(p_review->>'date_certainty','') NOT IN ('confirmed','tentative')
    OR coalesce(p_review->>'dateRole','') NOT IN ('deadline','scheduled')
    OR nullif(btrim(p_review->>'title'),'') IS NULL OR char_length(p_review->>'title')>255
    OR coalesce(p_review->>'event_date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    OR coalesce(card.extracted->>'frequency','one_off') NOT IN ('one_off','')
    OR (card.extracted->>'question' IS NOT NULL AND p_review->>'answered' IS DISTINCT FROM 'true')
    THEN RAISE EXCEPTION 'Review required'; END IF;
  UPDATE public.dump_items SET status='confirmed', final_type='task', created_record_type='task',
    created_record_id=p_item, reviewed_at=now(), title=p_review->>'title',
    event_date=(p_review->>'event_date')::date, date_certainty=p_review->>'date_certainty',
    course_code=p_review->>'course_code', extracted=card.extracted || jsonb_build_object('dateRole',p_review->>'dateRole')
    WHERE user_id=owner_id AND id=p_item RETURNING * INTO STRICT card;
  INSERT INTO public.recurring_tasks(id,user_id,title,category,active,reminder_config,task_date,task_date_role,task_tentative)
    VALUES(p_item,owner_id,card.title,coalesce(card.extracted->>'category',card.course_code),true,
      '{"enabled":false,"channels":[]}',card.event_date,card.extracted->>'dateRole',card.date_certainty='tentative');
  RETURN card;
END $$;

CREATE FUNCTION public.set_dated_task(p_id uuid,p_revision integer,p_done boolean)
RETURNS public.recurring_tasks LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE t public.recurring_tasks; owner_id uuid := auth.uid(); local_day date;
BEGIN
  local_day := (public.daily_context()->>'day')::date;
  SELECT * INTO STRICT t FROM public.recurring_tasks WHERE id=p_id AND user_id=owner_id
    AND active AND archived_at IS NULL AND task_date IS NOT NULL FOR UPDATE;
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
    VALUES(owner_id,'task_completed','task',p_id,jsonb_build_object('title',t.title,'status','completed','dated_task',true,
      'date',local_day));
  ELSE
    DELETE FROM public.activity_events WHERE user_id=owner_id AND entity_id=p_id AND entity_type='task'
      AND type='task_completed' AND metadata_json->>'dated_task'='true';
  END IF;
  RETURN t;
END $$;
REVOKE ALL ON FUNCTION public.file_dated_task(uuid,jsonb), public.set_dated_task(uuid,integer,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.file_dated_task(uuid,jsonb), public.set_dated_task(uuid,integer,boolean) TO authenticated;
COMMIT;
