#!/usr/bin/env bash
# Only a disposable copy of the local Phase 5 PG17 fixture. Keep the source untouched.
set -euo pipefail
cd "$(dirname "$0")"
container=crystrack-v3-phase4-pg17
db=ct_dump_race_$$
docker exec "$container" createdb -U postgres -T crystrack_pr130_phase5_final2 "$db"
trap 'docker exec "$container" dropdb -U postgres "$db"' EXIT
sql(){ docker exec -i "$container" psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d "$db"; }
sql < ../src/db/migrations/0045_dump_transactional_filing.sql
owner="SET ROLE authenticated; SET request.jwt.claims='{\"sub\":\"f5a50000-0000-4000-8000-000000000001\",\"role\":\"authenticated\"}';"
card="select id from dump_items where dump_id='f5a50000-0000-4000-8000-000000000011' and position="
{
 echo BEGIN\;
 cat wealth-guards-pg17.sql
 sed -n '/^SET LOCAL request.jwt.claims=.*000002"/,/^SET LOCAL ROLE authenticated/p' dump-savings-pg17.sql
 echo "$owner"
 echo "select public.dump_item_file(($card 801),'{\"action\":\"confirm\"}') is not null; commit;"
} | sql
# Stop the normal writer just before its INSERT until the Dump transaction
# actually waits for its lock. The previous target-first order deadlocks here.
sql <<SQL &
BEGIN;
$owner
SET LOCAL statement_timeout='20s';
SELECT pg_advisory_xact_lock(hashtextextended(auth.uid()::text,7));
DO \$\$ BEGIN
  WHILE NOT EXISTS (SELECT FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))) LOOP
    PERFORM pg_sleep(.05);
  END LOOP;
END \$\$;
SELECT (wealth_write_entry(null,jsonb_build_object('flowKind','saving','amount',1200,'targetId',($card 801)))).id;
COMMIT;
SQL
writer=$!
for i in {1..100}; do
  if [[ $(echo "select count(*) from pg_locks where database=(select oid from pg_database where datname=current_database()) and locktype='advisory' and granted" | sql) != 0 ]]; then break; fi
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
 RAISE NOTICE 'PASS concurrent 5000 + 1200 = 6200, one event each';
END \$\$;
SQL
