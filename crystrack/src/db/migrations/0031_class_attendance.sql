-- Local candidate. Apply through the reviewed migration gate before enabling hosted attendance.
ALTER TYPE public.activity_type ADD VALUE IF NOT EXISTS 'class_attendance';

BEGIN;

CREATE TABLE public.class_attendance (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  day date NOT NULL,
  timetable_id uuid NOT NULL,
  attended boolean NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, day, timetable_id)
);
ALTER TABLE public.class_attendance ENABLE ROW LEVEL SECURITY;
CREATE POLICY class_attendance_owner_read ON public.class_attendance
  FOR SELECT TO authenticated USING (auth.uid() = user_id);
REVOKE ALL ON public.class_attendance FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.class_attendance TO authenticated;

CREATE POLICY class_attendance_history_insert ON public.activity_events AS RESTRICTIVE
  FOR INSERT TO authenticated WITH CHECK (type <> 'class_attendance' AND entity_type <> 'attendance');
CREATE POLICY class_attendance_history_update ON public.activity_events AS RESTRICTIVE
  FOR UPDATE TO authenticated USING (type <> 'class_attendance' AND entity_type <> 'attendance')
  WITH CHECK (type <> 'class_attendance' AND entity_type <> 'attendance');
CREATE POLICY class_attendance_history_delete ON public.activity_events AS RESTRICTIVE
  FOR DELETE TO authenticated USING (type <> 'class_attendance' AND entity_type <> 'attendance');

CREATE SCHEMA crystrack_attendance;
REVOKE ALL ON SCHEMA crystrack_attendance FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE crystrack_attendance.receipts (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  input jsonb NOT NULL,
  result jsonb NOT NULL,
  PRIMARY KEY (user_id, request_id)
);

CREATE FUNCTION public.set_class_attendance(
  p_day date, p_timetable_id uuid, p_attended boolean, p_revision integer, p_request_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  owner_id uuid := auth.uid();
  request jsonb;
  previous crystrack_attendance.receipts;
  entry public.class_attendance;
  course_code text;
  zone text;
  result jsonb;
BEGIN
  IF owner_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;
  IF p_day IS NULL OR NOT pg_catalog.isfinite(p_day) OR p_timetable_id IS NULL
    OR p_attended IS NULL OR p_revision IS NULL OR p_revision < 0 OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'Invalid attendance request' USING ERRCODE = '22023';
  END IF;

  request := jsonb_build_array(p_day, p_timetable_id, p_attended, p_revision);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('class-attendance:' || owner_id::text, 0));
  SELECT * INTO previous FROM crystrack_attendance.receipts
    WHERE user_id = owner_id AND request_id = p_request_id;
  IF FOUND THEN
    IF previous.input <> request THEN
      RAISE EXCEPTION 'Attendance request already used' USING ERRCODE = 'PT409';
    END IF;
    RETURN previous.result;
  END IF;

  SELECT c.code INTO course_code
  FROM public.timetable_entries t JOIN public.courses c ON c.id = t.course_id AND c.user_id = t.user_id
  WHERE t.id = p_timetable_id AND t.user_id = owner_id AND t.weekday = extract(dow FROM p_day)
  FOR KEY SHARE OF t, c;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Class is unavailable for that day' USING ERRCODE = 'PT404';
  END IF;
  zone := crystrack_daily.zone_for(owner_id, p_day);
  IF zone IS NULL AND NOT EXISTS (SELECT 1 FROM public.daily_tracking_states WHERE user_id = owner_id) THEN
    SELECT coalesce(scheduling_timezone, timezone, 'UTC') INTO zone FROM public.profiles WHERE user_id = owner_id;
    zone := coalesce(zone, 'UTC');
  END IF;
  IF zone IS NULL OR NOT crystrack_daily.zone_valid(zone) THEN
    RAISE EXCEPTION 'Attendance day has no verified scheduling timezone' USING ERRCODE = '22023';
  END IF;
  IF p_day > (clock_timestamp() AT TIME ZONE zone)::date THEN
    RAISE EXCEPTION 'Attendance cannot be marked before the class day' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO entry FROM public.class_attendance
    WHERE user_id = owner_id AND day = p_day AND timetable_id = p_timetable_id;
  IF coalesce(entry.attended, false) IS DISTINCT FROM p_attended THEN
    IF coalesce(entry.revision, 0) <> p_revision THEN
      RAISE EXCEPTION 'Attendance changed on another device. Refresh and try again.' USING ERRCODE = 'PT409';
    END IF;
    INSERT INTO public.class_attendance(user_id, day, timetable_id, attended, revision)
    VALUES (owner_id, p_day, p_timetable_id, p_attended, p_revision + 1)
    ON CONFLICT (user_id, day, timetable_id) DO UPDATE
      SET attended = excluded.attended, revision = excluded.revision, updated_at = now()
    RETURNING * INTO entry;

    INSERT INTO public.activity_events(user_id, type, entity_type, entity_id, metadata_json)
    VALUES (owner_id, 'class_attendance', 'attendance', p_timetable_id,
      jsonb_build_object('title', (CASE WHEN p_attended THEN 'Attended ' ELSE 'Attendance removed: ' END) || course_code,
        'date', p_day, 'status', CASE WHEN p_attended THEN 'attended' ELSE 'undone' END, 'revision', entry.revision));
  END IF;

  result := jsonb_build_object('timetable_id', p_timetable_id, 'attended', p_attended, 'revision', coalesce(entry.revision, 0));
  INSERT INTO crystrack_attendance.receipts VALUES (owner_id, p_request_id, request, result);
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.set_class_attendance(date, uuid, boolean, integer, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_class_attendance(date, uuid, boolean, integer, uuid) TO authenticated;

COMMIT;
