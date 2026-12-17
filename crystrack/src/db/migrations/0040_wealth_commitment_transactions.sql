BEGIN;

CREATE TABLE crystrack_finance_write.commitment_receipts (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  operation text NOT NULL,
  input_hash bytea NOT NULL,
  record_id uuid NOT NULL,
  PRIMARY KEY (user_id, request_id)
);
ALTER TABLE crystrack_finance_write.commitment_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON crystrack_finance_write.commitment_receipts FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION crystrack_finance_write.commitment_amount(value text)
RETURNS numeric LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
BEGIN
  IF value IS NULL OR value !~ '^[0-9]{1,10}(\.[0-9]{1,2})?$' OR value::numeric <= 0 THEN
    RAISE EXCEPTION 'Use a positive NGN amount with at most two decimal places' USING ERRCODE = '22023';
  END IF;
  RETURN trim_scale(value::numeric);
END;
$$;

CREATE FUNCTION crystrack_finance_write.commitment_date(value text)
RETURNS timestamptz LANGUAGE plpgsql STABLE SET search_path = '' AS $$
BEGIN
  IF value IS NULL THEN RETURN NULL; END IF;
  IF value ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RETURN value::date::timestamp AT TIME ZONE 'UTC'; END IF;
  IF value ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$'
    THEN RETURN value::timestamptz; END IF;
  RAISE EXCEPTION 'Use a valid date or timestamp with an offset' USING ERRCODE = '22023';
END;
$$;

