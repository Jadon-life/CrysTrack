-- Candidate only. Guard existing balances without altering any historical rows.
BEGIN;

-- Invoker trigger deliberately distinguishes direct browser/service-role DML
-- from the database-owned transaction in finance_entry_submit.
CREATE FUNCTION crystrack_finance_write.guard_savings_entry()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon', 'service_role') THEN
    IF (TG_OP <> 'INSERT' AND (OLD.type = 'saving' OR OLD.flow_kind IN ('saving','savings_release') OR OLD.target_id IS NOT NULL))
      OR (TG_OP <> 'DELETE' AND (NEW.type = 'saving' OR NEW.flow_kind IN ('saving','savings_release') OR NEW.target_id IS NOT NULL)) THEN
      RAISE EXCEPTION 'Savings entries require the atomic finance writer' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION crystrack_finance_write.guard_target_balance()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon', 'service_role') THEN
    IF (TG_OP = 'INSERT' AND coalesce(NEW.current_amount, 0) <> 0)
      OR (TG_OP = 'UPDATE' AND (NEW.current_amount IS DISTINCT FROM OLD.current_amount OR NEW.user_id IS DISTINCT FROM OLD.user_id))
      OR (TG_OP = 'DELETE' AND (coalesce(OLD.current_amount, 0) <> 0 OR EXISTS (
          SELECT 1 FROM public.money_entries WHERE target_id = OLD.id AND user_id = OLD.user_id))) THEN
      RAISE EXCEPTION 'Savings target balances require the atomic finance writer' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER guard_direct_savings_entries BEFORE INSERT OR UPDATE OR DELETE ON public.money_entries
  FOR EACH ROW EXECUTE FUNCTION crystrack_finance_write.guard_savings_entry();
CREATE TRIGGER guard_direct_target_balances BEFORE INSERT OR UPDATE OR DELETE ON public.finance_targets
  FOR EACH ROW EXECUTE FUNCTION crystrack_finance_write.guard_target_balance();

REVOKE ALL ON FUNCTION public.adjust_target(uuid,numeric), public.increment_target(uuid,numeric)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION crystrack_finance_write.guard_savings_entry(), crystrack_finance_write.guard_target_balance()
  FROM PUBLIC, anon, authenticated, service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
