BEGIN;
-- No PII or financial amounts in receipts. A retry reads the current owner
-- row; it cannot resurrect an old forecast or repeat a cash movement.
CREATE TABLE public.wealth_commitment_receipts(
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  fingerprint bytea NOT NULL,
  record_id uuid NOT NULL,
  PRIMARY KEY(user_id,request_id)
);
ALTER TABLE public.wealth_commitment_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wealth_commitment_receipts FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON public.wealth_commitment_receipts TO authenticated;
CREATE POLICY own_receipt ON public.wealth_commitment_receipts FOR ALL TO authenticated
  USING(user_id=auth.uid()) WITH CHECK(user_id=auth.uid());

CREATE FUNCTION public.submit_wealth_commitment(p_request uuid,p_action text,p_fields jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  uid uuid:=auth.uid();
  prior public.wealth_commitment_receipts;
  fingerprint bytea:=sha256(convert_to(jsonb_build_array(p_action,p_fields)::text,'UTF8'));
  result jsonb;
  value numeric:=(p_fields->>'amount')::numeric;
  upper_amount numeric:=(p_fields->>'maximum')::numeric;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Unauthorized' USING ERRCODE='42501'; END IF;
  IF p_request IS NULL OR p_action IS NULL OR p_action NOT IN ('declare','borrow_lend','repay','plan','confirm')
    OR value IS NULL OR value NOT BETWEEN 0.01 AND 9999999999.99 OR value<>round(value,2)
    OR (upper_amount IS NOT NULL AND (upper_amount NOT BETWEEN value AND 9999999999.99 OR upper_amount<>round(upper_amount,2)))
  THEN RAISE EXCEPTION 'Invalid commitment details' USING ERRCODE='PT400'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(uid::text,7));
  SELECT * INTO prior FROM public.wealth_commitment_receipts WHERE user_id=uid AND request_id=p_request;
  IF FOUND THEN
    IF prior.fingerprint<>fingerprint THEN RAISE EXCEPTION 'Submission changed' USING ERRCODE='PT409'; END IF;
    IF p_action IN ('plan','confirm') THEN
      SELECT to_jsonb(f) INTO result FROM public.wealth_expected_flows f WHERE user_id=uid AND id=prior.record_id;
    ELSE
      SELECT to_jsonb(d) INTO result FROM public.wealth_debts d WHERE user_id=uid AND id=prior.record_id;
    END IF;
    IF result IS NULL THEN RAISE EXCEPTION 'Record unavailable' USING ERRCODE='PT409'; END IF;
    RETURN result;
  END IF;
  CASE p_action
    WHEN 'declare' THEN
      IF nullif(trim(p_fields->>'counterparty'),'') IS NULL THEN RAISE EXCEPTION 'Missing counterparty' USING ERRCODE='PT400'; END IF;
      INSERT INTO public.wealth_debts AS d(user_id,kind,counterparty,original_amount,outstanding_amount,due_date,note)
      VALUES(uid,p_fields->>'kind',trim(p_fields->>'counterparty'),value,value,(p_fields->>'due')::timestamptz,p_fields->>'note')
      RETURNING to_jsonb(d) INTO result;
    WHEN 'borrow_lend' THEN
      result:=to_jsonb(public.create_wealth_debt(p_fields->>'kind',p_fields->>'counterparty',value,
        (p_fields->>'due')::timestamptz,p_fields->>'note'));
    WHEN 'repay' THEN
      result:=to_jsonb(public.repay_wealth_debt((p_fields->>'id')::uuid,value));
    WHEN 'plan' THEN
      INSERT INTO public.wealth_expected_flows AS f(user_id,direction,title,category,amount_min,amount_max,frequency,expected_on,timing_hint,note)
      VALUES(uid,p_fields->>'direction',p_fields->>'title',p_fields->>'category',value,upper_amount,
        p_fields->>'frequency',(p_fields->>'due')::timestamptz,p_fields->>'timing',p_fields->>'note')
      RETURNING to_jsonb(f) INTO result;
    WHEN 'confirm' THEN
      result:=to_jsonb(public.confirm_expected_flow((p_fields->>'id')::uuid,value));
  END CASE;
  INSERT INTO public.wealth_commitment_receipts VALUES(uid,p_request,fingerprint,(result->>'id')::uuid);
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.submit_wealth_commitment(uuid,text,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.submit_wealth_commitment(uuid,text,jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
