BEGIN;
-- Keep the original quote with the existing owner/request receipt. A bill
-- payment's receipt already identifies its immutable ledger row by entryId.
-- Never rewrite an existing receipt or reconstruct a historical conversion.
ALTER TABLE crystrack_budgets.requests ADD COLUMN source_quote jsonb;
ALTER TABLE crystrack_bills.requests ADD COLUMN source_quote jsonb;

CREATE FUNCTION crystrack_overview.check_source_quote(q jsonb, ngn text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF q IS NULL THEN RETURN; END IF;
  IF ngn IS NULL OR jsonb_typeof(q)<>'object' OR q->>'currency' IS DISTINCT FROM 'USD'
    OR (q - ARRAY['currency','amount','rate'])<>'{}'::jsonb
    OR jsonb_typeof(q->'amount') IS DISTINCT FROM 'string'
    OR jsonb_typeof(q->'rate') IS DISTINCT FROM 'string'
    OR q->>'amount' !~ '^(0|[1-9][0-9]{0,9})(\.[0-9]{1,2})?$'
    OR q->>'rate' !~ '^(0|[1-9][0-9]{0,9})(\.[0-9]{1,12})?$' THEN
    RAISE EXCEPTION 'Invalid source quote' USING ERRCODE='22023';
  END IF;
  IF round((q->>'amount')::numeric*(q->>'rate')::numeric,2)<>ngn::numeric THEN
    RAISE EXCEPTION 'Conversion mismatch' USING ERRCODE='22023';
  END IF;
END $$;
REVOKE ALL ON FUNCTION crystrack_overview.check_source_quote(jsonb,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.wealth_budget_submit(p_action text,p_month date,p_category text,p_limit text,
  p_revision integer,p_request_id uuid,p_timezone text,p_origin jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid:=auth.uid(); old_quote jsonb; result jsonb; replay boolean;
BEGIN
  IF u IS NULL THEN RAISE EXCEPTION 'Unauthorized' USING ERRCODE='42501'; END IF;
  PERFORM crystrack_overview.check_source_quote(p_origin,p_limit);
  PERFORM pg_advisory_xact_lock(hashtextextended(u::text,36));
  SELECT source_quote INTO old_quote FROM crystrack_budgets.requests WHERE user_id=u AND request_id=p_request_id;
  replay:=FOUND;
  IF replay AND old_quote IS DISTINCT FROM p_origin THEN RAISE EXCEPTION 'Request changed' USING ERRCODE='PT409'; END IF;
  result:=public.wealth_budget_mutate(p_action,p_month,p_category,p_limit,p_revision,p_request_id,p_timezone);
  IF NOT replay AND p_origin IS NOT NULL THEN
    UPDATE crystrack_budgets.requests SET source_quote=p_origin WHERE user_id=u AND request_id=p_request_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Missing budget receipt'; END IF;
  END IF;
  RETURN result;
END $$;

CREATE FUNCTION public.wealth_bill_submit(p_action text,p_id uuid,p_revision integer,p_request uuid,
  p_timezone text,p_fields jsonb,p_origin jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid:=auth.uid(); old_quote jsonb; result jsonb; replay boolean;
BEGIN
  PERFORM crystrack_overview.check_source_quote(p_origin,
    CASE WHEN p_action='pay' THEN p_fields->>'actualAmount' ELSE p_fields->>'amount' END);
  PERFORM crystrack_bills.lock_owner(u);
  SELECT source_quote INTO old_quote FROM crystrack_bills.requests WHERE user_id=u AND request_id=p_request;
  replay:=FOUND;
  IF replay AND old_quote IS DISTINCT FROM p_origin THEN RAISE EXCEPTION 'Request changed' USING ERRCODE='PT409'; END IF;
  result:=public.wealth_bill_mutate(p_action,p_id,p_revision,p_request,p_timezone,p_fields);
  IF NOT replay AND p_origin IS NOT NULL THEN
    UPDATE crystrack_bills.requests SET source_quote=p_origin WHERE user_id=u AND request_id=p_request;
    IF NOT FOUND THEN RAISE EXCEPTION 'Missing bill receipt'; END IF;
  END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.wealth_budget_submit(text,date,text,text,integer,uuid,text,jsonb),
  public.wealth_bill_submit(text,uuid,integer,uuid,text,jsonb,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.wealth_budget_submit(text,date,text,text,integer,uuid,text,jsonb),
  public.wealth_bill_submit(text,uuid,integer,uuid,text,jsonb,jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
