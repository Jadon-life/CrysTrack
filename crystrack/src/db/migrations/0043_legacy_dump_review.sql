-- Candidate only. Reclassify individual pending cards without replacing a capture
-- or trusting legacy client-provided proposals.
BEGIN;
ALTER TABLE public.dump_items ADD COLUMN legacy_review_version uuid;

CREATE TABLE crystrack_dump_filing.legacy_reviews (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  item_id uuid PRIMARY KEY,
  review_version uuid NOT NULL UNIQUE,
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  original_proposal jsonb NOT NULL,
  FOREIGN KEY (item_id,user_id) REFERENCES public.dump_items(id,user_id) ON DELETE CASCADE
);
ALTER TABLE crystrack_dump_filing.legacy_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON crystrack_dump_filing.legacy_reviews FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.dump_reclassify_pending(p_owner uuid, p_item_id uuid, p_proposal jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  item public.dump_items;
  capture public.dumps;
  proposal public.dump_items;
  version uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' OR p_owner IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO item FROM public.dump_items WHERE id=p_item_id AND user_id=p_owner FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Item not found' USING ERRCODE = 'PT404'; END IF;
  IF item.status NOT IN ('proposed','needs_review') THEN
    RAISE EXCEPTION 'This item is no longer pending' USING ERRCODE = 'PT409';
  END IF;
  SELECT * INTO STRICT capture FROM public.dumps WHERE id=item.dump_id AND user_id=p_owner;
  IF capture.verified_proposals OR item.legacy_review_version IS NOT NULL THEN
    RETURN jsonb_build_object('item',to_jsonb(item),'replayed',true);
  END IF;
  -- An interrupted legacy writer may have created a destination before updating
  -- the card. Leave it untouched, even if the new classifier suggests another type.
  IF item.final_type IS NOT NULL OR item.created_record_id IS NOT NULL OR item.created_record_type IS NOT NULL
    OR EXISTS (SELECT 1 FROM public.money_entries WHERE id=item.id AND user_id=p_owner)
    OR EXISTS (SELECT 1 FROM public.goals WHERE id=item.id AND user_id=p_owner)
    OR EXISTS (SELECT 1 FROM public.assignments WHERE id=item.id AND user_id=p_owner)
    OR EXISTS (SELECT 1 FROM crystrack_assignments.identities WHERE id=item.id AND user_id=p_owner)
    OR EXISTS (SELECT 1 FROM public.recurring_tasks WHERE id=item.id AND user_id=p_owner)
    OR EXISTS (SELECT 1 FROM public.notes WHERE id=item.id AND user_id=p_owner)
    OR EXISTS (SELECT 1 FROM public.wealth_recurring_bills WHERE id=item.id AND user_id=p_owner)
    OR EXISTS (SELECT 1 FROM public.wealth_expected_flows WHERE id=item.id AND user_id=p_owner)
    OR EXISTS (SELECT 1 FROM public.wealth_debts WHERE user_id=p_owner AND (id=item.id OR note LIKE 'From dump ' || item.id || '%'))
    OR EXISTS (SELECT 1 FROM crystrack_bills.requests WHERE user_id=p_owner AND request_id=item.id)
    OR EXISTS (SELECT 1 FROM crystrack_budgets.requests WHERE user_id=p_owner AND request_id=item.id)
    OR EXISTS (SELECT 1 FROM crystrack_finance_write.receipts WHERE user_id=p_owner AND request_id=item.id)
    OR EXISTS (SELECT 1 FROM crystrack_finance_write.commitment_receipts WHERE user_id=p_owner AND request_id=item.id)
    OR EXISTS (SELECT 1 FROM crystrack_dump_filing.receipts WHERE user_id=p_owner AND item_id=item.id)
    OR EXISTS (SELECT 1 FROM public.dump_corrections WHERE user_id=p_owner AND dump_item_id=item.id)
  THEN
    RAISE EXCEPTION 'A previous filing may exist. Keep this card and check its destination.' USING ERRCODE = 'PT409';
  END IF;
  IF jsonb_typeof(p_proposal) IS DISTINCT FROM 'object' OR octet_length(p_proposal::text)>65536
    OR length(trim(item.raw_segment))=0 OR strpos(capture.raw_text,item.raw_segment)=0
    OR p_proposal->>'raw_segment' IS DISTINCT FROM item.raw_segment
    OR EXISTS (SELECT 1 FROM public.dump_items sibling WHERE sibling.dump_id=item.dump_id AND sibling.user_id=p_owner
          AND sibling.id<>item.id AND sibling.raw_segment=item.raw_segment)
  THEN
    RAISE EXCEPTION 'The original reading could not be matched safely' USING ERRCODE = 'PT409';
  END IF;

  proposal := jsonb_populate_record(NULL::public.dump_items,p_proposal);
  version := gen_random_uuid();
  INSERT INTO crystrack_dump_filing.legacy_reviews(user_id,item_id,review_version,original_proposal)
    VALUES(p_owner,item.id,version,to_jsonb(item));
  UPDATE public.dump_items SET proposed_type=proposal.proposed_type,title=proposal.title,amount=proposal.amount,
    currency=proposal.currency,course_code=proposal.course_code,event_date=proposal.event_date,
    date_certainty=proposal.date_certainty,confidence=proposal.confidence,reasons=proposal.reasons,
    extracted=proposal.extracted - 'shadow',status='needs_review',legacy_review_version=version
    WHERE id=item.id AND user_id=p_owner RETURNING * INTO item;
  RETURN jsonb_build_object('item',to_jsonb(item),'replayed',false);
END;
$$;
REVOKE ALL ON FUNCTION public.dump_reclassify_pending(uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dump_reclassify_pending(uuid,uuid,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION crystrack_dump_filing.require_server_proposal()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.status IN ('proposed','needs_review') AND NEW.status = 'confirmed' THEN
    IF NOT EXISTS (SELECT 1 FROM public.dumps WHERE id=OLD.dump_id AND user_id=OLD.user_id AND verified_proposals)
      AND NOT EXISTS (SELECT 1 FROM crystrack_dump_filing.legacy_reviews
        WHERE user_id=OLD.user_id AND item_id=OLD.id AND review_version=OLD.legacy_review_version) THEN
      RAISE EXCEPTION 'Check this capture again before filing. Its original review is unverified.' USING ERRCODE = 'PT400';
    END IF;
    IF OLD.extracted->>'requiresLinkedDebt' = 'true' AND NEW.final_type IN ('expense','income','debt','expected','bill','budget') THEN
      RAISE EXCEPTION 'Record this repayment against the original debt in Wealth.' USING ERRCODE = 'PT400';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- Require an acknowledgment of this exact reclassification. Old tabs and
-- recovery builds can still write ordinary cards with the original RPC shape.
ALTER FUNCTION public.dump_item_file(uuid,jsonb) SET SCHEMA crystrack_dump_filing;
REVOKE ALL ON FUNCTION crystrack_dump_filing.dump_item_file(uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.dump_item_file(p_id uuid, p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  version uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501'; END IF;
  IF p_input->>'action' = 'confirm' THEN
    SELECT legacy_review_version INTO version FROM public.dump_items WHERE id=p_id AND user_id=auth.uid() FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Item not found' USING ERRCODE = 'PT404'; END IF;
    IF (p_input->>'reviewVersion') IS DISTINCT FROM version::text THEN
      RAISE EXCEPTION 'Open and confirm the new reading first.' USING ERRCODE = 'PT409';
    END IF;
  ELSIF p_input ? 'reviewVersion' THEN
    RAISE EXCEPTION 'Invalid review acknowledgment' USING ERRCODE = '22023';
  END IF;
  RETURN crystrack_dump_filing.dump_item_file(p_id,p_input - 'reviewVersion');
END;
$$;
REVOKE ALL ON FUNCTION public.dump_item_file(uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dump_item_file(uuid,jsonb) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
