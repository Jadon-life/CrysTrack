-- Run privately in the dashboard for the intended project. No rows, object keys or credentials.
BEGIN READ ONLY;
SET LOCAL row_security = off;
SELECT current_setting('server_version') AS postgres_version,
       pg_database_size(current_database()) AS database_bytes,
       (SELECT count(*) FROM pg_largeobject_metadata) AS large_objects,
       (SELECT count(*) FROM auth.users) AS auth_users,
       (SELECT count(*) FROM auth.identities) AS auth_identities,
       to_regclass('supabase_migrations.schema_migrations') AS application_ledger,
       to_regprocedure('public.allocate_general_savings(uuid,numeric,uuid)') AS allocation_0050,
       to_regclass('public.savings_goal_allocation_requests') AS requests_0050,
       to_regclass('crystrack_overview.active_entries') AS view_0051,
       (SELECT jsonb_object_agg(extname,extversion) FROM pg_extension) AS extensions,
       (SELECT jsonb_object_agg(nspname,jsonb_build_object(
           'tables',(SELECT count(*) FROM pg_class WHERE relnamespace=n.oid AND relkind IN ('r','p')),
           'functions',(SELECT count(*) FROM pg_proc WHERE pronamespace=n.oid),
           'policies',(SELECT count(*) FROM pg_policies WHERE schemaname=n.nspname),
           'foreign_tables',(SELECT count(*) FROM pg_class WHERE relnamespace=n.oid AND relkind='f'),
           'unvalidated_fks',(SELECT count(*) FROM pg_constraint
                             WHERE connamespace=n.oid AND contype='f' AND NOT convalidated)))
        FROM pg_namespace n WHERE nspname !~ '^pg_' AND nspname <> 'information_schema') AS schemas,
       (SELECT jsonb_agg(to_jsonb(b)) FROM (
          SELECT row_number() OVER () AS bucket_number, x.public, count(o.id) AS objects,
                 count(o.id) FILTER (WHERE o.metadata->>'size' IS NULL) AS unknown_sizes,
                 coalesce(sum((o.metadata->>'size')::bigint),0) AS object_bytes
          FROM storage.buckets x LEFT JOIN storage.objects o ON o.bucket_id=x.id
          GROUP BY x.id,x.public) b) AS storage_inventory,
       (SELECT count(*) FROM storage.objects) AS object_total,
       (SELECT coalesce(sum((metadata->>'size')::bigint),0) FROM storage.objects) AS storage_bytes;
ROLLBACK;
