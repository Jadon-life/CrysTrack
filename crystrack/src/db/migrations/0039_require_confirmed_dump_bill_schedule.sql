-- Candidate only. A guessed first due day or recurrence must never commit.
BEGIN;

CREATE FUNCTION crystrack_dump_filing.require_bill_schedule()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.status = 'confirmed' AND OLD.status IN ('proposed', 'needs_review') AND NEW.final_type = 'bill'
    AND (
      NEW.event_date IS NULL OR NEW.date_certainty IS DISTINCT FROM 'confirmed'
      OR coalesce(NEW.extracted->>'frequency', '') NOT IN ('weekly', 'monthly', 'quarterly', 'yearly')
    ) THEN
    RAISE EXCEPTION 'Confirm the first due date and include a recurring frequency before filing this bill.' USING ERRCODE = 'PT400';
  END IF;
  RETURN NEW;
END;
$$;
-- The guard runs in the filing transaction. Failure also rolls back the
-- bill, its generated occurrences, correction and any transaction receipts.
CREATE TRIGGER require_confirmed_dump_bill_schedule BEFORE UPDATE ON public.dump_items
  FOR EACH ROW EXECUTE FUNCTION crystrack_dump_filing.require_bill_schedule();
REVOKE ALL ON FUNCTION crystrack_dump_filing.require_bill_schedule() FROM PUBLIC, anon, authenticated, service_role;
COMMIT;