CREATE FUNCTION public.wealth_commitment_submit(p_request_id uuid, p_operation text, p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  owner_id uuid := auth.uid();
  debt public.wealth_debts;
  forecast public.wealth_expected_flows;
  receipt crystrack_finance_write.commitment_receipts;
  record_id uuid;
  allowed text[];
  amount numeric;
  maximum numeric;
  planned_at timestamptz;
  occurred_at timestamptz;
  input_hash bytea;
  label text;
  ledger_type public.money_type;
  ledger_kind text;
  result jsonb;
BEGIN
  IF owner_id IS NULL THEN RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501'; END IF;
  allowed := CASE p_operation
    WHEN 'debt_create' THEN ARRAY['kind','movement','counterparty','amount','dueDate','occurredAt','note']
    WHEN 'debt_repay' THEN ARRAY['id','amount','occurredAt']
    WHEN 'expected_create' THEN ARRAY['direction','title','category','amount','amountMax','frequency','expectedOn','timingHint','note']
    WHEN 'expected_confirm' THEN ARRAY['id','amount','occurredAt']
    WHEN 'expected_pause' THEN ARRAY['id']
    WHEN 'expected_resume' THEN ARRAY['id']
  END;
  IF p_request_id IS NULL OR allowed IS NULL OR jsonb_typeof(p_input) IS DISTINCT FROM 'object'
    OR octet_length(p_input::text) > 16000 OR EXISTS (
      SELECT 1 FROM jsonb_each(p_input) e WHERE NOT (e.key = ANY(allowed))
        OR jsonb_typeof(e.value) NOT IN ('string','null')
    ) THEN
    RAISE EXCEPTION 'Invalid commitment submission' USING ERRCODE = '22023';
  END IF;
  IF p_operation NOT IN ('expected_pause','expected_resume') THEN
    amount := crystrack_finance_write.commitment_amount(p_input->>'amount');
    p_input := jsonb_set(p_input, '{amount}', to_jsonb(amount::text));
  END IF;
  IF p_input->>'amountMax' IS NOT NULL THEN
    maximum := crystrack_finance_write.commitment_amount(p_input->>'amountMax');
    p_input := jsonb_set(p_input, '{amountMax}', to_jsonb(maximum::text));
  END IF;
  planned_at := crystrack_finance_write.commitment_date(coalesce(p_input->>'dueDate',p_input->>'expectedOn'));
  occurred_at := crystrack_finance_write.commitment_date(p_input->>'occurredAt');
  IF occurred_at > now() THEN RAISE EXCEPTION 'Money movement cannot be in the future' USING ERRCODE = '22023'; END IF;
  input_hash := sha256(convert_to(jsonb_strip_nulls(p_input)::text,'UTF8'));

  -- Match the ledger writer's owner lock, before the debt or forecast row lock.
  PERFORM pg_advisory_xact_lock(hashtextextended('crystrack-finance-entry:' || owner_id::text, 0));
  SELECT * INTO receipt FROM crystrack_finance_write.commitment_receipts r
    WHERE r.user_id = owner_id AND r.request_id = p_request_id;
  IF FOUND THEN
    IF receipt.operation <> p_operation OR receipt.input_hash <> input_hash THEN
      RAISE EXCEPTION 'This request was already used with different details' USING ERRCODE = 'PT409';
    END IF;
    IF p_operation IN ('debt_create','debt_repay') THEN
      SELECT to_jsonb(d) INTO result FROM public.wealth_debts d WHERE d.id = receipt.record_id AND d.user_id = owner_id;
    ELSE
      SELECT to_jsonb(f) INTO result FROM public.wealth_expected_flows f WHERE f.id = receipt.record_id AND f.user_id = owner_id;
    END IF;
    IF result IS NULL THEN RAISE EXCEPTION 'Commitment is no longer available' USING ERRCODE = 'PT404'; END IF;
    RETURN jsonb_build_object('record', result, 'replayed', true);
  END IF;

  IF p_operation = 'debt_create' THEN
    label := btrim(p_input->>'counterparty');
    IF coalesce(length(label),0) NOT BETWEEN 1 AND 255
      OR coalesce(p_input->>'kind','') NOT IN ('receivable','liability')
      OR coalesce(p_input->>'movement','') NOT IN ('existing','new')
      OR length(p_input->>'note') > 10000
      OR (p_input->>'movement' = 'existing' AND occurred_at IS NOT NULL) THEN
      RAISE EXCEPTION 'Choose who owes the money and whether it moved' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.wealth_debts(id,user_id,kind,counterparty,original_amount,outstanding_amount,due_date,note)
      VALUES (p_request_id,owner_id,p_input->>'kind',label,amount,amount,planned_at,p_input->>'note') RETURNING * INTO debt;
    IF p_input->>'movement' = 'new' THEN
      ledger_kind := CASE debt.kind WHEN 'liability' THEN 'borrow' ELSE 'lend' END;
    END IF;
  ELSIF p_operation = 'debt_repay' THEN
    SELECT * INTO debt FROM public.wealth_debts WHERE id = (p_input->>'id')::uuid AND user_id = owner_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Debt not found' USING ERRCODE = 'PT404'; END IF;
    IF debt.status <> 'open' OR amount > debt.outstanding_amount THEN
      RAISE EXCEPTION 'Repayment exceeds the outstanding balance' USING ERRCODE = 'PT422';
    END IF;
    UPDATE public.wealth_debts SET outstanding_amount = debt.outstanding_amount - amount,
      status = CASE WHEN debt.outstanding_amount = amount THEN 'settled' ELSE 'open' END
      WHERE id = debt.id AND user_id = owner_id RETURNING * INTO debt;
    ledger_kind := CASE debt.kind WHEN 'liability' THEN 'liability_repayment' ELSE 'receivable_repayment' END;
  ELSIF p_operation = 'expected_create' THEN
    label := btrim(p_input->>'title');
    IF coalesce(length(label),0) NOT BETWEEN 1 AND 255
      OR coalesce(p_input->>'direction','') NOT IN ('income','expense')
      OR coalesce(p_input->>'frequency','') NOT IN ('one_off','weekly','monthly','quarterly','yearly','irregular')
      OR maximum < amount OR length(p_input->>'category') > 100
      OR length(p_input->>'timingHint') > 255 OR length(p_input->>'note') > 10000 THEN
      RAISE EXCEPTION 'Review the direction, timing and amount range' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.wealth_expected_flows(id,user_id,direction,title,category,amount_min,amount_max,frequency,expected_on,timing_hint,note)
      VALUES(p_request_id,owner_id,p_input->>'direction',label,p_input->>'category',amount,maximum,
        p_input->>'frequency',planned_at,p_input->>'timingHint',p_input->>'note') RETURNING * INTO forecast;
  ELSE
    SELECT * INTO forecast FROM public.wealth_expected_flows WHERE id = (p_input->>'id')::uuid AND user_id = owner_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Expected flow not found' USING ERRCODE = 'PT404'; END IF;
    IF forecast.status NOT IN ('active','paused') THEN RAISE EXCEPTION 'Expected flow is already complete' USING ERRCODE = 'PT409'; END IF;
    IF p_operation = 'expected_confirm' THEN
      UPDATE public.wealth_expected_flows SET last_actual_amount = amount,last_confirmed_at = coalesce(occurred_at,now()),
        status = CASE WHEN frequency = 'one_off' THEN 'completed' ELSE 'active' END
        WHERE id = forecast.id AND user_id = owner_id RETURNING * INTO forecast;
      ledger_kind := forecast.direction;
    ELSE
      UPDATE public.wealth_expected_flows SET status = CASE p_operation WHEN 'expected_pause' THEN 'paused' ELSE 'active' END
        WHERE id = forecast.id AND user_id = owner_id RETURNING * INTO forecast;
    END IF;
  END IF;
  IF ledger_kind IS NOT NULL THEN
    ledger_type := CASE WHEN forecast.id IS NULL THEN 'transfer'::public.money_type ELSE forecast.direction::public.money_type END;
    INSERT INTO public.money_entries(id,user_id,type,flow_kind,amount,date,source,category,note,debt_id,expected_flow_id)
      VALUES (p_request_id,owner_id,ledger_type,ledger_kind,amount,coalesce(occurred_at,now()),coalesce(debt.counterparty,forecast.title),
        CASE WHEN debt.id IS NOT NULL THEN 'Debt' ELSE forecast.category END,
        CASE WHEN p_operation = 'debt_repay' THEN NULL ELSE coalesce(debt.note,forecast.note) END,debt.id,forecast.id);
  END IF;
  record_id := coalesce(debt.id,forecast.id);
  result := CASE WHEN debt.id IS NOT NULL THEN to_jsonb(debt) ELSE to_jsonb(forecast) END;
  INSERT INTO crystrack_finance_write.commitment_receipts VALUES (owner_id,p_request_id,p_operation,input_hash,record_id);
  RETURN jsonb_build_object('record',result,'replayed',false);
END;
$$;

REVOKE ALL ON FUNCTION public.wealth_commitment_submit(uuid,text,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.wealth_commitment_submit(uuid,text,jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.create_wealth_debt(text,text,numeric,timestamptz,text),
  public.repay_wealth_debt(uuid,numeric), public.confirm_expected_flow(uuid,numeric)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.wealth_debts, public.wealth_expected_flows
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION crystrack_finance_write.guard_commitment_ledger()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_user IN ('authenticated','anon','service_role') AND (
    (TG_OP <> 'INSERT' AND (OLD.debt_id IS NOT NULL OR OLD.expected_flow_id IS NOT NULL
      OR OLD.flow_kind IN ('borrow','lend','receivable_repayment','liability_repayment'))) OR
    (TG_OP <> 'DELETE' AND (NEW.debt_id IS NOT NULL OR NEW.expected_flow_id IS NOT NULL
      OR NEW.flow_kind IN ('borrow','lend','receivable_repayment','liability_repayment')))
  ) THEN
    RAISE EXCEPTION 'Commitment entries require the authoritative writer' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_commitment_ledger BEFORE INSERT OR UPDATE OR DELETE ON public.money_entries
  FOR EACH ROW EXECUTE FUNCTION crystrack_finance_write.guard_commitment_ledger();
NOTIFY pgrst, 'reload schema';
COMMIT;
