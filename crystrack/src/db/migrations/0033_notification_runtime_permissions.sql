-- Narrow server-only read access required to suppress completed reminders.
-- Protect historical repair snapshots without deleting or modifying their rows.
BEGIN;

GRANT SELECT (user_id, routine_key, day_key, status)
  ON TABLE public.daily_routine_records TO service_role;

GRANT SELECT (user_id, day, timetable_id, attended)
  ON TABLE public.class_attendance TO service_role;

REVOKE ALL PRIVILEGES ON TABLE public.repair_backup_task_occurrences_20260818
  FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON TABLE public.repair_backup_task_schedules_20260818
  FROM PUBLIC, anon, authenticated;

ALTER TABLE public.repair_backup_task_occurrences_20260818 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.repair_backup_task_schedules_20260818 ENABLE ROW LEVEL SECURITY;

COMMIT;
