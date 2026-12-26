-- Transactional Dump confirmation. Historical filing conflicts are surfaced for review, never repaired here.
BEGIN;

-- The original Dump table predates the supported Wealth destinations. These
-- additive checks retain the existing values and allow the current UI's types.
ALTER TABLE public.dump_items DROP CONSTRAINT IF EXISTS dump_items_proposed_type_check;
ALTER TABLE public.dump_items ADD CONSTRAINT dump_items_proposed_type_check
  CHECK (proposed_type IN ('task','assignment','expense','income','goal','note','bill','budget','expected','debt')) NOT VALID;
ALTER TABLE public.dump_items VALIDATE CONSTRAINT dump_items_proposed_type_check;
ALTER TABLE public.dump_items DROP CONSTRAINT IF EXISTS dump_items_final_type_check;
ALTER TABLE public.dump_items ADD CONSTRAINT dump_items_final_type_check
  CHECK (final_type IS NULL OR final_type IN ('task','assignment','expense','income','goal','note','bill','budget','expected','debt')) NOT VALID;
ALTER TABLE public.dump_items VALIDATE CONSTRAINT dump_items_final_type_check;

CREATE SCHEMA IF NOT EXISTS crystrack_dump_filing;
REVOKE ALL ON SCHEMA crystrack_dump_filing FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE IF NOT EXISTS crystrack_dump_filing.receipts (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES public.dump_items(id) ON DELETE CASCADE,
  transition text NOT NULL CHECK (transition IN ('file', 'firm_date', 'dismiss')),
  submission jsonb NOT NULL,
  result jsonb NOT NULL,
  PRIMARY KEY (user_id, item_id, transition)
);
ALTER TABLE crystrack_dump_filing.receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON crystrack_dump_filing.receipts FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION crystrack_dump_filing.snapshot(p_item public.dump_items, p_kind text)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT jsonb_build_object('type', p_kind, 'title', p_item.title, 'amount', p_item.amount,
    'courseCode', p_item.course_code, 'eventDate', p_item.event_date, 'dateCertainty', p_item.date_certainty)
    || (SELECT jsonb_object_agg(k, coalesce(p_item.extracted->k, 'null'::jsonb))
        FROM unnest(ARRAY['category','frequency','weekday','counterparty','debtKind','debtMovement','direction','wealthCategory','venue','dateRole']) k);
$$;

-- Older main deployments do not have finance_entry_submit yet. When present,
-- reuse its hardened owner lock, receipt and balance logic. Otherwise keep the
-- same write inside this outer transaction using the existing owner-bound tables.
CREATE OR REPLACE FUNCTION crystrack_dump_filing.submit_money_entry(
  p_owner uuid, p_request_id uuid, p_flow text, p_amount numeric, p_date timestamptz,
  p_source text, p_category text, p_note text, p_target_id uuid
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE result jsonb; target public.finance_targets; expected numeric; actual numeric;
BEGIN
  IF p_owner IS NULL OR p_owner IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;
  IF pg_catalog.to_regprocedure('public.finance_entry_submit(uuid,text,numeric,timestamptz,text,text,text,uuid)') IS NOT NULL THEN
    EXECUTE 'SELECT public.finance_entry_submit($1,$2,$3,$4,$5,$6,$7,$8)'
      INTO result USING p_request_id,p_flow,p_amount,p_date,p_source,p_category,p_note,p_target_id;
    RETURN;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_owner::text, 7));
  IF p_target_id IS NOT NULL THEN
    SELECT * INTO target FROM public.finance_targets
      WHERE id=p_target_id AND user_id=p_owner AND status='active' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Savings target unavailable' USING ERRCODE='PT404'; END IF;
  END IF;
  INSERT INTO public.money_entries(id,user_id,type,flow_kind,amount,date,source,category,note,target_id)
    VALUES (p_request_id,p_owner,p_flow::public.money_type,p_flow,p_amount,coalesce(p_date,pg_catalog.now()),
      nullif(p_source,''),nullif(p_category,''),nullif(p_note,''),p_target_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'Ledger insert suppressed' USING ERRCODE='PT409'; END IF;
  IF p_target_id IS NOT NULL THEN
    -- The locked row gives a stable baseline. Some installations apply
    -- the saving in wealth_guard during INSERT. Only fill an absent effect.
    expected := coalesce(target.current_amount,0) + p_amount;
    SELECT coalesce(current_amount,0) INTO STRICT actual FROM public.finance_targets
      WHERE id=p_target_id AND user_id=p_owner;
    IF actual = coalesce(target.current_amount,0) THEN
      UPDATE public.finance_targets SET current_amount=expected
        WHERE id=p_target_id AND user_id=p_owner AND status='active'
        RETURNING current_amount INTO STRICT actual;
    END IF;
    IF actual IS DISTINCT FROM expected THEN
      RAISE EXCEPTION 'Unexpected savings balance change' USING ERRCODE='PT409';
    END IF;
  END IF;
  -- The Wealth AFTER trigger may already have written the canonical event.
  INSERT INTO public.activity_events(user_id,type,entity_type,entity_id,metadata_json)
  SELECT p_owner,'finance_entry','finance',p_request_id,
    jsonb_build_object('title',coalesce(p_source,p_category,p_flow),'amount',p_amount::text,'flowKind',p_flow)
  WHERE NOT EXISTS (SELECT FROM public.activity_events a WHERE a.user_id=p_owner
    AND a.type='finance_entry' AND a.entity_type='finance' AND a.entity_id=p_request_id);
END;
$$;
REVOKE ALL ON FUNCTION crystrack_dump_filing.submit_money_entry(uuid,uuid,text,numeric,timestamptz,text,text,text,uuid)
  FROM PUBLIC,anon,authenticated,service_role;

-- The original owner RLS policy permits direct UPDATEs. A client must not
-- strip the frame or rewrite the proposal before calling the filing RPC.
-- Bulk cancellation only changes status and reviewed_at. The filing
-- transaction updates the card as the function owner.
CREATE OR REPLACE FUNCTION crystrack_dump_filing.protect_proposal()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_user IN ('authenticated','anon') AND OLD.extracted ? 'semantic' AND (
    OLD.status NOT IN ('proposed','needs_review') OR NEW.status <> 'dismissed'
    OR (to_jsonb(NEW) - 'status' - 'reviewed_at') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'reviewed_at')
  ) THEN
    RAISE EXCEPTION 'Review this proposal through Dump.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION crystrack_dump_filing.protect_proposal() FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE TRIGGER protect_dump_proposal BEFORE UPDATE ON public.dump_items
  FOR EACH ROW EXECUTE FUNCTION crystrack_dump_filing.protect_proposal();

