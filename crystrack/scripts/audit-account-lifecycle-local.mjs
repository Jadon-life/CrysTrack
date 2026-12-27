/** Catalog-only inventory for the dedicated synthetic stack. Never deletes data. */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { localSql } from './local-supabase.mjs';

export const lifecycleInventorySQL = `BEGIN READ ONLY;
WITH owner_fks AS (
  SELECT ns.nspname AS schema_name, cl.relname AS table_name, c.conname AS constraint_name,
    ARRAY(SELECT a.attname FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
      JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum ORDER BY k.ord) AS owner_columns,
    CASE c.confdeltype WHEN 'a' THEN 'NO ACTION' WHEN 'r' THEN 'RESTRICT'
      WHEN 'c' THEN 'CASCADE' WHEN 'n' THEN 'SET NULL' WHEN 'd' THEN 'SET DEFAULT' END AS delete_action,
    c.condeferrable AS deferrable, c.convalidated AS validated
  FROM pg_constraint c JOIN pg_class cl ON cl.oid=c.conrelid
  JOIN pg_namespace ns ON ns.oid=cl.relnamespace
  WHERE c.contype='f' AND c.confrelid='auth.users'::regclass
), owner_columns AS (
  SELECT n.nspname AS schema_name, c.relname AS table_name, a.attname AS column_name,
    c.relrowsecurity AS rls_enabled,
    EXISTS(SELECT 1 FROM pg_constraint fk WHERE fk.contype='f'
      AND fk.conrelid=c.oid AND fk.confrelid='auth.users'::regclass AND a.attnum=ANY(fk.conkey)) AS direct_auth_fk
  FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
  JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE c.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped
    AND (n.nspname IN ('public','auth','storage') OR n.nspname LIKE 'crystrack_%')
    AND a.attname IN ('user_id','owner_id','owner')
)
SELECT jsonb_build_object(
  'postgresVersion', current_setting('server_version'),
  'directAuthForeignKeys', (SELECT coalesce(jsonb_agg(to_jsonb(f) ORDER BY schema_name,table_name,constraint_name),'[]'::jsonb) FROM owner_fks f),
  'restrictiveAuthForeignKeys', (SELECT count(*) FROM owner_fks WHERE delete_action IN ('NO ACTION','RESTRICT')),
  'ownerColumnCandidates', (SELECT coalesce(jsonb_agg(to_jsonb(o) ORDER BY schema_name,table_name,column_name),'[]'::jsonb) FROM owner_columns o),
  'storageBucketCounts', (SELECT jsonb_build_object('total',count(*),'private',count(*) FILTER (WHERE NOT public)) FROM storage.buckets)
)::text;
COMMIT;`;

export function inventory(args, read = localSql) {
  if (args.length !== 0) throw new Error('No arguments accepted; fixed guarded synthetic stack only.');
  const result = JSON.parse(read(lifecycleInventorySQL));
  assert.ok(typeof result.postgresVersion === 'string' && result.postgresVersion.length);
  assert.ok(Array.isArray(result.directAuthForeignKeys) && result.directAuthForeignKeys.length > 0);
  assert.ok(Array.isArray(result.ownerColumnCandidates));
  assert.equal(result.restrictiveAuthForeignKeys,
    result.directAuthForeignKeys.filter(row => ['NO ACTION','RESTRICT'].includes(row.delete_action)).length);
  assert.ok(Number.isSafeInteger(result.storageBucketCounts.total));
  assert.ok(Number.isSafeInteger(result.storageBucketCounts.private));
  assert.ok(result.storageBucketCounts.private >= 0 && result.storageBucketCounts.private <= result.storageBucketCounts.total);
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify({ scope: 'synthetic-catalog-only', ...inventory(process.argv.slice(2)) }));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
