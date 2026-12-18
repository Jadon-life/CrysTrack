-- Keep the original export RPC available to the pinned recovery application.
BEGIN;

CREATE FUNCTION crystrack_dump_filing.export_datasets(p_owner uuid, p_dump boolean, p_wealth boolean)
RETURNS TABLE(name text, projection text)
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT dataset, query FROM (VALUES
    ('dumps', p_dump, 'SELECT id,user_id,raw_text,source,idempotency_key,status,created_at,captured_at,capture_timezone,verified_proposals
      FROM public.dumps WHERE user_id=$1 ORDER BY id'),
    ('dump_items', p_dump, 'SELECT i.id,i.user_id,i.dump_id,i.position,i.raw_segment,i.title,i.proposed_type,i.final_type,i.status,
      i.amount::text,i.currency,i.course_code,i.event_date,i.date_certainty,i.confidence::text,i.created_at,i.reviewed_at,i.created_record_type
      FROM public.dump_items i JOIN public.dumps d ON (d.id,d.user_id)=(i.dump_id,i.user_id)
      WHERE i.user_id=$1 ORDER BY i.id'),
    ('dump_corrections', p_dump, 'SELECT c.id,c.user_id,c.dump_item_id,c.proposed_type,c.corrected_type,c.created_at,
      c.proposed->>''title'' AS proposed_title,c.proposed->>''amount'' AS proposed_amount,c.proposed->>''eventDate'' AS proposed_date,
      c.corrected->>''title'' AS corrected_title,c.corrected->>''amount'' AS corrected_amount,c.corrected->>''eventDate'' AS corrected_date
      FROM public.dump_corrections c JOIN public.dump_items i ON (i.id,i.user_id)=(c.dump_item_id,c.user_id)
      WHERE c.user_id=$1 ORDER BY c.id'),
    ('dump_legacy_reviews', p_dump, 'SELECT r.user_id,r.item_id,r.reviewed_at,
      r.original_proposal->>''title'' AS title,r.original_proposal->>''proposed_type'' AS proposed_type,
      r.original_proposal->>''amount'' AS amount,r.original_proposal->>''event_date'' AS event_date,
      r.original_proposal->>''date_certainty'' AS date_certainty
      FROM crystrack_dump_filing.legacy_reviews r WHERE r.user_id=$1 ORDER BY r.item_id'),
    ('dump_filing_receipts', p_dump, 'SELECT r.user_id,r.item_id,r.transition
      FROM crystrack_dump_filing.receipts r JOIN public.dump_items i ON (i.id,i.user_id)=(r.item_id,r.user_id)
      WHERE r.user_id=$1 ORDER BY r.item_id,r.transition'),
    ('finance_entry_receipts', p_wealth, 'SELECT r.user_id,r.request_id,e.id AS record_id
      FROM crystrack_finance_write.receipts r LEFT JOIN public.money_entries e ON e.id=r.request_id AND e.user_id=r.user_id
      WHERE r.user_id=$1 ORDER BY r.request_id'),
    ('wealth_commitment_receipts', p_wealth, 'SELECT r.user_id,r.request_id,r.operation,r.record_id
      FROM crystrack_finance_write.commitment_receipts r WHERE r.user_id=$1 ORDER BY r.request_id')
  ) AS datasets(dataset, included, query) WHERE p_owner IS NOT NULL AND included;
$$;
REVOKE ALL ON FUNCTION crystrack_dump_filing.export_datasets(uuid,boolean,boolean) FROM PUBLIC,anon,authenticated,service_role;

-- Privileged access is limited to these fixed projections. The existing
-- datasets still run as the caller through the original invoker function.
CREATE FUNCTION public.account_export_extension_v2(p_dump boolean,p_wealth boolean,p_counts_only boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' SET timezone='UTC' AS $$
DECLARE
  owner_id uuid := auth.uid();
  snapshot jsonb := '{"counts":{},"data":{}}';
  spec record;
  dataset jsonb;
  row_count bigint;
  byte_count bigint;
  total_rows bigint := 0;
  total_bytes bigint := 0;
BEGIN
  IF owner_id IS NULL OR auth.role() IS DISTINCT FROM 'authenticated' THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE='42501';
  END IF;
  IF p_dump IS NULL OR p_wealth IS NULL OR p_counts_only IS NULL THEN
    RAISE EXCEPTION 'Choose export categories' USING ERRCODE='22023';
  END IF;
  FOR spec IN SELECT * FROM crystrack_dump_filing.export_datasets(owner_id,p_dump,p_wealth)
  LOOP
    EXECUTE 'SELECT count(*),coalesce(sum(octet_length(to_jsonb(x)::text)),0) FROM ('
      || spec.projection || ' LIMIT 10001)x' INTO row_count,byte_count USING owner_id;
    total_rows := total_rows + row_count;
    total_bytes := total_bytes + byte_count;
    IF row_count>10000 OR total_rows>25000 OR total_bytes>8388608 THEN
      RAISE EXCEPTION 'Export scope too large; choose fewer categories' USING ERRCODE='54000';
    END IF;
    snapshot := jsonb_set(snapshot,ARRAY['counts',spec.name],jsonb_build_object('rows',row_count,'projectedBytes',byte_count));
    IF NOT p_counts_only THEN
      EXECUTE 'SELECT coalesce(jsonb_agg(to_jsonb(x)),''[]''::jsonb) FROM (' || spec.projection || ')x'
        INTO dataset USING owner_id;
      IF jsonb_array_length(dataset)<>row_count THEN
        RAISE EXCEPTION 'Incomplete export' USING ERRCODE='23514';
      END IF;
      snapshot := jsonb_set(snapshot,ARRAY['data',spec.name],dataset);
    END IF;
  END LOOP;
  RETURN snapshot;
END;
$$;
REVOKE ALL ON FUNCTION public.account_export_extension_v2(boolean,boolean,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.account_export_extension_v2(boolean,boolean,boolean) TO authenticated;

CREATE FUNCTION public.account_export_snapshot_v2(p_categories text[],p_counts_only boolean DEFAULT false,p_ai_revision integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' SET timezone='UTC' AS $$
DECLARE
  owner_id uuid := auth.uid();
  base_categories text[];
  snapshot jsonb;
  extras jsonb;
  counts jsonb;
  zone text;
  total_rows bigint;
  total_bytes bigint;
BEGIN
  IF owner_id IS NULL OR auth.role() IS DISTINCT FROM 'authenticated' THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE='42501';
  END IF;
  IF p_counts_only IS NULL OR p_categories IS NULL OR cardinality(p_categories) NOT BETWEEN 1 AND 8
    OR (SELECT count(DISTINCT value) FROM unnest(p_categories) AS value) <> cardinality(p_categories)
    OR EXISTS(SELECT 1 FROM unnest(p_categories) AS value
      WHERE value NOT IN ('tasks','assignments','goals','wealth','settings','history','ai','dump'))
    OR (NOT ('ai'=ANY(p_categories)) AND p_ai_revision IS NOT NULL)
  THEN
    RAISE EXCEPTION 'Choose export categories' USING ERRCODE='22023';
  END IF;

  base_categories := array_remove(p_categories,'dump');
  IF cardinality(base_categories)>0 THEN
    snapshot := public.account_export_snapshot_v1(base_categories,p_counts_only,p_ai_revision);
  ELSE
    SELECT coalesce((SELECT scheduling_timezone FROM public.daily_tracking_states WHERE user_id=owner_id),
      (SELECT coalesce(scheduling_timezone,timezone) FROM public.profiles WHERE user_id=owner_id)) INTO zone;
    IF zone IS NOT NULL AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=zone) THEN
      RAISE EXCEPTION 'Timezone requires review' USING ERRCODE='23514';
    END IF;
    snapshot := jsonb_build_object('owner',owner_id,'snapshotAt',statement_timestamp(),'savedTimezone',zone,
      'counts','{}'::jsonb,'data','{}'::jsonb,'aiRevision',NULL);
  END IF;
  extras := public.account_export_extension_v2('dump'=ANY(p_categories),'wealth'=ANY(p_categories),p_counts_only);
  counts := (snapshot->'counts') || (extras->'counts');
  SELECT coalesce(sum((value->>'rows')::bigint),0),coalesce(sum((value->>'projectedBytes')::bigint),0)
    INTO total_rows,total_bytes FROM jsonb_each(counts);
  IF total_rows>25000 OR total_bytes>8388608 THEN
    RAISE EXCEPTION 'Export scope too large; choose fewer categories' USING ERRCODE='54000';
  END IF;
  RETURN snapshot || jsonb_build_object('categories',to_jsonb(p_categories),'counts',counts,'data',(snapshot->'data') || (extras->'data'));
END;
$$;
REVOKE ALL ON FUNCTION public.account_export_snapshot_v2(text[],boolean,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.account_export_snapshot_v2(text[],boolean,integer) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
