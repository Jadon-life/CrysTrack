-- Notes home for dump notes (feat/dump-brain-v1). FILE ONLY: not applied to
-- any hosted database. Apply through the approved migration gate
-- (#76/#55/#18/#60) together with 0026 before note dumps can file in prod.
-- Chosen over daily_notes append: daily_notes is one journal body per day;
-- dump notes are standalone, searchable items with optional course code.
BEGIN;

CREATE TABLE public.notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 255),
  body text NOT NULL DEFAULT '',
  course_code text,
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','dump','whatsapp_export','share')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notes_user_created_idx ON public.notes(user_id, created_at DESC);
CREATE INDEX notes_user_search_idx ON public.notes USING gin (to_tsvector('english', title || ' ' || body));

ALTER TABLE public.notes ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can only access their own notes"
  ON public.notes FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

COMMIT;
