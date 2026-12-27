BEGIN;

-- Allocation is an internal reassignment of already-recorded savings. It is
-- deliberately separate from money_entries: no deposit, withdrawal, or
-- History finance event is created by moving money between buckets.
CREATE TABLE public.savings_goal_allocation_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  request_id uuid NOT NULL,
  target_id uuid NOT NULL REFERENCES public.finance_targets(id) ON DELETE CASCADE,
  amount numeric NOT NULL CHECK (amount > 0 AND amount = round(amount, 2)),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, request_id)
);

CREATE TABLE public.savings_goal_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES public.savings_goal_allocation_requests(id) ON DELETE CASCADE,
  source_entry_id uuid NOT NULL REFERENCES public.money_entries(id) ON DELETE RESTRICT,
  amount numeric NOT NULL CHECK (amount > 0 AND amount = round(amount, 2)),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (request_id, source_entry_id)
);

CREATE INDEX savings_goal_allocations_source_idx
  ON public.savings_goal_allocations(source_entry_id);

CREATE INDEX savings_goal_allocation_requests_target_idx
  ON public.savings_goal_allocation_requests(target_id);

ALTER TABLE public.savings_goal_allocation_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.savings_goal_allocations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.savings_goal_allocation_requests FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.savings_goal_allocations FROM PUBLIC, anon, authenticated;

-- Once any part of a ledger contribution has been allocated, its financial
-- identity cannot be changed underneath the allocation. Deleting the goal
-- cascades its allocation records, after which the original entry is editable
-- again. The owner lock makes this check serialize with allocation requests.
CREATE OR REPLACE FUNCTION public.guard_allocated_savings_source()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uid uuid := auth.uid();
  owner_id uuid;
  entry_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    owner_id := OLD.user_id;
    entry_id := OLD.id;
  ELSE
    owner_id := NEW.user_id;
    entry_id := NEW.id;
  END IF;

  IF uid IS NULL OR owner_id IS DISTINCT FROM uid THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(uid::text, 7));

  IF EXISTS (
    SELECT 1
    FROM public.savings_goal_allocations a
    WHERE a.source_entry_id = entry_id
  ) THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'This saving is allocated to a goal. Reassign it before editing or deleting the original contribution.'
        USING ERRCODE = '23514';
    ELSIF NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.amount IS DISTINCT FROM OLD.amount
       OR NEW.type IS DISTINCT FROM OLD.type
       OR NEW.flow_kind IS DISTINCT FROM OLD.flow_kind
       OR NEW.target_id IS DISTINCT FROM OLD.target_id
       OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at
       OR NEW.date IS DISTINCT FROM OLD.date THEN
      RAISE EXCEPTION 'This saving is allocated to a goal. Reassign it before editing or deleting the original contribution.'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_allocated_savings_source() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER savings_allocation_source_guard
BEFORE UPDATE OR DELETE ON public.money_entries
FOR EACH ROW EXECUTE FUNCTION public.guard_allocated_savings_source();

