-- Dump brain v1 (feat/dump-brain-v1). FILE ONLY: not applied to any hosted
-- database. Apply through the normal approved migration gate (#76/#55/#18/#60)
-- before the /api/dumps routes can work in production.
-- Raw dump text is saved first; proposals never overwrite it. Dates carry a
-- certainty because Nigerian schedules can be impromptu/unknown: a tentative
-- or unknown date must never be treated as a firm deadline.
BEGIN;

CREATE TABLE public.dumps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  raw_text text NOT NULL CHECK (length(trim(raw_text)) BETWEEN 1 AND 10000),
  source text NOT NULL DEFAULT 'manual_dump' CHECK (source IN ('manual_dump','whatsapp_export','share','voice')),
  idempotency_key uuid,
  status text NOT NULL DEFAULT 'sorted' CHECK (status IN ('received','sorted','reviewed')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX dumps_user_idempotency_idx
  ON public.dumps(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX dumps_user_created_idx ON public.dumps(user_id, created_at DESC);

CREATE TABLE public.dump_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dump_id uuid NOT NULL REFERENCES public.dumps(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  position integer NOT NULL CHECK (position >= 0),
  raw_segment text NOT NULL,
  proposed_type text NOT NULL CHECK (proposed_type IN ('task','assignment','expense','income','goal','note')),
  final_type text CHECK (final_type IN ('task','assignment','expense','income','goal','note')),
  title text NOT NULL,
  amount numeric(14,2) CHECK (amount IS NULL OR amount > 0),
  currency text CHECK (currency IS NULL OR currency IN ('NGN','USD','GBP','EUR')),
  course_code text,
  event_date date,
  date_certainty text NOT NULL DEFAULT 'unknown' CHECK (date_certainty IN ('confirmed','tentative','unknown')),
  confidence numeric(4,3) NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  extracted jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','needs_review','confirmed','dismissed')),
  created_record_type text,
  created_record_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  UNIQUE (dump_id, position)
);
CREATE INDEX dump_items_user_status_idx ON public.dump_items(user_id, status, created_at DESC);

-- Every correction is training data for the sorter (premium intelligence
-- later); corrections are append-only from the API's point of view.
CREATE TABLE public.dump_corrections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dump_item_id uuid NOT NULL REFERENCES public.dump_items(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  proposed_type text NOT NULL,
  corrected_type text NOT NULL,
  proposed jsonb NOT NULL DEFAULT '{}'::jsonb,
  corrected jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dump_corrections_user_idx ON public.dump_corrections(user_id, created_at DESC);

ALTER TABLE public.dumps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dump_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dump_corrections ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can only access their own dumps"
  ON public.dumps FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can only access their own dump items"
  ON public.dump_items FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can only access their own dump corrections"
  ON public.dump_corrections FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

COMMIT;
