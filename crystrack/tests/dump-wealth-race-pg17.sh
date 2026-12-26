#!/usr/bin/env bash
# Disposable PostgreSQL 17 race: Dump filing versus the real direct ledger INSERT path.
set -euo pipefail
cd "$(dirname "$0")"
container=crystrack-v3-phase4-pg17
db=ct_dump_race_$$
docker exec "$container" createdb -U postgres -T crystrack_pr130_phase5_final2 "$db"
trap 'docker exec "$container" dropdb -U postgres "$db"' EXIT
sql(){ docker exec -i "$container" psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d "$db"; }
sql < ../src/db/migrations/0045_dump_transactional_filing.sql
sql < ../src/db/migrations/0048_owner_money_lock_order.sql
claims="SET request.jwt.claims='{\"sub\":\"f5a50000-0000-4000-8000-000000000001\",\"role\":\"authenticated\"}';"
owner="$claims SET ROLE authenticated;"
card="select id from dump_items where dump_id='f5a50000-0000-4000-8000-000000000011' and position="
{
  echo BEGIN\;
  cat wealth-guards-pg17.sql
  sed -n '/^SET LOCAL request.jwt.claims=.*000002"/,/^SET LOCAL ROLE authenticated/p' dump-savings-pg17.sql
  echo "$owner"
  echo "select public.dump_item_file(($card 801),'{\"action\":\"confirm\"}') is not null; commit;"
} | sql

# The direct authenticated PostgREST route inserts into money_entries. Its CSV
# BEFORE trigger must take the shared owner lock before wealth_guard takes seed 7.
sql <<SQL &
BEGIN;
$claims
SET LOCAL statement_timeout='20s';
SELECT crystrack_csv.lock_owner('f5a50000-0000-4000-8000-000000000001');
SET LOCAL ROLE authenticated;
DO \$\$ BEGIN
  FOR attempt IN 1..400 LOOP
    IF EXISTS (SELECT FROM pg_locks WHERE NOT granted
      AND pg_backend_pid()=ANY(pg_blocking_pids(pid))) THEN RETURN; END IF;
    PERFORM pg_sleep(.025);
  END LOOP;
  RAISE EXCEPTION 'Dump did not wait on the direct writer owner lock';
END \$\$;
INSERT INTO public.money_entries(id,user_id,type,flow_kind,amount,date,source,category,note,target_id)
VALUES(gen_random_uuid(),auth.uid(),'saving','saving',1200,now(),
  'Direct REST race','Savings','Concurrent owner-lock rehearsal',($card 801));
COMMIT;
SQL
writer=$!
for i in {1..100}; do
  if [[ $(echo "select count(*) from pg_locks where locktype='advisory' and granted" | sql) != 0 ]]; then break; fi
  sleep .05
done
sql <<SQL
$owner
SET statement_timeout='25s';
SELECT dump_item_file(($card 802),'{"action":"confirm"}')->>'replayed';
SQL
wait "$writer"
sql <<SQL
$owner
DO \$\$ BEGIN
 IF (select current_amount from finance_targets where id=($card 801)) IS DISTINCT FROM 6200
 OR (select array_agg(amount order by amount) from money_entries where target_id=($card 801)) IS DISTINCT FROM ARRAY[1200,5000]::numeric[]
 OR EXISTS(select from money_entries m where target_id=($card 801) and
   (select count(*) from activity_events a where a.type='finance_entry' and a.entity_id=m.id)<>1)
 THEN RAISE EXCEPTION 'Unexpected concurrent effects'; END IF;
 RAISE NOTICE 'PASS direct REST 1200 + Dump 5000 = 6200; one event per ledger row';
END \$\$;
SQL
