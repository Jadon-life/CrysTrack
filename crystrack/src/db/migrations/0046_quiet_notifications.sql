-- Candidate only. Apply through the owner-approved migration/release gate.
-- Explicit opt-in, one reminder per source occurrence, and a service-only lease
-- so two cron invocations cannot dispatch the same owner's batch concurrently.
BEGIN;
CREATE SCHEMA crystrack_notifications;
REVOKE ALL ON SCHEMA crystrack_notifications FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE crystrack_notifications.dispatch_leases (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  token uuid NOT NULL,
  expires_at timestamptz NOT NULL
);
ALTER TABLE public.user_preferences ALTER COLUMN default_reminder_channels SET DEFAULT '{}'::text[];
ALTER TABLE public.user_preferences ALTER COLUMN dnd_enabled SET DEFAULT true;

CREATE FUNCTION public.claim_notification_dispatch(p_user uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE result uuid;
BEGIN
  INSERT INTO crystrack_notifications.dispatch_leases(user_id,token,expires_at)
  VALUES(p_user,gen_random_uuid(),clock_timestamp()+interval '2 minutes')
  ON CONFLICT(user_id) DO UPDATE SET token=excluded.token,expires_at=excluded.expires_at
  WHERE crystrack_notifications.dispatch_leases.expires_at<clock_timestamp()
  RETURNING token INTO result;
  RETURN result;
END $$;
CREATE FUNCTION public.release_notification_dispatch(p_user uuid,p_token uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  DELETE FROM crystrack_notifications.dispatch_leases WHERE user_id=p_user AND token=p_token;
$$;

CREATE FUNCTION public.quiet_claim_reminder(
  p_user uuid,p_lease uuid,p_type text,p_id uuid,p_version integer DEFAULT NULL,p_offset integer DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  prefs public.user_preferences; zone text; n timestamptz:=clock_timestamp(); local_now timestamp;
  category text; v_channels text[]; k text; title text; body text; link text;
  r public.reminder_deliveries; remaining text[]; v_payload jsonb;
  assignment public.assignments; task public.recurring_tasks; lesson public.timetable_entries; goal public.goals;
  state text; diff numeric; quiet_start time:='22:00'; quiet_end time:='07:00'; before_minutes integer; claim jsonb;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM crystrack_notifications.dispatch_leases WHERE user_id=p_user AND token=p_lease AND expires_at>n) THEN RETURN NULL; END IF;
  SELECT * INTO prefs FROM public.user_preferences WHERE user_id=p_user;
  IF coalesce(prefs.reminder_defaults->'notifications'->>'enabled','false')<>'true' THEN RETURN NULL; END IF;
  v_channels:=ARRAY(SELECT DISTINCT c FROM unnest(prefs.default_reminder_channels) c WHERE c IN ('push','telegram'));
  IF cardinality(v_channels)=0 THEN RETURN NULL; END IF;
  category:=CASE p_type WHEN 'class' THEN 'classes' WHEN 'assignment' THEN 'assignments' WHEN 'task' THEN 'tasks' WHEN 'bill' THEN 'bills' WHEN 'goal' THEN 'goals' END;
  IF category IS NULL OR coalesce(prefs.reminder_defaults->'notifications'->>category,CASE WHEN category='goals' THEN 'false' ELSE 'true' END)<>'true' THEN RETURN NULL; END IF;
  SELECT coalesce(scheduling_timezone,timezone,'Africa/Lagos') INTO zone FROM public.profiles WHERE user_id=p_user;
  IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=zone) THEN RETURN NULL; END IF;
  local_now:=n AT TIME ZONE zone;
  IF prefs.dnd_start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN quiet_start:=prefs.dnd_start_time::time; END IF;
  IF prefs.dnd_end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN quiet_end:=prefs.dnd_end_time::time; END IF;
  IF coalesce(prefs.dnd_enabled,true) AND (quiet_start=quiet_end OR
    (quiet_start<quiet_end AND local_now::time>=quiet_start AND local_now::time<quiet_end) OR
    (quiet_start>quiet_end AND (local_now::time>=quiet_start OR local_now::time<quiet_end))) THEN RETURN NULL; END IF;

  IF p_type='bill' THEN
    -- Existing bill claim atomically verifies payment, cancellation and revision.
    IF NOT EXISTS(SELECT 1 FROM public.wealth_bill_occurrences WHERE id=p_id AND user_id=p_user) THEN RETURN NULL; END IF;
    RETURN public.bill_claim_reminder(p_id,p_version);
  ELSIF p_type='assignment' THEN
    SELECT * INTO assignment FROM public.assignments WHERE id=p_id AND user_id=p_user FOR UPDATE;
    IF assignment.id IS NULL OR assignment.status='completed' OR assignment.reminder_version IS DISTINCT FROM p_version OR coalesce(assignment.reminder_config->>'enabled','true')='false' THEN RETURN NULL; END IF;
    SELECT max(value::integer) INTO before_minutes FROM jsonb_array_elements_text(coalesce(assignment.reminder_config->'offsetMinutes','[1440]'));
    IF p_offset IS DISTINCT FROM before_minutes THEN RETURN NULL; END IF;
    diff:=extract(epoch FROM(assignment.deadline-n))/60;
    -- Advance reminders delayed by quiet hours may still send before the deadline.
    IF NOT ((p_offset>0 AND diff>0 AND diff<=p_offset) OR (p_offset=0 AND diff<=0 AND diff> -5)) THEN RETURN NULL; END IF;
    k:='assignment:'||p_id||':v'||p_version||':quiet';
    IF EXISTS(SELECT 1 FROM public.reminder_deliveries WHERE user_id=p_user AND entity_id=p_id AND entity_type='assignment' AND delivery_key LIKE 'assignment:'||p_id||':v'||p_version||':offset:%' AND cardinality(sent_channels)>0) THEN RETURN NULL; END IF;
    title:=assignment.title; body:='An assignment deadline is coming up.'; link:='/assignments';
  ELSIF p_type='task' THEN
    SELECT * INTO task FROM public.recurring_tasks WHERE id=p_id AND user_id=p_user FOR UPDATE;
    IF task.id IS NULL OR NOT task.active OR task.archived_at IS NOT NULL OR task.preferred_time IS NULL OR coalesce(task.reminder_config->>'enabled','false')<>'true' THEN RETURN NULL; END IF;
    IF NOT EXISTS(SELECT 1 FROM public.task_schedules WHERE task_id=p_id AND weekday=extract(dow FROM local_now)) THEN RETURN NULL; END IF;
    SELECT status::text INTO state FROM public.daily_routine_records WHERE user_id=p_user AND routine_key=p_id AND day_key=local_now::date;
    IF state IS NULL THEN SELECT status::text INTO state FROM public.task_occurrences WHERE task_id=p_id AND (date AT TIME ZONE 'UTC')::date=local_now::date LIMIT 1; END IF;
    IF state IN ('completed','skipped','missed','cancelled') THEN RETURN NULL; END IF;
    before_minutes:=least(180,greatest(0,coalesce((task.reminder_config->>'beforeMinutes')::integer,15)));
    diff:=extract(epoch FROM(task.preferred_time::time-local_now::time))/60;
    IF diff<0 OR diff>before_minutes THEN RETURN NULL; END IF;
    k:='task:'||p_id||':'||local_now::date||':quiet'; title:=task.title;
    body:='Your planned time is '||left(task.preferred_time::text,5)||'.'; link:='/tasks';
  ELSIF p_type='class' THEN
    SELECT * INTO lesson FROM public.timetable_entries WHERE id=p_id AND user_id=p_user FOR UPDATE;
    IF lesson.id IS NULL OR lesson.weekday<>extract(dow FROM local_now) THEN RETURN NULL; END IF;
    diff:=extract(epoch FROM(lesson.start_time-local_now::time))/60;
    IF diff<=0 OR diff>30 THEN RETURN NULL; END IF;
    IF EXISTS(SELECT 1 FROM public.class_attendance WHERE user_id=p_user AND timetable_id=p_id AND day=local_now::date AND attended=true) THEN RETURN NULL; END IF;
    SELECT code INTO title FROM public.courses WHERE id=lesson.course_id AND user_id=p_user;
    IF title IS NULL THEN RETURN NULL; END IF;
    k:='class:'||p_id||':'||local_now::date||':'||lesson.start_time;
    body:='Starts at '||left(lesson.start_time::text,5)||CASE WHEN coalesce(lesson.venue,'')<>'' THEN ' · '||lesson.venue ELSE '' END||'.'; link:='/calendar';
  ELSIF p_type='goal' THEN
    SELECT * INTO goal FROM public.goals WHERE id=p_id AND user_id=p_user FOR UPDATE;
    IF goal.id IS NULL OR goal.status<>'active' OR goal.deadline IS NULL OR coalesce(goal.deadline_reminder_config->>'enabled','false')<>'true' THEN RETURN NULL; END IF;
    SELECT max(value::integer) INTO before_minutes FROM jsonb_array_elements_text(coalesce(goal.deadline_reminder_config->'offsetMinutes','[1440]'));
    diff:=extract(epoch FROM(goal.deadline-n))/60;
    IF before_minutes IS NULL OR diff<=0 OR diff>before_minutes THEN RETURN NULL; END IF;
    k:='goal:'||p_id||':'||goal.deadline||':quiet'; title:=goal.title; body:='Your goal deadline is coming up.'; link:='/goals';
  ELSE RETURN NULL;
  END IF;
  v_payload:=jsonb_build_object('title',title,'body',body,'url',link,'tag',k);
  SELECT * INTO r FROM public.reminder_deliveries WHERE delivery_key=k FOR UPDATE;
  IF r.id IS NOT NULL THEN
    remaining:=ARRAY(SELECT unnest(v_channels) EXCEPT SELECT unnest(r.sent_channels));
    IF r.status='sent' OR cardinality(remaining)=0 OR r.attempt_count>=3 OR (r.status='processing' AND r.updated_at>n-interval '5 minutes') OR r.updated_at>n-interval '45 seconds' THEN RETURN NULL; END IF;
    UPDATE public.reminder_deliveries SET status='processing',attempt_count=attempt_count+1,channels=v_channels,failed_channels='{}',last_error=NULL,payload=v_payload WHERE id=r.id RETURNING * INTO r;
  ELSE
    remaining:=v_channels;
    INSERT INTO public.reminder_deliveries(user_id,entity_type,entity_id,delivery_key,scheduled_for,channels,payload)
    VALUES(p_user,p_type,p_id,k,n,v_channels,v_payload) RETURNING * INTO r;
  END IF;
  RETURN jsonb_build_object('id',r.id,'priorSent',r.sent_channels,'channelsToAttempt',remaining,'payload',v_payload,'userId',p_user,'deliveryKey',k,'entityType',p_type);
END $$;

CREATE FUNCTION public.quiet_finish_reminder(p_user uuid,p_lease uuid,p_delivery uuid,p_sent text[],p_failed text[],p_error text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM crystrack_notifications.dispatch_leases WHERE user_id=p_user AND token=p_lease) THEN RETURN; END IF;
  IF EXISTS(SELECT 1 FROM public.reminder_deliveries WHERE id=p_delivery AND user_id=p_user AND entity_type='bill') THEN
    PERFORM public.bill_finish_delivery(p_delivery,p_sent,p_failed,p_error);
    RETURN;
  END IF;
  UPDATE public.reminder_deliveries SET sent_channels=p_sent,failed_channels=p_failed,
    status=CASE WHEN cardinality(p_failed)=0 THEN 'sent' WHEN cardinality(p_sent)>0 THEN 'partial' ELSE 'failed' END,
    last_error=left(p_error,1000)
  WHERE id=p_delivery AND user_id=p_user;
END $$;
REVOKE ALL ON FUNCTION public.claim_notification_dispatch(uuid),public.release_notification_dispatch(uuid,uuid),public.quiet_claim_reminder(uuid,uuid,text,uuid,integer,integer),public.quiet_finish_reminder(uuid,uuid,uuid,text[],text[],text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.claim_notification_dispatch(uuid),public.release_notification_dispatch(uuid,uuid),public.quiet_claim_reminder(uuid,uuid,text,uuid,integer,integer),public.quiet_finish_reminder(uuid,uuid,uuid,text[],text[],text) TO service_role;
COMMIT;
