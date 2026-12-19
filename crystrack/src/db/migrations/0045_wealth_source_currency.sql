-- Preserve the owner's confirmed source denomination while retaining NGN accounting.
-- Existing ledger writers, immutable bill entries and recovery RPCs remain available.
BEGIN;

CREATE TABLE crystrack_finance_write.source_money (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  entity_type text NOT NULL CHECK (entity_type IN ('entry','target','debt','expected','budget','bill')),
  entity_id uuid NOT NULL,
  source jsonb NOT NULL,
  PRIMARY KEY (user_id,entity_type,entity_id)
);
CREATE TABLE crystrack_finance_write.source_receipts (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  input jsonb NOT NULL,
  result jsonb NOT NULL,
  PRIMARY KEY (user_id,request_id)
);
ALTER TABLE crystrack_finance_write.source_money ENABLE ROW LEVEL SECURITY;
ALTER TABLE crystrack_finance_write.source_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON crystrack_finance_write.source_money,crystrack_finance_write.source_receipts
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION crystrack_finance_write.validate_source_money(s jsonb, amount numeric, maximum numeric DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE original numeric; quote numeric; upper_amount numeric;
BEGIN
  IF s IS NULL OR s='null'::jsonb THEN RETURN; END IF;
  IF jsonb_typeof(s) IS DISTINCT FROM 'object' OR octet_length(s::text)>2000
    OR s->>'currency' IS DISTINCT FROM 'USD'
    OR NOT s ?& ARRAY['currency','amount','ngn','rate','quotedAt','confirmedAt']
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(s) k WHERE k NOT IN ('currency','amount','ngn','rate','quotedAt','confirmedAt','amountMax','ngnMax'))
    OR EXISTS(SELECT 1 FROM jsonb_each(s) e WHERE jsonb_typeof(e.value) NOT IN ('string','null'))
    OR coalesce(s->>'amount','')!~'^(0|[1-9][0-9]{0,9})(\.[0-9]{1,2})?$'
    OR coalesce(s->>'ngn','')!~'^(0|[1-9][0-9]{0,9})\.[0-9]{2}$'
    OR coalesce(s->>'rate','')!~'^(0|[1-9][0-9]{0,15})(\.[0-9]{1,12})?$'
    OR coalesce(s->>'quotedAt','')!~'^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$'
    OR coalesce(s->>'confirmedAt','')!~'^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$'
  THEN RAISE EXCEPTION 'Review the original currency and conversion' USING ERRCODE='22023'; END IF;
  original:=(s->>'amount')::numeric; quote:=(s->>'rate')::numeric;
  IF original<=0 OR quote<0.000001 OR quote>=10000000000 OR trim_scale(quote)::text IS DISTINCT FROM s->>'rate'
    OR amount IS NULL OR amount<=0 OR amount>=10000000000
    OR round(original*quote,2) IS DISTINCT FROM amount OR (s->>'ngn')::numeric IS DISTINCT FROM amount
    OR NOT isfinite((s->>'quotedAt')::timestamptz) OR NOT isfinite((s->>'confirmedAt')::timestamptz)
  THEN RAISE EXCEPTION 'Original amount does not match its confirmed NGN value' USING ERRCODE='22023'; END IF;
  IF maximum IS NULL THEN
    IF s->>'amountMax' IS NOT NULL OR s->>'ngnMax' IS NOT NULL THEN
      RAISE EXCEPTION 'Unexpected source range' USING ERRCODE='22023'; END IF;
  ELSE
    IF coalesce(s->>'amountMax','')!~'^(0|[1-9][0-9]{0,9})(\.[0-9]{1,2})?$'
      OR coalesce(s->>'ngnMax','')!~'^(0|[1-9][0-9]{0,9})\.[0-9]{2}$' THEN
      RAISE EXCEPTION 'Confirm the whole source range' USING ERRCODE='22023'; END IF;
    upper_amount:=(s->>'amountMax')::numeric;
    IF upper_amount<original OR maximum>=10000000000 OR round(upper_amount*quote,2) IS DISTINCT FROM maximum
      OR (s->>'ngnMax')::numeric IS DISTINCT FROM maximum THEN
      RAISE EXCEPTION 'Source range does not match' USING ERRCODE='22023'; END IF;
  END IF;
