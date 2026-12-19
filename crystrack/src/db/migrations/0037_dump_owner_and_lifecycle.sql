-- Candidate only. Foreign-owner legacy references block validation for review.
BEGIN;

ALTER TABLE public.dumps ADD CONSTRAINT dumps_id_owner_key UNIQUE (id, user_id);
ALTER TABLE public.dump_items ADD CONSTRAINT dump_items_id_owner_key UNIQUE (id, user_id);
CREATE INDEX dump_corrections_item_owner_idx ON public.dump_corrections(dump_item_id, user_id);

ALTER TABLE public.dump_items ADD CONSTRAINT dump_items_owned_dump
  FOREIGN KEY (dump_id, user_id) REFERENCES public.dumps(id, user_id) ON DELETE CASCADE;
ALTER TABLE public.dump_corrections ADD CONSTRAINT dump_corrections_owned_item
  FOREIGN KEY (dump_item_id, user_id) REFERENCES public.dump_items(id, user_id) ON DELETE CASCADE;
ALTER TABLE public.dump_shadow_scores ADD CONSTRAINT dump_shadow_scores_owned_item
  FOREIGN KEY (dump_item_id, user_id) REFERENCES public.dump_items(id, user_id) ON DELETE CASCADE;
ALTER TABLE crystrack_dump_filing.receipts ADD CONSTRAINT dump_receipts_owned_item
  FOREIGN KEY (item_id, user_id) REFERENCES public.dump_items(id, user_id) ON DELETE CASCADE;
ALTER TABLE public.dump_items DROP CONSTRAINT dump_items_dump_id_fkey;
ALTER TABLE public.dump_corrections DROP CONSTRAINT dump_corrections_dump_item_id_fkey;
ALTER TABLE public.dump_shadow_scores DROP CONSTRAINT dump_shadow_scores_dump_item_id_fkey;
ALTER TABLE crystrack_dump_filing.receipts DROP CONSTRAINT receipts_item_id_fkey;

-- Historical rows are preserved. They are normalized when read by the app,
-- and every subsequent insert or update must use the approved baseline.
ALTER TABLE public.dump_model_state ADD CONSTRAINT dump_model_approved_live
  CHECK (live_version = 'live-baseline-2026-12') NOT VALID;

-- The existing capture RPC derives its owner from auth.uid(), assigns every
-- card's owner and parent itself, and admits pending states only.
ALTER FUNCTION public.dump_capture_submit(uuid,text,text,timestamptz,text,jsonb) SECURITY DEFINER;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.dumps, public.dump_items, public.dump_corrections
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.dump_items_cancel(p_ids uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  owner_id uuid := auth.uid();
  locked_id uuid;
  owned_count integer := 0;
BEGIN
  IF owner_id IS NULL THEN RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501'; END IF;
  IF p_ids IS NULL OR cardinality(p_ids) NOT BETWEEN 1 AND 500 OR array_position(p_ids, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'Invalid cancellation' USING ERRCODE = '22023';
  END IF;
  FOR locked_id IN SELECT id FROM public.dump_items WHERE user_id = owner_id AND id = ANY(p_ids)
    ORDER BY id FOR UPDATE
  LOOP
    owned_count := owned_count + 1;
  END LOOP;
  IF owned_count <> (SELECT count(DISTINCT id) FROM unnest(p_ids) id) THEN
    RAISE EXCEPTION 'Item not found' USING ERRCODE = 'PT404';
  END IF;
  IF EXISTS (SELECT 1 FROM public.dump_items WHERE user_id = owner_id AND id = ANY(p_ids) AND status = 'confirmed') THEN
    RAISE EXCEPTION 'An item has already been filed' USING ERRCODE = 'PT409';
  END IF;
  UPDATE public.dump_items SET status = 'dismissed', reviewed_at = now()
    WHERE user_id = owner_id AND id = ANY(p_ids) AND status IN ('proposed','needs_review');
END;
$$;
REVOKE ALL ON FUNCTION public.dump_items_cancel(uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dump_items_cancel(uuid[]) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
