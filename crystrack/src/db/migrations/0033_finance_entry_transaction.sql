-- Additive candidate. Review the migration and apply it before enabling the new API writer.
BEGIN;

CREATE SCHEMA crystrack_finance_write;
REVOKE ALL ON SCHEMA crystrack_finance_write FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE crystrack_finance_write.receipts (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  input jsonb NOT NULL,
  result jsonb NOT NULL,
  PRIMARY KEY (user_id, request_id)
);
ALTER TABLE crystrack_finance_write.receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON crystrack_finance_write.receipts FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.finance_entry_submit(
  p_request_id uuid, p_flow text, p_amount numeric, p_date timestamptz,
  p_source text, p_category text, p_note text, p_target_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  owner_id uuid := auth.uid();
  entry_id uuid := coalesce(p_request_id, pg_catalog.gen_random_uuid());
  storage_type public.money_type;
  category_name text;
  entry public.money_entries;
  target public.finance_targets;
  old_receipt crystrack_finance_write.receipts;
  submission jsonb;
  result jsonb;
  balance numeric;
  delta numeric;
BEGIN
  IF owner_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;
  IF p_flow IS NULL OR p_flow NOT IN ('expense', 'income', 'saving', 'savings_release', 'transfer')
    OR p_amount IS NULL OR NOT (p_amount > 0 AND p_amount <= 9999999999.99)
    OR p_amount <> trunc(p_amount, 2) OR (p_date IS NOT NULL AND NOT isfinite(p_date))
    OR length(p_source) > 255 OR length(p_category) > 100 OR length(p_note) > 10000
    OR (p_target_id IS NOT NULL AND p_flow NOT IN ('saving', 'savings_release')) THEN
    RAISE EXCEPTION 'Invalid finance submission' USING ERRCODE = '22023';
  END IF;
  storage_type := (CASE WHEN p_flow = 'savings_release' THEN 'transfer' ELSE p_flow END)::public.money_type;
  category_name := coalesce(nullif(p_category, ''), CASE WHEN p_flow IN ('saving', 'savings_release') THEN 'Savings' END);
  submission := jsonb_build_array(p_flow, p_amount, p_date, nullif(p_source, ''), category_name, nullif(p_note, ''), p_target_id);

  -- Serialize the owner's manual writes, including draws against an unallocated balance.
  PERFORM pg_advisory_xact_lock(hashtextextended('crystrack-finance-entry:' || owner_id::text, 0));
  SELECT * INTO old_receipt FROM crystrack_finance_write.receipts
    WHERE user_id = owner_id AND request_id = entry_id;
  IF FOUND THEN
    IF old_receipt.input IS DISTINCT FROM submission THEN
      RAISE EXCEPTION 'Finance submission changed' USING ERRCODE = 'PT409';
    END IF;
    RETURN jsonb_build_object('entry', old_receipt.result, 'replayed', true);
  END IF;

  -- Older outboxes may retry a submission committed before receipts existed.
  IF p_request_id IS NOT NULL THEN
    SELECT * INTO entry FROM public.money_entries WHERE id = entry_id AND user_id = owner_id;
    IF FOUND THEN
      IF entry.type IS DISTINCT FROM storage_type OR coalesce(entry.flow_kind, entry.type::text) IS DISTINCT FROM p_flow
        OR entry.amount IS DISTINCT FROM p_amount OR entry.source IS DISTINCT FROM nullif(p_source, '')
        OR entry.category IS DISTINCT FROM category_name OR entry.note IS DISTINCT FROM nullif(p_note, '')
        OR entry.target_id IS DISTINCT FROM p_target_id OR (p_date IS NOT NULL AND entry.date IS DISTINCT FROM p_date) THEN
        RAISE EXCEPTION 'Finance submission changed' USING ERRCODE = 'PT409';
      END IF;
      RETURN jsonb_build_object('entry', to_jsonb(entry), 'replayed', true);
    END IF;
  END IF;

  IF p_target_id IS NOT NULL THEN
    SELECT * INTO target FROM public.finance_targets
      WHERE id = p_target_id AND user_id = owner_id AND status = 'active' FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Savings target unavailable' USING ERRCODE = 'PT404';
    END IF;
    IF p_flow = 'savings_release' AND coalesce(target.current_amount, 0) < p_amount THEN
      RAISE EXCEPTION 'Insufficient target balance' USING ERRCODE = 'PT422';
    END IF;
  END IF;

  IF p_flow = 'savings_release' THEN
    SELECT coalesce(sum(CASE coalesce(flow_kind, type::text) WHEN 'saving' THEN amount ELSE -amount END), 0)
      INTO balance FROM public.money_entries
      WHERE user_id = owner_id AND coalesce(flow_kind, type::text) IN ('saving', 'savings_release');
    IF balance < p_amount THEN
      RAISE EXCEPTION 'Insufficient savings balance' USING ERRCODE = 'PT422';
    END IF;
  END IF;

  INSERT INTO public.money_entries(id, user_id, type, flow_kind, amount, date, source, category, note, target_id)
    VALUES (entry_id, owner_id, storage_type, p_flow, p_amount, coalesce(p_date, now()),
      nullif(p_source, ''), category_name, nullif(p_note, ''), p_target_id)
    RETURNING * INTO entry;

  IF p_target_id IS NOT NULL THEN
    delta := CASE WHEN p_flow = 'saving' THEN p_amount ELSE -p_amount END;
    UPDATE public.finance_targets SET current_amount = coalesce(current_amount, 0) + delta
      WHERE id = p_target_id AND user_id = owner_id;
  END IF;

  delta := CASE WHEN p_flow IN ('expense', 'saving') THEN -p_amount
                WHEN p_flow IN ('income', 'savings_release') THEN p_amount ELSE 0 END;
  INSERT INTO public.activity_events(user_id, type, entity_type, entity_id, metadata_json)
    VALUES (owner_id, 'finance_entry', 'finance', entry.id,
      jsonb_build_object('title', coalesce(entry.source, entry.category, p_flow || ' entry'),
                         'amount', delta, 'type', p_flow));

  result := to_jsonb(entry);
  INSERT INTO crystrack_finance_write.receipts VALUES (owner_id, entry_id, submission, result);
  RETURN jsonb_build_object('entry', result, 'replayed', false);
END;
$$;

REVOKE ALL ON FUNCTION public.finance_entry_submit(uuid, text, numeric, timestamptz, text, text, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.finance_entry_submit(uuid, text, numeric, timestamptz, text, text, text, uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';

COMMIT;
