-- Candidate only. Validate existing owner links without rewriting records.
BEGIN;

ALTER TABLE public.finance_targets ADD CONSTRAINT finance_targets_id_owner_key UNIQUE (id, user_id);
ALTER TABLE public.wealth_debts ADD CONSTRAINT wealth_debts_id_owner_key UNIQUE (id, user_id);
ALTER TABLE public.wealth_expected_flows ADD CONSTRAINT wealth_expected_flows_id_owner_key UNIQUE (id, user_id);
ALTER TABLE public.money_entries
  ADD CONSTRAINT money_entries_owned_target FOREIGN KEY (target_id, user_id)
    REFERENCES public.finance_targets(id, user_id) ON DELETE SET NULL (target_id),
  ADD CONSTRAINT money_entries_owned_debt FOREIGN KEY (debt_id, user_id)
    REFERENCES public.wealth_debts(id, user_id) ON DELETE SET NULL (debt_id),
  ADD CONSTRAINT money_entries_owned_forecast FOREIGN KEY (expected_flow_id, user_id)
    REFERENCES public.wealth_expected_flows(id, user_id) ON DELETE SET NULL (expected_flow_id);
ALTER TABLE public.money_entries
  DROP CONSTRAINT money_entries_target_id_fkey,
  DROP CONSTRAINT money_entries_debt_id_fkey,
  DROP CONSTRAINT money_entries_expected_flow_id_fkey;

CREATE FUNCTION crystrack_finance_write.check_general_release()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  saved numeric;
  reserved numeric;
BEGIN
  -- Authorized restoration can load historical rows in arbitrary order.
  IF NEW.flow_kind IS DISTINCT FROM 'savings_release' OR NEW.target_id IS NOT NULL
    OR auth.uid() IS DISTINCT FROM NEW.user_id THEN RETURN NEW; END IF;
  -- The finance RPC already holds this lock. Repeat it here to protect the
  -- invariant at insertion even for a future database-owned writer.
  PERFORM pg_advisory_xact_lock(hashtextextended('crystrack-finance-entry:' || NEW.user_id::text, 0));
  SELECT coalesce(sum(CASE coalesce(flow_kind, type::text) WHEN 'saving' THEN amount ELSE -amount END), 0)
    INTO saved FROM public.money_entries
    WHERE user_id = NEW.user_id AND coalesce(flow_kind, type::text) IN ('saving', 'savings_release');
  SELECT coalesce(sum(current_amount), 0) INTO reserved FROM public.finance_targets WHERE user_id = NEW.user_id;
  IF saved - reserved < NEW.amount THEN
    RAISE EXCEPTION 'Insufficient general savings balance' USING ERRCODE = 'PT422';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER verify_general_savings_release BEFORE INSERT ON public.money_entries
  FOR EACH ROW EXECUTE FUNCTION crystrack_finance_write.check_general_release();
REVOKE ALL ON FUNCTION crystrack_finance_write.check_general_release() FROM PUBLIC, anon, authenticated, service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