-- Allocate existing, unassigned saving entries to a goal. The request receipt
-- makes retries idempotent. The owner-wide Wealth lock is acquired before
-- locking the target and source entries, matching the existing ledger writer.
CREATE OR REPLACE FUNCTION public.allocate_general_savings(
  p_target_id uuid,
  p_amount numeric,
  p_request_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uid uuid := auth.uid();
  prior public.savings_goal_allocation_requests;
  goal_row public.finance_targets;
  source_row record;
  saved_balance numeric := 0;
  assigned_balance numeric := 0;
  general_available numeric := 0;
  already_allocated numeric := 0;
  source_available numeric := 0;
  remaining numeric := 0;
  allocation_amount numeric := 0;
  receipt public.savings_goal_allocation_requests;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;
  IF p_target_id IS NULL OR p_request_id IS NULL OR p_amount IS NULL
     OR p_amount::text IN ('NaN', 'Infinity', '-Infinity')
     OR p_amount <= 0 OR p_amount <> round(p_amount, 2) THEN
    RAISE EXCEPTION 'Enter a valid positive amount with at most two decimal places.'
      USING ERRCODE = 'PT400';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(uid::text, 7));

  SELECT * INTO prior
  FROM public.savings_goal_allocation_requests
  WHERE user_id = uid AND request_id = p_request_id
  FOR UPDATE;

  IF FOUND THEN
    IF prior.target_id IS DISTINCT FROM p_target_id OR prior.amount IS DISTINCT FROM p_amount THEN
      RAISE EXCEPTION 'This allocation request changed. Start a new allocation.'
        USING ERRCODE = 'PT409';
    END IF;
    RETURN jsonb_build_object(
      'requestId', prior.request_id,
      'targetId', prior.target_id,
      'amount', prior.amount::text,
      'replayed', true
    );
  END IF;

  SELECT * INTO goal_row
  FROM public.finance_targets
  WHERE id = p_target_id AND user_id = uid AND status = 'active'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Choose an active savings goal.'
      USING ERRCODE = 'PT404';
  END IF;

  -- Match the Wealth summary: total recorded savings less the balances already
  -- assigned to active goals. General savings is the unallocated remainder.
  SELECT coalesce(sum(
    CASE coalesce(e.flow_kind, e.type::text)
      WHEN 'saving' THEN e.amount
      WHEN 'savings_release' THEN -e.amount
      ELSE 0
    END
  ), 0)
  INTO saved_balance
  FROM public.money_entries e
  WHERE e.user_id = uid;

  SELECT coalesce(sum(t.current_amount), 0)
  INTO assigned_balance
  FROM public.finance_targets t
  WHERE t.user_id = uid AND t.status = 'active';

  general_available := greatest(0, saved_balance - assigned_balance);
  IF p_amount > general_available THEN
    RAISE EXCEPTION 'The amount exceeds your available General savings.'
      USING ERRCODE = 'PT400';
  END IF;

  INSERT INTO public.savings_goal_allocation_requests(user_id, request_id, target_id, amount)
  VALUES (uid, p_request_id, p_target_id, p_amount)
  RETURNING * INTO receipt;

  remaining := p_amount;

  -- Consume unallocated saving contributions in a stable FIFO order. Each
  -- source may be split across multiple goals without altering its ledger row.
  FOR source_row IN
    SELECT e.id, e.amount
    FROM public.money_entries e
    WHERE e.user_id = uid
      AND e.target_id IS NULL
      AND e.deleted_at IS NULL
      AND coalesce(e.flow_kind, e.type::text) = 'saving'
    ORDER BY e.date, e.created_at, e.id
    FOR UPDATE
  LOOP
    SELECT coalesce(sum(a.amount), 0)
    INTO already_allocated
    FROM public.savings_goal_allocations a
    WHERE a.source_entry_id = source_row.id;

    source_available := source_row.amount - already_allocated;
    IF source_available > 0 THEN
      allocation_amount := least(source_available, remaining);
      INSERT INTO public.savings_goal_allocations(request_id, source_entry_id, amount)
      VALUES (receipt.id, source_row.id, allocation_amount);
      remaining := remaining - allocation_amount;
      EXIT WHEN remaining = 0;
    END IF;
  END LOOP;

  IF remaining > 0 THEN
    RAISE EXCEPTION 'General savings could not be reconciled to active contribution records. Refresh Wealth and try again.'
      USING ERRCODE = 'PT409';
  END IF;

  -- This is an allocation, not a new ledger entry. Update only goal progress;
  -- target_amount and the actual total saved remain unchanged.
  UPDATE public.finance_targets
  SET current_amount = coalesce(current_amount, 0) + p_amount
  WHERE id = p_target_id AND user_id = uid AND status = 'active';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Savings goal is no longer available.'
      USING ERRCODE = 'PT404';
  END IF;

  RETURN jsonb_build_object(
    'requestId', p_request_id,
    'targetId', p_target_id,
    'amount', p_amount::text,
    'replayed', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.allocate_general_savings(uuid, numeric, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.allocate_general_savings(uuid, numeric, uuid) TO authenticated;

COMMIT;