CREATE OR REPLACE FUNCTION public.dump_item_file(p_id uuid, p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  owner_id uuid := auth.uid();
  original public.dump_items;
  item public.dump_items;
  receipt crystrack_dump_filing.receipts;
  action text := p_input->>'action';
  transition_name text := 'file';
  kind text;
  frequency text;
  weekday integer;
  schedule_days integer[];
  checkin jsonb;
  wealth_category text;
  amount numeric;
  event_time timestamptz;
  capture_time timestamptz;
  capture_zone text;
  movement_time timestamptz;
  date_role text;
  saved_zone text;
  budget public.wealth_monthly_budgets;
  budget_month date;
  target_id uuid;
  existing_debt public.wealth_debts;
  existing_debt_entries integer;
  movement_flow text;
  destination text;
  destination_id uuid := p_id;
  filed jsonb;
  proposed jsonb;
  corrected jsonb;
  changed jsonb;
  message text;
  result jsonb;
BEGIN
  IF owner_id IS NULL THEN RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501'; END IF;
  IF jsonb_typeof(p_input) IS DISTINCT FROM 'object' OR action IS NULL OR action NOT IN ('confirm', 'dismiss')
    OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_input) k WHERE k NOT IN
      ('action','correctedType','counterparty','title','amount','courseCode','eventDate','dateCertainty',
       'dateRole','category','frequency','weekday','debtKind','debtMovement','direction','wealthCategory','venue'))
    OR octet_length(p_input::text) > 4096 THEN
    RAISE EXCEPTION 'Invalid confirmation request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO original FROM public.dump_items WHERE id = p_id AND user_id = owner_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Item not found' USING ERRCODE = 'PT404'; END IF;
  -- The row lock is shared with both cancellation endpoints' UPDATE statements.
  SELECT * INTO receipt FROM crystrack_dump_filing.receipts
    WHERE user_id = owner_id AND item_id = p_id AND submission = p_input LIMIT 1;
  IF FOUND THEN RETURN receipt.result || jsonb_build_object('replayed', true); END IF;

  -- A pre-0045 route could leave a filing-* reservation after writing a
  -- destination but before saving a receipt. Never let a corrected retry file
  -- that card under another type. A reservation without a destination remains
  -- retryable; an existing destination requires review rather than a second row.
  IF action = 'confirm' AND original.status IN ('proposed','needs_review')
    AND original.created_record_type LIKE 'filing-%'
    AND EXISTS (
      SELECT 1 FROM public.money_entries WHERE id=p_id AND user_id=owner_id
      UNION ALL SELECT 1 FROM public.goals WHERE id=p_id AND user_id=owner_id
      UNION ALL SELECT 1 FROM public.assignments WHERE id=p_id AND user_id=owner_id
      UNION ALL SELECT 1 FROM public.recurring_tasks WHERE id=p_id AND user_id=owner_id
      UNION ALL SELECT 1 FROM public.notes WHERE id=p_id AND user_id=owner_id
      UNION ALL SELECT 1 FROM public.wealth_recurring_bills WHERE id=p_id AND user_id=owner_id
      UNION ALL SELECT 1 FROM public.wealth_expected_flows WHERE id=p_id AND user_id=owner_id
      UNION ALL SELECT 1 FROM public.wealth_debts WHERE user_id=owner_id AND note LIKE 'From dump ' || p_id || ':%'
      UNION ALL SELECT 1 FROM public.wealth_monthly_budgets b
        WHERE b.user_id=owner_id
          AND b.month=date_trunc('month',crystrack_budgets.clock() AT TIME ZONE crystrack_budgets.zone(owner_id))::date
          AND b.category=coalesce(original.extracted->>'wealthCategory','Other')
          AND b.limit_amount=original.amount
    ) THEN
    RAISE EXCEPTION 'An earlier interrupted filing has a destination. Review it before retrying.' USING ERRCODE='PT409';
  END IF;

  IF action = 'dismiss' THEN
    IF original.status = 'confirmed' THEN RAISE EXCEPTION 'This item has already been filed' USING ERRCODE = 'PT409'; END IF;
    IF original.status = 'dismissed' THEN RETURN jsonb_build_object('item', to_jsonb(original), 'replayed', true); END IF;
    UPDATE public.dump_items SET status = 'dismissed', reviewed_at = now() WHERE id = p_id RETURNING * INTO item;
    result := jsonb_build_object('item', to_jsonb(item));
    INSERT INTO crystrack_dump_filing.receipts VALUES (owner_id, p_id, 'dismiss', p_input, result);
    RETURN result;
  END IF;
  IF original.status = 'dismissed' THEN
    RAISE EXCEPTION 'This item was cancelled and cannot be filed.' USING ERRCODE = 'PT409';
  END IF;
  IF original.status = 'confirmed' THEN
    IF original.created_record_type = 'dump_item_watchlist' AND original.final_type = 'assignment'
      AND p_input->>'dateCertainty' = 'confirmed' AND p_input->>'eventDate' IS NOT NULL
      AND coalesce(p_input->>'correctedType', 'assignment') = 'assignment' THEN
      transition_name := 'firm_date';
    ELSIF NOT EXISTS (SELECT 1 FROM crystrack_dump_filing.receipts WHERE user_id = owner_id AND item_id = p_id)
      AND p_input = '{"action":"confirm"}'::jsonb THEN
      RETURN jsonb_build_object('item', to_jsonb(original), 'replayed', true);
    ELSE
      RAISE EXCEPTION 'This item has already been filed with different details' USING ERRCODE = 'PT409';
    END IF;
  END IF;
  IF transition_name = 'file' AND original.extracted->>'question' IS NOT NULL AND p_input->>'correctedType' IS NULL THEN
    RAISE EXCEPTION '%', original.extracted->>'question' USING ERRCODE = 'PT400';
  END IF;

  kind := CASE WHEN transition_name = 'firm_date' THEN 'assignment' ELSE coalesce(p_input->>'correctedType', original.proposed_type) END;
  -- Only the stored reading can select a savings destination. Older cards
  -- without an explicit role must never post to an arbitrary first target.
  IF p_input->>'category' IN ('savings','savings_target') OR
    (original.extracted->>'category' IN ('savings','savings_target') AND
      (p_input ? 'category' OR kind <> 'goal' OR original.proposed_type <> 'goal'
       OR original.extracted #>> '{semantic,role}' IS DISTINCT FROM
          (CASE original.extracted->>'category' WHEN 'savings' THEN 'contribution' ELSE 'target' END))) THEN
    RAISE EXCEPTION 'Review the intended savings goal in Wealth.' USING ERRCODE='PT400';
  END IF;
  -- Authorize the transition from the locked proposal, before merging edits.
  -- Only pre-semantic cards omit the key. A present but malformed frame
  -- cannot fall back to the legacy filing path.
  IF original.extracted ? 'semantic' THEN
    DECLARE
      sem jsonb := original.extracted->'semantic';
      frame jsonb := sem->'frame';
      disposition text := sem->>'disposition';
      event_role text := sem->>'role';
      question text := original.extracted->>'question';
      personal_types constant text[] := ARRAY['task','assignment','goal','note'];
      owner_action boolean := frame->>'actor' = 'owner' AND frame->>'ownership' IS NOT DISTINCT FROM 'self';
    BEGIN
      IF sem->'version' IS DISTINCT FROM '2'::jsonb
        OR coalesce(disposition,'') NOT IN ('confirm','clarify','blocked')
        OR nullif(event_role,'') IS NULL OR jsonb_typeof(frame->'actor') IS DISTINCT FROM 'string'
        OR nullif(btrim(frame->>'actor'),'') IS NULL
        OR jsonb_typeof(frame->'attributed') IS DISTINCT FROM 'boolean'
        OR jsonb_typeof(frame->'negative') IS DISTINCT FROM 'boolean'
        OR coalesce(frame->>'modality','') NOT IN ('actual','planned','uncertain','conditional') THEN
        RAISE EXCEPTION 'The original reading needs review.' USING ERRCODE = 'PT400';
      END IF;

      IF kind <> original.proposed_type AND NOT (
        original.proposed_type = ANY(personal_types) AND kind = ANY(personal_types)
        AND owner_action AND event_role = 'none' AND disposition = 'confirm'
        AND frame->'attributed' = 'false'::jsonb
      ) THEN
        RAISE EXCEPTION 'This correction changes the purpose or ownership of the capture.' USING ERRCODE = 'PT400';
      END IF;
      IF kind = 'budget'
        OR (p_input ? 'direction' AND p_input->>'direction' IS DISTINCT FROM original.extracted->>'direction') THEN
        RAISE EXCEPTION 'Review this financial operation in Wealth.' USING ERRCODE = 'PT400';
      END IF;
      -- Reported speech may stay a note. Income can be paid by another
      -- person when the stored frame explicitly identifies the owner as recipient.
      IF kind <> 'note' AND (
        frame->'attributed' <> 'false'::jsonb OR frame->'negative' <> 'false'::jsonb
        OR frame->>'modality' = 'conditional'
        OR (kind = ANY(personal_types) AND event_role <> 'none' AND NOT (
          kind = 'goal' AND (
            (event_role='target' AND original.extracted->>'category' IS NOT DISTINCT FROM 'savings_target'
              AND frame->>'modality' IN ('actual','planned'))
            OR (event_role='contribution' AND original.extracted->>'category' IS NOT DISTINCT FROM 'savings'
              AND frame->>'modality'='actual' AND original.amount IS NOT NULL
              AND coalesce(p_input->>'title',original.title)=original.title)
          )))
        OR (NOT owner_action AND NOT (kind = 'income' AND frame->>'recipient' IS NOT DISTINCT FROM 'owner'
          AND frame->>'ownership' IS NOT DISTINCT FROM 'recipient'))
      ) THEN
        RAISE EXCEPTION 'No verified owner action for this record.' USING ERRCODE = 'PT400';
      END IF;
      IF (kind IN ('expense','income','debt') AND frame->>'modality' <> 'actual')
        OR (kind IN ('expense','income','expected') AND event_role <> kind)
        OR (kind = 'bill' AND event_role NOT IN ('obligation','bill'))
        OR (kind = 'debt' AND NOT (
          (event_role = 'balance' AND p_input->>'debtMovement' IS NOT DISTINCT FROM 'existing')
          OR (event_role = 'origination' AND p_input->>'debtMovement' IS NOT DISTINCT FROM 'new')
        )) THEN
        RAISE EXCEPTION 'The proposed financial effect does not match the capture.' USING ERRCODE = 'PT400';
      END IF;

      -- V2 stores the question text but no separate reason code. Fail closed
      -- on unknown prompts, including duplicate warnings on otherwise valid loans.
      IF disposition = 'blocked' THEN
        IF kind <> 'debt' OR question IS DISTINCT FROM (CASE event_role
          WHEN 'balance' THEN 'Match the existing debt in Wealth. This must not create another loan.'
          WHEN 'origination' THEN 'Record this loan in Wealth. Dump cannot guarantee a single cash movement on concurrent retries.'
        END) THEN
          RAISE EXCEPTION 'This action cannot be filed from Dump.' USING ERRCODE = 'PT400';
        END IF;
      ELSIF disposition = 'clarify' OR question IS NOT NULL THEN
        IF (CASE
          WHEN question = 'Enter the savings goal amount in NGN before confirming.' THEN
            kind = 'goal' AND event_role = 'target' AND original.amount IS NULL
              AND jsonb_typeof(p_input->'amount') = 'number'
          WHEN question = 'Enter the amount in NGN before confirming.' THEN
            kind IN ('expense','income','bill','expected','debt') AND original.amount IS NULL
              AND jsonb_typeof(p_input->'amount') = 'number'
          WHEN question = 'Who is the loan with?' THEN
            kind = 'debt' AND jsonb_typeof(p_input->'counterparty') = 'string'
              AND nullif(btrim(p_input->>'counterparty'),'') IS NOT NULL
          WHEN question = 'Confirm this is a one-time upcoming payment.' THEN
            kind = 'expected' AND p_input->>'frequency' = 'one_off'
          WHEN question IN ('Which date applies? Choose a date and type before confirming.',
               'Is the date firm or still tentative?',
               'Supply the capture date and timezone before resolving this date.') THEN
            kind IN ('task','assignment','goal') AND p_input->>'eventDate' IS NOT NULL
              AND p_input->>'dateCertainty' IN ('confirmed','tentative')
          ELSE false
        END) IS NOT TRUE THEN
          RAISE EXCEPTION 'Resolve the original question before filing.' USING ERRCODE = 'PT400';
        END IF;
      END IF;
    END;
  END IF;
  item := original;
  item.title := btrim(coalesce(p_input->>'title', original.title));
  amount := CASE WHEN p_input ? 'amount' THEN (p_input->>'amount')::numeric ELSE original.amount END;
  item.course_code := coalesce(p_input->>'courseCode', original.course_code);
  item.event_date := CASE WHEN p_input ? 'eventDate' THEN (p_input->>'eventDate')::date ELSE original.event_date END;
  item.date_certainty := CASE WHEN item.event_date IS NULL THEN 'unknown' ELSE coalesce(p_input->>'dateCertainty', original.date_certainty) END;
  item.extracted := original.extracted || coalesce((SELECT jsonb_object_agg(key, value)
    FROM jsonb_each(p_input) WHERE key IN ('category','frequency','weekday','counterparty','debtKind','debtMovement','direction','wealthCategory','venue')
      AND value <> 'null'::jsonb), '{}'::jsonb);
  IF p_input ? 'dateRole' AND kind = 'task' THEN
    IF p_input->>'dateRole' NOT IN ('deadline','scheduled') THEN
      RAISE EXCEPTION 'Invalid task date role' USING ERRCODE = '22023';
    END IF;
    item.extracted := item.extracted || jsonb_build_object('dateRole', p_input->>'dateRole');
  END IF;
  IF kind NOT IN ('task','assignment','expense','income','goal','note','bill','budget','expected','debt')
    OR length(item.title) NOT BETWEEN 1 AND 255 OR length(item.course_code) > 20
    OR item.date_certainty NOT IN ('confirmed','tentative','unknown')
    OR (item.event_date IS NOT NULL AND NOT isfinite(item.event_date))
    OR (amount IS NOT NULL AND NOT (amount > 0 AND amount <= 100000000 AND amount = trunc(amount, 2))) THEN
    RAISE EXCEPTION 'Invalid filing details or amount precision' USING ERRCODE = '22023';
  END IF;
  -- Assign the exact amount only after validating it, before the column typmod can round.
  item.amount := amount;
  frequency := item.extracted->>'frequency';
  IF item.extracted->>'weekday' ~ '^[0-6]$' THEN weekday := (item.extracted->>'weekday')::integer; END IF;
  wealth_category := coalesce(item.extracted->>'wealthCategory', 'Other');
  capture_time := original.created_at;
  BEGIN
    capture_time := coalesce(nullif(original.extracted #>> '{semantic,capturedAt}', '')::timestamptz, capture_time);
  EXCEPTION WHEN OTHERS THEN
    capture_time := original.created_at;
  END;
  capture_zone := CASE
    WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=original.extracted #>> '{semantic,timezone}')
      THEN original.extracted #>> '{semantic,timezone}'
    ELSE crystrack_assignments.zone(owner_id)
  END;
  IF item.date_certainty = 'confirmed' AND item.event_date IS NOT NULL THEN
    event_time := (item.event_date + time '12:00') AT TIME ZONE capture_zone;
    IF (event_time AT TIME ZONE capture_zone)::date IS DISTINCT FROM item.event_date THEN
      RAISE EXCEPTION 'Choose a valid day in the capture timezone.' USING ERRCODE='PT400';
    END IF;
  END IF;
  movement_time := CASE
    WHEN item.event_date IS NULL OR item.event_date=(capture_time AT TIME ZONE capture_zone)::date THEN capture_time
    ELSE event_time END;

  IF kind IN ('expense','income','bill','budget','expected','debt') OR (kind = 'goal' AND item.extracted->>'category' IN ('savings','savings_target')) THEN
    IF coalesce(item.currency, 'NGN') <> 'NGN' THEN
      RAISE EXCEPTION 'This amount is in a foreign currency. Use the currency-aware Wealth entry flow.' USING ERRCODE = '22023';
    END IF;
    IF amount IS NULL THEN RAISE EXCEPTION 'Add a valid positive amount before confirming money.' USING ERRCODE = '22023'; END IF;
  END IF;

  IF kind = 'goal' AND item.extracted->>'category' = 'savings_target' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(owner_id::text, 7));
    IF EXISTS (SELECT FROM public.finance_targets WHERE user_id=owner_id AND status='active'
               AND lower(btrim(title))=lower(item.title)) THEN
      RAISE EXCEPTION 'This savings goal already exists. Review it in Wealth.' USING ERRCODE='PT409';
    END IF;
    INSERT INTO public.finance_targets(id,user_id,title,target_amount,current_amount,deadline)
      VALUES (p_id,owner_id,item.title,amount,0,event_time);
    destination := 'finance_target'; message := 'Savings goal created. No money moved.';
  ELSIF kind IN ('expense','income') OR (kind = 'goal' AND item.extracted->>'category' = 'savings') THEN
    IF movement_time IS NULL OR (item.event_date IS NOT NULL AND item.date_certainty <> 'confirmed') OR movement_time > now() THEN
      RAISE EXCEPTION 'Confirm the date this money actually moved.' USING ERRCODE='PT400';
    END IF;
    -- Same owner lock as wealth_write_entry, always before taking a target row lock.
    PERFORM pg_advisory_xact_lock(hashtextextended(owner_id::text, 7));
    IF EXISTS (SELECT 1 FROM public.money_entries WHERE id = p_id) THEN
      RAISE EXCEPTION 'An earlier filing needs reconciliation before retry' USING ERRCODE = 'PT409';
    END IF;
    IF kind = 'goal' THEN
      BEGIN
        SELECT id INTO STRICT target_id FROM public.finance_targets
          WHERE user_id = owner_id AND status = 'active' AND lower(btrim(title))=lower(original.title)
          FOR UPDATE;
      EXCEPTION WHEN no_data_found OR too_many_rows THEN
        RAISE EXCEPTION 'No unique active savings goal matches. Choose the intended goal in Wealth.' USING ERRCODE='PT400';
      END;
      PERFORM crystrack_dump_filing.submit_money_entry(owner_id, p_id, 'saving', amount,
        movement_time, 'dump', 'Savings', item.title, target_id);
      destination := 'savings_contribution'; message := 'Filed as savings into your Wealth target.';
    ELSE
      PERFORM crystrack_dump_filing.submit_money_entry(owner_id, p_id, kind, amount,
        movement_time, 'dump', item.extracted->>'category',
        item.title || CASE WHEN item.course_code IS NULL THEN '' ELSE ' (' || item.course_code || ')' END, NULL);
      destination := 'money_entry';
    END IF;
  ELSIF kind = 'goal' THEN
    IF frequency = 'daily' OR (frequency = 'weekly' AND weekday IS NOT NULL) THEN
      checkin := jsonb_build_object('frequency', frequency, 'days', CASE WHEN frequency = 'daily' THEN '[]'::jsonb ELSE jsonb_build_array(weekday) END,
        'time', '20:00', 'channels', jsonb_build_array('push'));
    END IF;
    INSERT INTO public.goals(id,user_id,title,description,deadline,category,status,checkin_config)
      VALUES (p_id,owner_id,item.title,CASE WHEN frequency IS NOT NULL AND checkin IS NULL THEN 'Repeats ' || frequency || ' — from a dump.' END,
        event_time,coalesce(item.extracted->>'category', item.course_code),'active',
        coalesce(checkin,'{"frequency":"weekly","days":[],"time":"20:00","channels":["push"]}'::jsonb));
    destination := 'goal';
  ELSIF kind = 'assignment' THEN
    IF item.date_certainty = 'confirmed' AND item.event_date IS NOT NULL THEN
      saved_zone := crystrack_assignments.zone(owner_id);
      event_time := (item.event_date + time '12:00') AT TIME ZONE saved_zone;
      IF (event_time AT TIME ZONE saved_zone)::date IS DISTINCT FROM item.event_date THEN
        RAISE EXCEPTION 'Choose a valid day in your scheduling timezone.' USING ERRCODE = '22023';
      END IF;
      PERFORM public.assignment_mutate('create', p_id, NULL, jsonb_build_object('title', item.title, 'description', NULL,
        'deadline', event_time, 'priority', 'medium', 'category', item.course_code,
        'reminder_config', '{"enabled":true,"channels":["push"],"offsetMinutes":[1440,120]}'::jsonb, 'timezone', saved_zone));
      destination := 'assignment';
    ELSE
      destination := 'dump_item_watchlist'; message := 'No date announced yet — on your watchlist, no deadline invented.';
    END IF;
  ELSIF kind = 'task' THEN
    IF item.event_date IS NOT NULL AND item.date_certainty IN ('confirmed','tentative')
      AND coalesce(frequency, 'one_off') IN ('one_off','') THEN
      PERFORM public.file_dated_task(p_id, jsonb_build_object(
        'title', item.title, 'course_code', item.course_code, 'event_date', item.event_date,
        'date_certainty', item.date_certainty,
        'dateRole', coalesce(item.extracted->>'dateRole', 'scheduled'),
        'answered', original.extracted->>'question' IS NULL OR p_input->>'correctedType' IS NOT NULL));
      destination := 'task';
    ELSE
    schedule_days := CASE WHEN frequency = 'daily' THEN ARRAY[0,1,2,3,4,5,6]
                        WHEN frequency = 'weekly' AND weekday IS NOT NULL THEN ARRAY[weekday] END;
    INSERT INTO public.recurring_tasks(id,user_id,title,description,category,active)
      VALUES (p_id,owner_id,item.title,CASE WHEN frequency IS NOT NULL AND schedule_days IS NULL
        THEN 'Repeats ' || frequency || ' — from a dump.' || CASE WHEN item.event_date IS NULL THEN '' ELSE ' Stated date: ' || item.event_date || ' (not scheduled).' END END,
        item.extracted->>'category',true);
    IF schedule_days IS NOT NULL THEN
      INSERT INTO public.task_schedules(task_id,weekday) SELECT p_id,d FROM unnest(schedule_days) d;
    END IF;
    destination := 'task';
    END IF;
  ELSIF kind = 'note' THEN
    INSERT INTO public.notes(id,user_id,title,body,course_code,source)
      VALUES (p_id,owner_id,item.title,item.raw_segment,item.course_code,'dump');
    destination := 'note'; message := 'Filed in Notes — searchable.';
  ELSIF kind = 'bill' THEN
    saved_zone := crystrack_budgets.zone(owner_id);
    IF event_time IS NULL OR coalesce(frequency,'') NOT IN ('weekly','monthly','quarterly','yearly') THEN
      RAISE EXCEPTION 'Confirm the first due date and repeat schedule before creating a bill.' USING ERRCODE='PT400';
    END IF;
    PERFORM public.wealth_bill_mutate('create', p_id, 0, p_id, saved_zone, jsonb_build_object(
      'title', left(item.title,120), 'category',wealth_category,'merchant',NULL,'amount',amount::text,'frequency',frequency,
      'firstDue',item.event_date, 'endDate',NULL,'reminderEnabled',false));
    destination := 'wealth_recurring_bill';
  ELSIF kind = 'budget' THEN
    saved_zone := crystrack_budgets.zone(owner_id);
    budget_month := date_trunc('month', crystrack_budgets.clock() AT TIME ZONE saved_zone)::date;
    -- Same lock order as the budget RPC: owner lock before looking up a revision.
    PERFORM pg_advisory_xact_lock(hashtextextended(owner_id::text,36));
    SELECT * INTO budget FROM public.wealth_monthly_budgets WHERE user_id=owner_id AND month=budget_month AND category=wealth_category;
    IF budget.active AND budget.limit_amount = amount THEN destination_id := budget.id;
    ELSE
      filed := public.wealth_budget_mutate('set',budget_month,wealth_category,amount::text,coalesce(budget.revision,0),p_id,saved_zone);
      destination_id := (filed->>'id')::uuid;
    END IF;
    destination := 'wealth_monthly_budget';
  ELSIF kind = 'expected' THEN
    IF coalesce(item.extracted->>'direction','') NOT IN ('income','expense') THEN
      RAISE EXCEPTION 'Confirm whether this expected amount is money in or money out.' USING ERRCODE='PT400';
    END IF;
    IF frequency IS NULL OR frequency NOT IN ('one_off','weekly','monthly','quarterly','yearly','irregular') THEN frequency := 'one_off'; END IF;
    INSERT INTO public.wealth_expected_flows(id,user_id,direction,title,category,amount_min,frequency,expected_on,timing_hint,note)
      VALUES (p_id,owner_id,coalesce(item.extracted->>'direction','income'),item.title,wealth_category,amount,frequency,event_time,
        CASE WHEN item.date_certainty <> 'confirmed' THEN 'Date tentative — from a dump.' END,'From a dump.');
    destination := 'wealth_expected_flow';
  ELSIF kind = 'debt' THEN
    IF jsonb_typeof(item.extracted->'counterparty') IS DISTINCT FROM 'string'
      OR length(btrim(coalesce(item.extracted->>'counterparty',''))) NOT BETWEEN 1 AND 255 THEN
      RAISE EXCEPTION 'Add who this debt is with before confirming.' USING ERRCODE = '22023';
    END IF;
    IF coalesce(item.extracted->>'debtKind','') NOT IN ('receivable','liability')
      OR coalesce(item.extracted->>'debtMovement','') NOT IN ('existing','new') THEN
      RAISE EXCEPTION 'Confirm who owes this and whether the money has already moved.' USING ERRCODE='PT400';
    END IF;
    IF item.extracted->>'debtMovement'='new'
      AND (movement_time IS NULL OR movement_time>now()
        OR (item.event_date IS NOT NULL AND item.date_certainty<>'confirmed')) THEN
      RAISE EXCEPTION 'Confirm the date this money actually moved.' USING ERRCODE='PT400';
    END IF;
    movement_flow:=CASE WHEN item.extracted->>'debtKind'='receivable' THEN 'lend' ELSE 'borrow' END;
    PERFORM pg_advisory_xact_lock(hashtextextended(owner_id::text, 7));
    SELECT * INTO existing_debt FROM public.wealth_debts
      WHERE user_id=owner_id AND note LIKE 'From dump ' || p_id || ':%' FOR UPDATE;
    IF FOUND THEN
      IF existing_debt.kind<>item.extracted->>'debtKind'
        OR existing_debt.counterparty<>item.extracted->>'counterparty'
        OR existing_debt.original_amount<>amount THEN
        RAISE EXCEPTION 'An earlier debt has different details and needs review.' USING ERRCODE='PT409';
      END IF;
      SELECT count(*) INTO existing_debt_entries FROM public.money_entries
        WHERE user_id=owner_id AND debt_id=existing_debt.id;
      IF item.extracted->>'debtMovement'='new' AND (existing_debt_entries<>1 OR NOT EXISTS (
        SELECT 1 FROM public.money_entries m WHERE m.user_id=owner_id AND m.debt_id=existing_debt.id
          AND m.flow_kind=movement_flow AND m.amount=existing_debt.original_amount)) THEN
        RAISE EXCEPTION 'An earlier debt movement needs reconciliation before retry.' USING ERRCODE='PT409';
      ELSIF item.extracted->>'debtMovement'='existing' AND existing_debt_entries<>0 THEN
        RAISE EXCEPTION 'This existing debt already has a cash movement; review it in Wealth.' USING ERRCODE='PT409';
      END IF;
      destination_id:=existing_debt.id;
    ELSIF item.extracted->>'debtMovement'='existing' THEN
      INSERT INTO public.wealth_debts(id,user_id,kind,counterparty,original_amount,outstanding_amount,due_date,note)
        VALUES (p_id,owner_id,item.extracted->>'debtKind',item.extracted->>'counterparty',amount,amount,
          CASE WHEN item.date_certainty='confirmed' THEN event_time END,'From dump ' || p_id || ': ' || item.title);
      destination_id:=p_id;
    ELSE
      IF EXISTS (SELECT 1 FROM public.money_entries WHERE id=p_id) THEN
        RAISE EXCEPTION 'An earlier money movement needs reconciliation before retry.' USING ERRCODE='PT409';
      END IF;
      INSERT INTO public.wealth_debts(id,user_id,kind,counterparty,original_amount,outstanding_amount,due_date,note)
        VALUES (p_id,owner_id,item.extracted->>'debtKind',item.extracted->>'counterparty',amount,amount,
          NULL,'From dump ' || p_id || ': ' || item.title);
      INSERT INTO public.money_entries(id,user_id,type,flow_kind,amount,date,source,category,note,debt_id)
        VALUES (p_id,owner_id,'transfer',movement_flow,amount,movement_time,item.extracted->>'counterparty','Debt',
          'From dump ' || p_id || ': ' || item.title,p_id);
      -- The Wealth AFTER trigger may already have written the canonical event.
      INSERT INTO public.activity_events(user_id,type,entity_type,entity_id,metadata_json)
      SELECT owner_id,'finance_entry','finance',p_id,
        jsonb_build_object('title',item.title,'amount',amount::text,'flowKind',movement_flow)
      WHERE NOT EXISTS (SELECT FROM public.activity_events a WHERE a.user_id=owner_id
        AND a.type='finance_entry' AND a.entity_type='finance' AND a.entity_id=p_id);
      destination_id:=p_id;
    END IF;
    message:=CASE WHEN item.extracted->>'debtMovement'='existing'
      THEN 'Filed as an existing debt without adding a cash movement.'
      ELSE 'Filed as new borrowing or lending with one matching cash movement.' END;
    destination := 'wealth_debt';
  END IF;
  IF destination IS NULL OR destination_id IS NULL THEN RAISE EXCEPTION 'Filing destination unavailable' USING ERRCODE = '22023'; END IF;

  proposed := crystrack_dump_filing.snapshot(original, original.proposed_type) || jsonb_build_object(
    'rawSegment', original.raw_segment, 'currency', original.currency, 'confidence', original.confidence,
    'durationHours', original.extracted->'durationHours','question',original.extracted->'question','reasons',original.reasons);
  corrected := crystrack_dump_filing.snapshot(item, kind);
  SELECT coalesce(jsonb_agg(k ORDER BY k), '[]'::jsonb) INTO changed FROM jsonb_object_keys(corrected) k
    WHERE proposed->k IS DISTINCT FROM corrected->k;
  IF jsonb_array_length(changed) > 0 OR original.extracted->>'question' IS NOT NULL THEN
    INSERT INTO public.dump_corrections(dump_item_id,user_id,proposed_type,corrected_type,proposed,corrected)
      VALUES (p_id,owner_id,original.proposed_type,kind,proposed,corrected || jsonb_build_object('changedFields',changed));
  END IF;
  UPDATE public.dump_items SET status='confirmed', final_type=kind, title=item.title, amount=item.amount,
    course_code=item.course_code, event_date=item.event_date, date_certainty=item.date_certainty, extracted=item.extracted,
    created_record_type=destination, created_record_id=destination_id, reviewed_at=now()
    WHERE id=p_id AND user_id=owner_id RETURNING * INTO item;
  result := jsonb_build_object('item',to_jsonb(item),'note',message,'changedFields',changed,'proposedSnapshot',proposed,
    'recordingFirmDate',transition_name='firm_date');
  INSERT INTO crystrack_dump_filing.receipts VALUES (owner_id,p_id,transition_name,p_input,result - 'proposedSnapshot');
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.dump_item_file(uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dump_item_file(uuid,jsonb) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
