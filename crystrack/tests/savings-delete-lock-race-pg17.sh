#!/usr/bin/env bash
# Disposable PostgreSQL 17 race: funded savings deletion versus direct REST ledger insertion.
set -euo pipefail
cd "$(dirname "$0")"
container=crystrack-v3-phase4-pg17
db=ct_savings_delete_race_$$
docker exec "$container" createdb -U postgres -T crystrack_pr130_phase5_final2 "$db"
trap 'docker exec "$container" dropdb -U postgres "$db"' EXIT
sql(){ docker exec -i "$container" psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d "$db"; }
{
  echo BEGIN\;
  cat wealth-guards-pg17.sql
  echo COMMIT\;
} | sql
sql < ../src/db/migrations/0047_savings_goal_removal.sql
sql < ../src/db/migrations/0048_owner_money_lock_order.sql

owner_id=f5a50000-0000-4000-8000-000000000001
target_id=f5a50000-0000-4000-8000-000000000021
first_entry=f5a50000-0000-4000-8000-000000000022
second_entry=f5a50000-0000-4000-8000-000000000023
claims="SET request.jwt.claims='{\"sub\":\"$owner_id\",\"role\":\"authenticated\"}';"

sql <<SQL
BEGIN;
$claims
INSERT INTO public.finance_targets(id,user_id,title,target_amount,current_amount)
VALUES('$target_id','$owner_id','Lock-order deletion race',10000,0);
INSERT INTO public.money_entries(id,user_id,type,flow_kind,amount,date,source,category,target_id)
VALUES('$first_entry',auth.uid(),'saving','saving',5000,now(),'Initial savings','Savings','$target_id');
CREATE FUNCTION public.test_assert_reversed() RETURNS trigger LANGUAGE plpgsql AS \$\$
BEGIN
  IF OLD.current_amount IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'Funded target was not reversed before delete: %',OLD.current_amount;
  END IF;
  RETURN OLD;
END \$\$;
CREATE TRIGGER zz_assert_reversed BEFORE DELETE ON public.finance_targets
FOR EACH ROW EXECUTE FUNCTION public.test_assert_reversed();
COMMIT;
SQL

# Hold the same owner lock the direct PostgREST trigger path must acquire.
# Start deletion while this transaction holds it; then perform the direct INSERT.
sql <<SQL &
BEGIN;
$claims
SET statement_timeout='20s';
SELECT crystrack_csv.lock_owner('$owner_id');
SET LOCAL ROLE authenticated;
DO \$\$ BEGIN
  FOR attempt IN 1..400 LOOP
    IF EXISTS (SELECT FROM pg_locks WHERE NOT granted
      AND pg_backend_pid()=ANY(pg_blocking_pids(pid))) THEN RETURN; END IF;
    PERFORM pg_sleep(.025);
  END LOOP;
  RAISE EXCEPTION 'Savings deletion did not wait on the direct writer owner lock';
END \$\$;
INSERT INTO public.money_entries(id,user_id,type,flow_kind,amount,date,source,category,target_id)
VALUES('$second_entry',auth.uid(),'saving','saving',1200,now(),
  'Concurrent REST savings','Savings','$target_id');
COMMIT;
SQL
writer=$!
for i in {1..100}; do
  if [[ $(echo "select count(*) from pg_locks where locktype='advisory' and granted" | sql) != 0 ]]; then break; fi
  sleep .05
done

sql <<SQL
BEGIN;
$claims
SET LOCAL ROLE authenticated;
SET LOCAL statement_timeout='25s';
DELETE FROM public.savings_goal_removals WHERE id='$target_id';
COMMIT;
SQL
wait "$writer"

sql <<SQL
DO \$\$ BEGIN
  IF EXISTS(SELECT FROM public.finance_targets WHERE id='$target_id')
    OR (SELECT count(*) FROM public.money_entries WHERE id IN('$first_entry','$second_entry'))<>2
    OR EXISTS(SELECT FROM public.money_entries WHERE id IN('$first_entry','$second_entry') AND target_id IS NOT NULL)
    OR (SELECT sum(amount) FROM public.money_entries WHERE id IN('$first_entry','$second_entry')) IS DISTINCT FROM 6200
    OR EXISTS(SELECT FROM public.money_entries m WHERE m.id IN('$first_entry','$second_entry')
      AND (SELECT count(*) FROM public.activity_events a
        WHERE a.type='finance_entry' AND a.entity_id=m.id)<>1)
  THEN RAISE EXCEPTION 'Deletion/write race lost history or produced incorrect effects'; END IF;
  RAISE NOTICE 'PASS concurrent direct 1200 + funded 5000 deletion: two ledger rows retained, target removed, balance reversed';
END \$\$;
SQL
