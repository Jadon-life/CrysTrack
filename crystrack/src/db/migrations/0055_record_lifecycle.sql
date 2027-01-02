BEGIN;
-- assignment_mutate remains authoritative for create/edit/complete/delete.
-- Reopening uses its owner lock and lets assignment_reconcile update events
-- and reminder versions. Existing completion and reward triggers stay enabled.
CREATE FUNCTION public.reopen_assignment(p_id uuid,p_revision integer)
RETURNS public.assignments LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid:=auth.uid(); a public.assignments;
BEGIN
  IF u IS NULL THEN RAISE EXCEPTION 'Unauthorized' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(u::text,24));
  SELECT * INTO STRICT a FROM public.assignments WHERE id=p_id AND user_id=u FOR UPDATE;
  IF a.status<>'completed' AND a.revision=p_revision+1 THEN RETURN a; END IF;
  IF a.status<>'completed' OR a.revision IS DISTINCT FROM p_revision OR p_revision IS NULL THEN
    RAISE EXCEPTION 'Assignment changed' USING ERRCODE='PT409';
  END IF;
  UPDATE public.assignments SET status='upcoming',completed_at=NULL,revision=revision+1,
    reminder_version=reminder_version+1 WHERE id=p_id AND user_id=u RETURNING * INTO STRICT a;
  RETURN a;
END $$;
REVOKE ALL ON FUNCTION public.reopen_assignment(uuid,integer) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.reopen_assignment(uuid,integer) TO authenticated;

-- Keep the original completion revision and daily owner's lock. A routine
-- edit never creates a one-off, and frozen occurrences retain their titles.
CREATE FUNCTION public.edit_task_details(p_id uuid,p_revision integer,p_title text,p_day date,p_role text)
RETURNS public.recurring_tasks LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE u uuid:=auth.uid(); t public.recurring_tasks; instant timestamptz; civil timestamp;
BEGIN
  PERFORM public.daily_context();
  SELECT * INTO STRICT t FROM public.recurring_tasks WHERE id=p_id AND user_id=u AND active AND archived_at IS NULL FOR UPDATE;
  IF p_revision IS NULL OR t.task_revision<>p_revision OR t.task_completed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Task changed' USING ERRCODE='PT409';
  END IF;
  IF nullif(btrim(p_title),'') IS NULL OR length(p_title)>255 OR
    (p_day IS NULL)<>(p_role IS NULL) OR (p_day IS NOT NULL AND (NOT isfinite(p_day) OR p_role NOT IN ('deadline','scheduled')))
  THEN RAISE EXCEPTION 'Invalid task' USING ERRCODE='22023'; END IF;
  IF t.task_date IS NULL AND NOT t.task_undated THEN
    IF p_day IS NOT NULL THEN RAISE EXCEPTION 'Routine uses its own schedule' USING ERRCODE='22023'; END IF;
    UPDATE public.recurring_tasks SET title=btrim(p_title),task_revision=task_revision+1
      WHERE id=p_id AND user_id=u RETURNING * INTO STRICT t;
  ELSE
    IF t.task_at IS NOT NULL THEN
      IF p_day IS NULL THEN RAISE EXCEPTION 'Keep the date for a timed task' USING ERRCODE='22023'; END IF;
      civil:=p_day+(t.task_at AT TIME ZONE t.task_timezone)::time;
      instant:=CASE WHEN p_day=t.task_date THEN t.task_at ELSE civil AT TIME ZONE t.task_timezone END;
      IF instant AT TIME ZONE t.task_timezone<>civil THEN RAISE EXCEPTION 'Invalid local time' USING ERRCODE='22023'; END IF;
    END IF;
    UPDATE public.recurring_tasks SET title=btrim(p_title),task_revision=task_revision+1,
      task_date=p_day,task_date_role=p_role,task_at=instant,task_undated=(p_day IS NULL),
      task_tentative=task_tentative AND p_day IS NOT NULL
      WHERE id=p_id AND user_id=u RETURNING * INTO STRICT t;
  END IF;
  RETURN t;
END $$;
REVOKE ALL ON FUNCTION public.edit_task_details(uuid,integer,text,date,text) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.edit_task_details(uuid,integer,text,date,text) TO authenticated;

-- Goal completion is independent of a scheduled check-in or an AI score.
ALTER TABLE public.goals ADD COLUMN lifecycle_revision integer NOT NULL DEFAULT 0;
CREATE FUNCTION public.set_goal_details(p_id uuid,p_revision integer,p_title text,p_done boolean)
RETURNS public.goals LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE u uuid:=auth.uid(); g public.goals;
BEGIN
  IF p_done IS NULL OR nullif(btrim(p_title),'') IS NULL OR length(p_title)>255 THEN
    RAISE EXCEPTION 'Invalid goal' USING ERRCODE='22023';
  END IF;
  UPDATE public.goals SET title=btrim(p_title),status=CASE WHEN p_done THEN 'completed' ELSE 'active' END,
    completed_at=CASE WHEN NOT p_done THEN NULL WHEN status='completed' THEN completed_at ELSE now() END,
    lifecycle_revision=lifecycle_revision+1
    WHERE user_id=u AND id=p_id AND status IN ('active','completed') AND lifecycle_revision=p_revision
    RETURNING * INTO STRICT g;
  UPDATE public.reminders SET title=g.title,status=CASE WHEN p_done THEN 'cancelled'::public.reminder_status ELSE status END
    WHERE user_id=u AND entity_type='goal' AND entity_id=p_id AND status IN ('pending','snoozed');
  RETURN g;
END $$;
REVOKE ALL ON FUNCTION public.set_goal_details(uuid,integer,text,boolean) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.set_goal_details(uuid,integer,text,boolean) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