END;
$$;

CREATE FUNCTION crystrack_finance_write.save_source(u uuid, kind text, id uuid, value jsonb)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF value IS NULL OR value='null'::jsonb THEN
    DELETE FROM crystrack_finance_write.source_money WHERE user_id=u AND entity_type=kind AND entity_id=id;
  ELSE
    INSERT INTO crystrack_finance_write.source_money VALUES(u,kind,id,value)
      ON CONFLICT(user_id,entity_type,entity_id) DO UPDATE SET source=EXCLUDED.source;
  END IF;
END;
$$;

CREATE FUNCTION public.wealth_currency_submit(p_request_id uuid,p_operation text,p_input jsonb,p_source_money jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  u uuid:=auth.uid(); receipt crystrack_finance_write.source_receipts; payload jsonb;
  result jsonb; record_id uuid; entry_id uuid; amount numeric; maximum numeric; allowed text[];
  entity text; target public.finance_targets;
BEGIN
  IF u IS NULL THEN RAISE EXCEPTION 'Unauthorized' USING ERRCODE='42501'; END IF;
  IF p_source_money='null'::jsonb THEN p_source_money:=NULL; END IF;
  allowed:=CASE
    WHEN p_operation='entry' THEN ARRAY['flowKind','amount','date','source','category','note','targetId']
    WHEN p_operation='target' THEN ARRAY['title','targetAmount','deadline','description']
    WHEN p_operation IN ('debt_create','debt_repay','expected_create','expected_confirm','expected_pause','expected_resume') THEN NULL
    WHEN p_operation IN ('budget_set','budget_remove') THEN ARRAY['month','category','limit','revision','timezone']
    WHEN p_operation IN ('bill_create','bill_edit','bill_pay','bill_pause','bill_resume','bill_cancel') THEN ARRAY['id','revision','timezone','fields']
    ELSE ARRAY[]::text[] END;
  IF p_request_id IS NULL OR p_operation IS NULL OR allowed=ARRAY[]::text[]
    OR jsonb_typeof(p_input) IS DISTINCT FROM 'object' OR octet_length(p_input::text)>20000
    OR (allowed IS NOT NULL AND EXISTS(SELECT 1 FROM jsonb_object_keys(p_input) k WHERE NOT k=ANY(allowed)))
  THEN RAISE EXCEPTION 'Invalid currency submission' USING ERRCODE='22023'; END IF;
  payload:=jsonb_build_array(p_operation,p_input,p_source_money);
  -- Source receipt, accounting write and source metadata commit together.
  PERFORM pg_advisory_xact_lock(hashtextextended('crystrack-source-money:'||u::text,0));
  SELECT * INTO receipt FROM crystrack_finance_write.source_receipts WHERE user_id=u AND request_id=p_request_id;
  IF FOUND THEN
    IF receipt.input IS DISTINCT FROM payload THEN RAISE EXCEPTION 'This confirmed conversion changed' USING ERRCODE='PT409'; END IF;
    RETURN CASE WHEN p_operation='entry' OR p_operation LIKE 'debt_%' OR p_operation LIKE 'expected_%'
      THEN receipt.result||jsonb_build_object('replayed',true) ELSE receipt.result END;
  END IF;
  amount:=CASE
    WHEN p_operation='target' THEN (p_input->>'targetAmount')::numeric
    WHEN p_operation='budget_set' THEN (p_input->>'limit')::numeric
    WHEN p_operation IN ('bill_create','bill_edit') THEN (p_input#>>'{fields,amount}')::numeric
    WHEN p_operation='bill_pay' THEN (p_input#>>'{fields,actualAmount}')::numeric
    WHEN p_operation IN ('entry','debt_create','debt_repay','expected_create','expected_confirm') THEN (p_input->>'amount')::numeric
  END;
  maximum:=CASE WHEN p_operation='expected_create' THEN (p_input->>'amountMax')::numeric END;
  PERFORM crystrack_finance_write.validate_source_money(p_source_money,amount,maximum);

  IF p_operation='entry' THEN
    result:=public.finance_entry_submit(p_request_id,p_input->>'flowKind',amount,(nullif(p_input->>'date',''))::timestamptz,
      p_input->>'source',p_input->>'category',p_input->>'note',(nullif(p_input->>'targetId',''))::uuid);
    IF coalesce((result->>'replayed')::boolean,false) AND p_source_money IS NOT NULL THEN
      RAISE EXCEPTION 'Existing entry has no confirmed source receipt' USING ERRCODE='PT409'; END IF;
    record_id:=(result#>>'{entry,id}')::uuid; entity:='entry';
    result:=jsonb_set(result,'{entry}',(result->'entry')||jsonb_build_object('source_money',p_source_money));
  ELSIF p_operation='target' THEN
    IF coalesce(length(btrim(p_input->>'title')),0) NOT BETWEEN 1 AND 255 OR amount IS NULL OR amount<=0
      OR amount>=10000000000 OR amount<>trunc(amount,2) OR length(p_input->>'description')>10000 THEN
      RAISE EXCEPTION 'Invalid savings target' USING ERRCODE='22023'; END IF;
    INSERT INTO public.finance_targets(id,user_id,title,target_amount,deadline,description)
      VALUES(p_request_id,u,btrim(p_input->>'title'),amount,(nullif(p_input->>'deadline',''))::timestamptz,p_input->>'description') RETURNING * INTO target;
    result:=to_jsonb(target)||jsonb_build_object('source_money',p_source_money); record_id:=target.id; entity:='target';
  ELSIF p_operation LIKE 'debt_%' OR p_operation LIKE 'expected_%' THEN
    result:=public.wealth_commitment_submit(p_request_id,p_operation,p_input);
    IF coalesce((result->>'replayed')::boolean,false) AND p_source_money IS NOT NULL THEN
      RAISE EXCEPTION 'Existing commitment has no confirmed source receipt' USING ERRCODE='PT409'; END IF;
    record_id:=(result#>>'{record,id}')::uuid;
    IF p_operation IN ('debt_create','expected_create') THEN
      entity:=CASE p_operation WHEN 'debt_create' THEN 'debt' ELSE 'expected' END;
      result:=jsonb_set(result,'{record}',(result->'record')||jsonb_build_object('source_money',p_source_money));
    END IF;
    SELECT id INTO entry_id FROM public.money_entries WHERE id=p_request_id AND user_id=u;
    IF entry_id IS NOT NULL THEN PERFORM crystrack_finance_write.save_source(u,'entry',entry_id,p_source_money); END IF;
  ELSIF p_operation LIKE 'budget_%' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(u::text,36));
    IF EXISTS(SELECT 1 FROM crystrack_budgets.requests WHERE user_id=u AND request_id=p_request_id) THEN
      RAISE EXCEPTION 'Existing budget request has no source receipt' USING ERRCODE='PT409'; END IF;
    result:=public.wealth_budget_mutate(substr(p_operation,8),(p_input->>'month')::date,p_input->>'category',p_input->>'limit',
      (p_input->>'revision')::integer,p_request_id,p_input->>'timezone');
    record_id:=(result->>'id')::uuid;
    IF p_operation='budget_set' THEN entity:='budget'; END IF;
  ELSE
    PERFORM crystrack_bills.lock_owner(u);
    IF EXISTS(SELECT 1 FROM crystrack_bills.requests WHERE user_id=u AND request_id=p_request_id) THEN
      RAISE EXCEPTION 'Existing bill request has no source receipt' USING ERRCODE='PT409'; END IF;
    result:=public.wealth_bill_mutate(substr(p_operation,6),(p_input->>'id')::uuid,(p_input->>'revision')::integer,
      p_request_id,p_input->>'timezone',p_input->'fields');
    IF p_operation='bill_pay' THEN record_id:=(result->>'entryId')::uuid; entity:='entry';
    ELSIF p_operation IN ('bill_create','bill_edit') THEN record_id:=(result->>'id')::uuid; entity:='bill'; END IF;
  END IF;
  IF entity IS NOT NULL THEN
    IF record_id IS NULL THEN RAISE EXCEPTION 'Write result was not verified' USING ERRCODE='23514'; END IF;
    PERFORM crystrack_finance_write.save_source(u,entity,record_id,p_source_money);
  END IF;
  INSERT INTO crystrack_finance_write.source_receipts VALUES(u,p_request_id,payload,result);
  RETURN result;
END;
$$;

CREATE FUNCTION crystrack_finance_write.enrich_source(rows jsonb,kind text,key text DEFAULT 'source_money')
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT coalesce(jsonb_agg(value||jsonb_build_object(key,s.source) ORDER BY ordinal),'[]'::jsonb)
  FROM jsonb_array_elements(rows) WITH ORDINALITY a(value,ordinal)
  LEFT JOIN crystrack_finance_write.source_money s ON s.user_id=auth.uid() AND s.entity_type=kind AND s.entity_id=(value->>'id')::uuid
$$;

CREATE FUNCTION public.wealth_overview_currency_read(p_with_week boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Unauthorized' USING ERRCODE='42501'; END IF;
  result:=CASE WHEN p_with_week THEN public.wealth_overview_week_read() ELSE public.wealth_overview_read() END;
  result:=jsonb_set(result,'{entries}',crystrack_finance_write.enrich_source(result->'entries','entry'));
  result:=jsonb_set(result,'{targets}',crystrack_finance_write.enrich_source(result->'targets','target'));
  result:=jsonb_set(result,'{debts}',crystrack_finance_write.enrich_source(result->'debts','debt'));
  result:=jsonb_set(result,'{expectedFlows}',crystrack_finance_write.enrich_source(result->'expectedFlows','expected'));
  IF p_with_week THEN result:=jsonb_set(result,'{week,entries}',crystrack_finance_write.enrich_source(result#>'{week,entries}','entry')); END IF;
  RETURN result;
END;
$$;

CREATE FUNCTION public.wealth_budget_currency_read(p_month date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Unauthorized' USING ERRCODE='42501'; END IF;
  result:=public.wealth_budget_month(p_month);
  RETURN jsonb_set(result,'{items}',crystrack_finance_write.enrich_source(result->'items','budget','sourceMoney'));
END;
$$;

CREATE FUNCTION public.wealth_bill_currency_read(p_id uuid DEFAULT NULL,p_page integer DEFAULT 0,p_revision text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb; occurrences jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Unauthorized' USING ERRCODE='42501'; END IF;
  result:=public.wealth_bill_list(p_id,p_page,p_revision);
  result:=jsonb_set(result,'{items}',crystrack_finance_write.enrich_source(result->'items','bill','sourceMoney'));
  SELECT coalesce(jsonb_agg(value||jsonb_build_object('sourceMoney',s.source) ORDER BY ordinal),'[]'::jsonb) INTO occurrences
    FROM jsonb_array_elements(result->'occurrences') WITH ORDINALITY a(value,ordinal)
    LEFT JOIN crystrack_finance_write.source_money s ON s.user_id=auth.uid() AND s.entity_type='entry' AND s.entity_id=(value->>'entryId')::uuid;
  RETURN jsonb_set(result,'{occurrences}',occurrences);
END;
$$;

-- A recovery client may edit an old NGN record. Remove provenance when its
-- book amount changes, rather than leaving an obsolete dollar amount attached.
CREATE FUNCTION crystrack_finance_write.clear_changed_source()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE field text:=TG_ARGV[1]; kind text:=TG_ARGV[0];
BEGIN
  IF TG_OP='DELETE' OR to_jsonb(NEW)->field IS DISTINCT FROM to_jsonb(OLD)->field THEN
    DELETE FROM crystrack_finance_write.source_money WHERE user_id=OLD.user_id AND entity_type=kind AND entity_id=OLD.id;
  END IF;
  RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END;
$$;
CREATE TRIGGER clear_entry_source AFTER UPDATE OF amount OR DELETE ON public.money_entries
  FOR EACH ROW EXECUTE FUNCTION crystrack_finance_write.clear_changed_source('entry','amount');
CREATE TRIGGER clear_target_source AFTER UPDATE OF target_amount OR DELETE ON public.finance_targets
  FOR EACH ROW EXECUTE FUNCTION crystrack_finance_write.clear_changed_source('target','target_amount');
CREATE TRIGGER clear_budget_source AFTER UPDATE OF limit_amount OR DELETE ON public.wealth_monthly_budgets
  FOR EACH ROW EXECUTE FUNCTION crystrack_finance_write.clear_changed_source('budget','limit_amount');
CREATE TRIGGER clear_bill_source AFTER UPDATE OF amount OR DELETE ON public.wealth_recurring_bills
  FOR EACH ROW EXECUTE FUNCTION crystrack_finance_write.clear_changed_source('bill','amount');

-- Keep the v2 catalog unchanged for the pinned recovery client. The v3
-- snapshot adds owner-scoped source values without exposing private inputs.
CREATE FUNCTION public.account_export_source_currency(p_counts_only boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' SET timezone='UTC' AS $$
DECLARE u uuid:=auth.uid(); result jsonb:='{"counts":{},"data":{}}'; spec record;
  row_count bigint; byte_count bigint; dataset jsonb;
BEGIN
  IF u IS NULL OR auth.role() IS DISTINCT FROM 'authenticated' THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE='42501'; END IF;
  IF p_counts_only IS NULL THEN RAISE EXCEPTION 'Choose export mode' USING ERRCODE='22023'; END IF;
  FOR spec IN SELECT * FROM (VALUES
    ('wealth_source_money','SELECT user_id,entity_type,entity_id,source FROM crystrack_finance_write.source_money WHERE user_id=$1 ORDER BY entity_type,entity_id'),
    ('wealth_source_receipts','SELECT user_id,request_id,input->>0 AS operation FROM crystrack_finance_write.source_receipts WHERE user_id=$1 ORDER BY request_id')
  ) specs(name,projection) LOOP
    EXECUTE 'SELECT count(*),coalesce(sum(octet_length(to_jsonb(x)::text)),0) FROM ('||spec.projection||' LIMIT 10001)x'
      INTO row_count,byte_count USING u;
    IF row_count>10000 OR byte_count>8388608 THEN RAISE EXCEPTION 'Export scope too large' USING ERRCODE='54000'; END IF;
    result:=jsonb_set(result,ARRAY['counts',spec.name],jsonb_build_object('rows',row_count,'projectedBytes',byte_count));
    IF NOT p_counts_only THEN
      EXECUTE 'SELECT coalesce(jsonb_agg(to_jsonb(x)),''[]''::jsonb) FROM ('||spec.projection||')x' INTO dataset USING u;
      IF jsonb_array_length(dataset)<>row_count THEN RAISE EXCEPTION 'Incomplete export' USING ERRCODE='23514'; END IF;
      result:=jsonb_set(result,ARRAY['data',spec.name],dataset);
    END IF;
  END LOOP;
  RETURN result;
END;
$$;
CREATE FUNCTION public.account_export_snapshot_v3(p_categories text[],p_counts_only boolean DEFAULT false,p_ai_revision integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' SET timezone='UTC' AS $$
DECLARE result jsonb; extras jsonb; counts jsonb; total_rows bigint; total_bytes bigint;
BEGIN
  -- The invoker boundary retains the v2/base dataset privilege checks.
  result:=public.account_export_snapshot_v2(p_categories,p_counts_only,p_ai_revision);
  IF NOT 'wealth'=ANY(p_categories) THEN RETURN result; END IF;
  extras:=public.account_export_source_currency(p_counts_only);
  counts:=(result->'counts')||(extras->'counts');
  SELECT coalesce(sum((value->>'rows')::bigint),0),coalesce(sum((value->>'projectedBytes')::bigint),0)
    INTO total_rows,total_bytes FROM jsonb_each(counts);
  IF total_rows>25000 OR total_bytes>8388608 THEN RAISE EXCEPTION 'Export scope too large' USING ERRCODE='54000'; END IF;
  RETURN result||jsonb_build_object('counts',counts,'data',(result->'data')||(extras->'data'));
END;
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA crystrack_finance_write FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.wealth_currency_submit(uuid,text,jsonb,jsonb),public.wealth_overview_currency_read(boolean),
  public.wealth_budget_currency_read(date),public.wealth_bill_currency_read(uuid,integer,text),
  public.account_export_source_currency(boolean),public.account_export_snapshot_v3(text[],boolean,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.wealth_currency_submit(uuid,text,jsonb,jsonb),public.wealth_overview_currency_read(boolean),
  public.wealth_budget_currency_read(date),public.wealth_bill_currency_read(uuid,integer,text),
  public.account_export_source_currency(boolean),public.account_export_snapshot_v3(text[],boolean,integer) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
