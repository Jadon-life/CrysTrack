-- Global per-owner lock order for money-entry writers.
-- wealth_guard() owns seed 7. CSV and recurring-bill paths can execute before
-- that trigger in PostgreSQL's trigger order, so acquire the Wealth owner lock
-- before either subsystem lock. This serializes every same-owner ledger writer
-- before any resource-specific locks are taken.
BEGIN;

CREATE OR REPLACE FUNCTION crystrack_bills.lock_owner(u uuid)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF u IS NULL THEN RAISE EXCEPTION 'Unauthorized' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(u::text,7));
  PERFORM pg_advisory_xact_lock(hashtextextended(u::text,38));
  INSERT INTO crystrack_bills.states(user_id) VALUES(u) ON CONFLICT DO NOTHING;
END $$;

CREATE OR REPLACE FUNCTION crystrack_csv.lock_owner(u uuid)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF u IS NULL THEN RAISE EXCEPTION 'Unauthorized' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(u::text,7));
  PERFORM pg_advisory_xact_lock(hashtextextended(u::text,39));
END $$;

COMMIT;
