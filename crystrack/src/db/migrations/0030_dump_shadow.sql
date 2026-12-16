-- Automatic shadow comparison + auto-promotion (Emmanuel, 2026-12-16).
-- FILE ONLY in the prototype: not applied to any hosted database. Apply
-- through the approved migration gate before enabling in production.
-- Every dump is sorted by live + shadow models; the user's confirm/
-- correction is ground truth; decision checked after every scored dump
-- (see src/lib/dump-shadow.ts for the exact rule). Strictly personal:
-- state and scores are per user_id, RLS owner-only, never pooled.
BEGIN;

CREATE TABLE public.dump_model_state (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  live_version text NOT NULL,
  shadow_version text,
  status text NOT NULL DEFAULT 'shadowing'
    CHECK (status IN ('shadowing','promoted','discarded','idle')),
  started_at timestamptz,
  scored integer NOT NULL DEFAULT 0 CHECK (scored >= 0),
  live_fully_correct integer NOT NULL DEFAULT 0 CHECK (live_fully_correct >= 0),
  shadow_fully_correct integer NOT NULL DEFAULT 0 CHECK (shadow_fully_correct >= 0),
  live_type_correct integer NOT NULL DEFAULT 0 CHECK (live_type_correct >= 0),
  shadow_type_correct integer NOT NULL DEFAULT 0 CHECK (shadow_type_correct >= 0),
  history jsonb NOT NULL DEFAULT '[]'::jsonb,
  decided_at timestamptz,
  decision_reason text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.dump_shadow_scores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dump_item_id uuid NOT NULL UNIQUE REFERENCES public.dump_items(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  live_version text NOT NULL,
  shadow_version text NOT NULL,
  live_proposal jsonb NOT NULL DEFAULT '{}'::jsonb,
  shadow_proposal jsonb NOT NULL DEFAULT '{}'::jsonb,
  truth jsonb NOT NULL DEFAULT '{}'::jsonb,
  live_type_correct boolean NOT NULL,
  shadow_type_correct boolean NOT NULL,
  live_fully_correct boolean NOT NULL,
  shadow_fully_correct boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dump_shadow_scores_user_idx
  ON public.dump_shadow_scores(user_id, created_at DESC);

ALTER TABLE public.dump_model_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dump_shadow_scores ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can only access their own dump model state"
  ON public.dump_model_state FOR ALL
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can only access their own dump shadow scores"
  ON public.dump_shadow_scores FOR ALL
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

COMMIT;
