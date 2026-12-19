-- The capture and its review cards must commit together. This RPC never files a record.
BEGIN;

ALTER TABLE public.dumps ADD COLUMN captured_at timestamptz, ADD COLUMN capture_timezone text;

CREATE FUNCTION public.dump_capture_submit(
  p_request_id uuid, p_text text, p_source text, p_captured_at timestamptz,
  p_timezone text, p_proposals jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  owner_id uuid := auth.uid();
  captured public.dumps;
  items jsonb;
  is_replay boolean := false;
BEGIN
  IF owner_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;
  IF p_text IS NULL OR length(btrim(p_text)) NOT BETWEEN 1 AND 10000
    OR p_source IS NULL OR p_source NOT IN ('manual_dump', 'whatsapp_export', 'share', 'voice')
    OR (p_captured_at IS NOT NULL AND (NOT isfinite(p_captured_at) OR p_captured_at > now() + interval '5 minutes'))
    OR length(p_timezone) > 100 OR jsonb_typeof(p_proposals) IS DISTINCT FROM 'array'
    OR octet_length(p_proposals::text) > 4000000 THEN
    RAISE EXCEPTION 'Invalid Dump capture' USING ERRCODE = '22023';
  END IF;

  IF p_request_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('crystrack-dump-capture:' || owner_id::text || ':' || p_request_id::text, 0));
    SELECT * INTO captured FROM public.dumps WHERE user_id = owner_id AND idempotency_key = p_request_id;
    IF FOUND THEN
      IF captured.raw_text IS DISTINCT FROM p_text OR captured.source IS DISTINCT FROM p_source
        OR (captured.captured_at IS NOT NULL AND captured.captured_at IS DISTINCT FROM p_captured_at)
        OR (captured.capture_timezone IS NOT NULL AND captured.capture_timezone IS DISTINCT FROM p_timezone) THEN
        RAISE EXCEPTION 'Dump capture changed' USING ERRCODE = 'PT409';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.dump_items WHERE user_id = owner_id AND dump_id = captured.id) THEN
        RAISE EXCEPTION 'Previous capture has no review cards' USING ERRCODE = 'PT409';
      END IF;
      is_replay := true;
    END IF;
  END IF;

  IF NOT is_replay THEN
    IF jsonb_array_length(p_proposals) NOT BETWEEN 1 AND 5000 THEN
      RAISE EXCEPTION 'Invalid Dump review cards' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.dumps(user_id, raw_text, source, idempotency_key, captured_at, capture_timezone)
      VALUES (owner_id, p_text, p_source, p_request_id, p_captured_at, p_timezone) RETURNING * INTO captured;

    INSERT INTO public.dump_items(dump_id, user_id, position, raw_segment, proposed_type, title,
      amount, currency, course_code, event_date, date_certainty, confidence, reasons, extracted, status)
      SELECT captured.id, owner_id, p.position, p.raw_segment, p.proposed_type, p.title,
        p.amount, p.currency, p.course_code, p.event_date, p.date_certainty, p.confidence, p.reasons, p.extracted,
        CASE WHEN p.status = 'needs_review' THEN 'needs_review' ELSE 'proposed' END
      FROM jsonb_to_recordset(p_proposals) AS p(position integer, raw_segment text, proposed_type text, title text,
        amount numeric, currency text, course_code text, event_date date, date_certainty text, confidence numeric,
        reasons jsonb, extracted jsonb, status text);
  END IF;

  SELECT coalesce(jsonb_agg(to_jsonb(i) ORDER BY i.position), '[]'::jsonb) INTO items
    FROM public.dump_items i WHERE i.user_id = owner_id AND i.dump_id = captured.id AND i.status IN ('proposed', 'needs_review');
  RETURN jsonb_build_object('dump', to_jsonb(captured), 'items', items, 'replayed', is_replay);
END;
$$;

REVOKE ALL ON FUNCTION public.dump_capture_submit(uuid, text, text, timestamptz, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dump_capture_submit(uuid, text, text, timestamptz, text, jsonb) TO authenticated;
NOTIFY pgrst, 'reload schema';

COMMIT;
