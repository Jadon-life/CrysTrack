-- Courses, timetable and material pointers (feat/dump-brain-v1, 2026-12-13).
-- FILE ONLY: not applied to any hosted database. Apply through the approved
-- migration gate (#76/#55/#18/#60) after 0026/0027.
-- Material pointers only: CrysTrack indexes where material lives (link,
-- NotebookLM, drive); heavy files stay in NotebookLM/drive, never here.
-- Also widens dump_items types for bill/budget/expected/debt dumps.
BEGIN;

ALTER TABLE public.dump_items DROP CONSTRAINT IF EXISTS dump_items_proposed_type_check;
ALTER TABLE public.dump_items ADD CONSTRAINT dump_items_proposed_type_check
  CHECK (proposed_type IN ('task','assignment','expense','income','goal','note','bill','budget','expected','debt'));
ALTER TABLE public.dump_items DROP CONSTRAINT IF EXISTS dump_items_final_type_check;
ALTER TABLE public.dump_items ADD CONSTRAINT dump_items_final_type_check
  CHECK (final_type IN ('task','assignment','expense','income','goal','note','bill','budget','expected','debt'));

CREATE TABLE public.courses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  code text NOT NULL CHECK (length(trim(code)) BETWEEN 2 AND 20),
  title text NOT NULL DEFAULT '' CHECK (length(title) <= 200),
  lecturer text CHECK (lecturer IS NULL OR length(lecturer) <= 200),
  units numeric(4,1) CHECK (units IS NULL OR units > 0),
  semester text CHECK (semester IS NULL OR length(semester) <= 50),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, code)
);
CREATE INDEX courses_user_idx ON public.courses(user_id, code);

CREATE TABLE public.timetable_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  course_id uuid NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  weekday integer NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_time time NOT NULL,
  end_time time CHECK (end_time IS NULL OR end_time > start_time),
  venue text CHECK (venue IS NULL OR length(venue) <= 200),
  kind text NOT NULL DEFAULT 'lecture' CHECK (kind IN ('lecture','tutorial','practical','other')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX timetable_user_weekday_idx ON public.timetable_entries(user_id, weekday, start_time);

CREATE TABLE public.material_pointers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  course_id uuid REFERENCES public.courses(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 255),
  kind text NOT NULL DEFAULT 'link' CHECK (kind IN ('slide','pdf','link','notebooklm','drive','other')),
  url text CHECK (url IS NULL OR length(url) <= 2000),
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX material_pointers_user_course_idx ON public.material_pointers(user_id, course_id, created_at DESC);

ALTER TABLE public.courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.timetable_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.material_pointers ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can only access their own courses"
  ON public.courses FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can only access their own timetable"
  ON public.timetable_entries FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can only access their own material pointers"
  ON public.material_pointers FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

COMMIT;
