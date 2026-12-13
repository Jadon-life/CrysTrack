-- WhatsApp digest v1 (feat/whatsapp-v1, 2026-12-13).
-- FILE ONLY: not applied to any hosted database. Apply through the approved
-- migration gate (#76/#55/#18/#60) after 0026/0027/0028.
-- Additive only. Stores the DIGEST (announcements with short original
-- quotes, topics, material pointers) — never the raw chat export, and
-- never media files. Heavy materials stay in NotebookLM/Drive.
BEGIN;

CREATE TABLE public.whatsapp_digests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  group_name text CHECK (group_name IS NULL OR length(group_name) <= 200),
  source_file_name text CHECK (source_file_name IS NULL OR length(source_file_name) <= 255),
  message_count integer NOT NULL DEFAULT 0 CHECK (message_count >= 0),
  urgent_count integer NOT NULL DEFAULT 0 CHECK (urgent_count >= 0),
  announcement_count integer NOT NULL DEFAULT 0 CHECK (announcement_count >= 0),
  digest jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX whatsapp_digests_user_idx
  ON public.whatsapp_digests(user_id, created_at DESC);

ALTER TABLE public.whatsapp_digests ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can only access their own whatsapp digests"
  ON public.whatsapp_digests FOR ALL
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

COMMIT;
