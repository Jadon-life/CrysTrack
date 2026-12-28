BEGIN;
-- NGN remains the ledger unit. Original quotes are user-provided evidence,
-- not an exchange-rate oracle. Never reconstruct unknown historical quotes.
ALTER TABLE public.money_entries ADD COLUMN entry_origin jsonb;
CREATE TABLE crystrack_overview.allocation_receipts (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL, target_id uuid NOT NULL, amount numeric NOT NULL,
  origin jsonb, PRIMARY KEY(user_id,request_id)
);
ALTER TABLE crystrack_overview.allocation_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON crystrack_overview.allocation_receipts FROM PUBLIC,anon,authenticated,service_role;
-- Preserve existing receipt identities. Goal deletion cascades only to the
-- source allocations, so an old request cannot consume released funds again.
LOCK TABLE public.savings_goal_allocation_requests IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO crystrack_overview.allocation_receipts
SELECT user_id,request_id,target_id,amount,NULL FROM public.savings_goal_allocation_requests;

CREATE FUNCTION crystrack_overview.remember_allocation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  INSERT INTO crystrack_overview.allocation_receipts(user_id,request_id,target_id,amount)
  VALUES(NEW.user_id,NEW.request_id,NEW.target_id,NEW.amount);
  RETURN NEW;
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'This allocation was already processed.' USING ERRCODE='PT409';
END $$;
REVOKE ALL ON FUNCTION crystrack_overview.remember_allocation() FROM PUBLIC,authenticated,anon,service_role;
CREATE TRIGGER remember_allocation AFTER INSERT ON public.savings_goal_allocation_requests
FOR EACH ROW EXECUTE FUNCTION crystrack_overview.remember_allocation();

CREATE FUNCTION public.submit_savings_allocation(p_target_id uuid,p_amount numeric,p_request_id uuid,p_origin jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  uid uuid:=auth.uid();
  receipt crystrack_overview.allocation_receipts;
  result jsonb;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Unauthorized' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(uid::text,7));
  SELECT * INTO receipt FROM crystrack_overview.allocation_receipts
    WHERE user_id=uid AND request_id=p_request_id;
  IF FOUND THEN
    IF receipt.target_id IS DISTINCT FROM p_target_id OR receipt.amount IS DISTINCT FROM p_amount
       OR receipt.origin IS DISTINCT FROM p_origin THEN
      RAISE EXCEPTION 'Submission changed' USING ERRCODE='PT409';
    END IF;
    RETURN jsonb_build_object('requestId',p_request_id,'targetId',p_target_id,
      'amount',receipt.amount::text,'origin',receipt.origin,'replayed',true);
  END IF;
  IF p_origin IS NOT NULL AND (
    jsonb_typeof(p_origin) IS DISTINCT FROM 'object' OR p_origin->>'currency' IS DISTINCT FROM 'USD'
    OR (p_origin - ARRAY['currency','amount','rate'])<>'{}'::jsonb
    OR coalesce(p_origin->>'amount','') !~ '^[0-9]{1,10}([.][0-9]{1,2})?$'
    OR coalesce(p_origin->>'rate','') !~ '^[0-9]{1,10}([.][0-9]{1,12})?$'
    OR round((p_origin->>'amount')::numeric*(p_origin->>'rate')::numeric,2)<>p_amount) THEN
    RAISE EXCEPTION 'Invalid currency details' USING ERRCODE='PT400';
  END IF;
  result:=public.allocate_general_savings(p_target_id,p_amount,p_request_id);
  UPDATE crystrack_overview.allocation_receipts SET origin=p_origin
    WHERE user_id=uid AND request_id=p_request_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing allocation receipt'; END IF;
  RETURN result||jsonb_build_object('origin',p_origin);
END $$;
REVOKE ALL ON FUNCTION public.submit_savings_allocation(uuid,numeric,uuid,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.submit_savings_allocation(uuid,numeric,uuid,jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
