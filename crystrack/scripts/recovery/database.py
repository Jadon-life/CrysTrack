"""PostgreSQL 17 logical recovery. Only the source client can access the network."""
import contextlib
import hashlib
import json
import os
import re
import secrets
import subprocess
import time
from urllib.parse import unquote, urlsplit

IMAGE = "postgres:17.12-bookworm@sha256:b05ed042e6779f57c6a9b67eb475035c254a7ac8b6dfb1280491aa5bd83da3b8"
PROJECT = "yfzglhwjtpirbwhqatdx"
SAFE_ENV = {"PATH": os.environ["PATH"], "HOME": os.environ["HOME"]}
PSQL = ["psql", "-XqAtw", "-v", "ON_ERROR_STOP=1"]
BEGIN = "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;"
SETTINGS = """SET LOCAL search_path=pg_catalog;
SET LOCAL row_security=off;
SET LOCAL timezone='UTC';
SET LOCAL datestyle='ISO, YMD';
SET LOCAL extra_float_digits=3;
SET LOCAL intervalstyle='postgres';"""
# User-defined schemas outside these platform namespaces are included by default.
PLATFORM = {"information_schema", "extensions", "graphql", "graphql_public", "realtime",
            "_realtime", "pgbouncer", "vault", "supabase_functions", "net", "cron",
            "pgsodium", "pgsodium_masks", "pgmq", "pgmq_public"}
CONTRIB = {"uuid-ossp", "pgcrypto", "btree_gist", "btree_gin", "pg_trgm", "citext",
           "unaccent", "hstore", "ltree", "moddatetime", "intarray", "cube", "earthdistance"}


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def quote(name):
    return '"' + name.replace('"', '""') + '"'


def literal(value):
    return "'" + value.replace("'", "''") + "'"


class Client:
    def __init__(self, prefix, env=SAFE_ENV):
        self.prefix = prefix
        self.env = env
        self.snapshot = None

    def run(self, *args, **kwargs):
        return subprocess.run([*self.prefix, *args], env=self.env, check=True,
                              stderr=subprocess.PIPE, **kwargs)

    def sql(self, sql):
        return self.run(*PSQL, input=sql.encode(), stdout=subprocess.PIPE).stdout.decode()

    def rows(self, query):
        snapshot = f"SET TRANSACTION SNAPSHOT '{self.snapshot}';" if self.snapshot else ""
        result = self.sql(f"{BEGIN}{snapshot}{SETTINGS}\n{query}\nCOMMIT;")
        return [json.loads(line) for line in result.splitlines()]

    @contextlib.contextmanager
    def cutoff(self):
        # Keep the exporting transaction alive until all readers and pg_dump finish.
        with subprocess.Popen([*self.prefix, *PSQL], env=self.env, text=True,
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL) as proc:
            try:
                proc.stdin.write(BEGIN + " SELECT pg_export_snapshot();\n")
                proc.stdin.flush()
                token = proc.stdout.readline().strip()
                check(re.fullmatch("[0-9A-Fa-f-]+", token), "snapshot unavailable")
                self.snapshot = token
                yield
            finally:
                self.snapshot = None
                proc.communicate("ROLLBACK;\n")
            check(proc.returncode == 0, "snapshot connection lost")


def production(url):
    u = urlsplit(url)
    check(u.scheme in ("postgresql", "postgres") and u.port in (5432, None)
          and u.path == "/postgres" and u.password and not u.query and not u.fragment
          and u.username == "postgres." + PROJECT
          and re.fullmatch(r"aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com", u.hostname or ""),
          "expected the CrysTrack shared session pooler URL, port 5432")
    pg = dict(PGHOST=u.hostname, PGUSER=u.username, PGPASSWORD=unquote(u.password),
              PGDATABASE="postgres", PGPORT="5432", PGCONNECT_TIMEOUT="20",
              PGSSLROOTCERT="/etc/ssl/certs/ca-certificates.crt", PGSSLMODE="verify-full",
              PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=600000")
    flags = [arg for key in pg for arg in ("-e", key)]
    ca = pg["PGSSLROOTCERT"]
    return Client(["docker", "run", "--rm", "-i", "--log-driver=none", "--mount",
                   f"type=bind,src={ca},dst={ca},readonly", *flags, IMAGE],
                  {**SAFE_ENV, **pg})


@contextlib.contextmanager
def disposable():
    name = "ct-restore-" + secrets.token_hex(12)
    docker = dict(env=SAFE_ENV, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        subprocess.run(["docker", "run", "-d", "--rm", "--network=none", "--log-driver=none",
                        "--name", name, "-e", "POSTGRES_HOST_AUTH_METHOD=trust",
                        "--tmpfs", "/var/lib/postgresql/data:rw,size=3g", IMAGE,
                        "-c", "listen_addresses="], check=True, **docker)
        db = Client(["docker", "exec", "-i", "-u", "postgres", name])
        for _ in range(90):
            # The temporary initdb server also accepts connections. Wait for PID 1.
            if subprocess.run([*db.prefix, "sh", "-c",
                               'test "$(cat /proc/1/comm)" = postgres && pg_isready -q'],
                              **docker).returncode == 0:
                break
            time.sleep(1)
        else:
            raise RuntimeError("isolated PostgreSQL did not start")
        yield db
    finally:
        subprocess.run(["docker", "rm", "-fv", name], check=True, **docker)


def inspect(db):
    info = db.rows("""
    SELECT json_build_object('version', current_setting('server_version'),
      'bytes',pg_database_size(current_database()),
      'schemas',(SELECT json_agg(nspname ORDER BY nspname) FROM pg_namespace
                   WHERE nspname !~ '^pg_'),
      'extensions',(SELECT json_agg(json_build_array(extname,nspname,extversion) ORDER BY extname)
                    FROM pg_extension JOIN pg_namespace ON extnamespace=pg_namespace.oid),
      'role_flags',(SELECT json_agg(json_build_array(rolname,rolsuper,rolinherit,rolcreaterole,
                    rolcreatedb,rolcanlogin,rolreplication,rolbypassrls)) FROM pg_roles WHERE rolname !~ '^pg_'),
      'roles',(SELECT json_agg(rolname ORDER BY rolname) FROM pg_roles WHERE rolname !~ '^pg_'),
      'memberships',(SELECT json_agg(json_build_array(pg_get_userbyid(roleid),pg_get_userbyid(member),
                     admin_option,inherit_option,set_option)) FROM pg_auth_members),
      'public_owner',(SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname='public'),
      'large_objects',(SELECT count(*) FROM pg_largeobject_metadata),
      'base',to_regclass('public.savings_goal_allocation_requests') IS NOT NULL
             AND to_regprocedure('public.allocate_general_savings(uuid,numeric,uuid)') IS NOT NULL
             AND to_regclass('crystrack_overview.active_entries') IS NULL,
      'read_only',current_setting('transaction_read_only'));
    """)[0]
    check(info["version"].startswith("17.") and info["read_only"] == "on", "expected read-only PG17")
    check(info["base"], "unexpected CrysTrack baseline")
    check(info["bytes"] <= 500_000_000 and not info["large_objects"], "size or large-object gate")
    schemas = sorted(set(info["schemas"]) - PLATFORM)
    check({"auth", "public", "storage"} <= set(schemas) and
          all(re.fullmatch("[a-z_][a-z0-9_]*", s) for s in schemas), "schema inventory gate")
    info["included"] = schemas
    return info


def objects(db):
    result = db.rows("""
    SELECT json_build_object('id',o.id,'bucket',o.bucket_id,'name',o.name,'public',b.public,
        'version',to_jsonb(o)->>'version',
        'bytes', (to_jsonb(o)->'metadata'->>'size')::bigint, 'etag', to_jsonb(o)->'metadata'->>'eTag')
      FROM storage.objects o LEFT JOIN storage.buckets b ON b.id=o.bucket_id ORDER BY o.id;
    """)
    check(all(isinstance(o["public"], bool) and isinstance(o["bytes"], int) and o["bytes"] >= 0
              for o in result)
          and sum(o["bytes"] for o in result) <= 1_000_000_000, "unknown or oversize objects")
    return result


def canonical_definition(sql):
    # PG17 can redistribute text[] casts across varchar literals on dump/restore.
    # Normalize only that equivalent expression, retaining every value and its order.
    token = r"'[a-zA-Z0-9_. -]+'::character varying"
    pattern = rf"\(ARRAY\[({token}(?:, {token})*)\]\)::text\[\]"
    return re.sub(pattern, lambda m: "ARRAY[" + ", ".join(
        f"({v})::text" for v in m[1].split(", ")) + "]", sql)


def evidence(db, schemas):
    # Fingerprint rows as a multiset, including nulls, duplicates and source-currency notes.
    scope = "n.nspname IN (" + ",".join(map(literal, schemas)) + ")"
    tables = db.rows(f"""
    SELECT json_build_array(n.nspname, c.relname, c.relkind) FROM pg_class c
      JOIN pg_namespace n ON n.oid=c.relnamespace WHERE {scope}
      AND c.relkind IN ('r','p','f','m','S');
    """)
    names = {s + "." + t for s, t, _ in tables}
    check({"auth.users", "storage.buckets", "storage.objects", "public.money_entries",
           "public.recurring_tasks", "public.goals", "public.assignments", "public.finance_targets",
           "public.savings_goal_allocations"} <= names, "missing required tables")
    queries = []
    for s, t, kind in sorted(tables):
        check(kind != "f", "foreign tables require separate review")
        relation = quote(s) + "." + quote(t)
        if kind == "S":
            queries.append(f"SELECT json_build_array({literal(s)},{literal(t)},last_value,is_called) FROM {relation};")
            continue
        queries.append(f"""
        SELECT json_build_array({literal(s)}, {literal(t)}, count(*),
          encode(sha256(convert_to(coalesce(string_agg(h,'' ORDER BY h COLLATE "C"),''),'UTF8')),'hex'))
        FROM (SELECT encode(sha256(convert_to(to_jsonb(x)::text,'UTF8')),'hex') h
              FROM ONLY {relation} x) r;""")
    # No OIDs in comparisons. Definition text stays inside the database client.
    catalogs = {
        "schemas": ("pg_namespace s", "s.oid", "pg_get_userbyid(s.nspowner)"),
        "relations": ("pg_class c", "c.relnamespace",
                      "c.relname,c.relkind,c.relrowsecurity,c.relforcerowsecurity,pg_get_userbyid(c.relowner),"
                      "CASE WHEN c.relkind IN ('v','m') THEN pg_get_viewdef(c.oid) END,"
                      "CASE WHEN c.relkind IN ('i','I') THEN pg_get_indexdef(c.oid) END"),
        "columns": ("pg_attribute a JOIN pg_class t ON a.attrelid=t.oid LEFT JOIN pg_attrdef d "
                    "ON d.adrelid=t.oid AND d.adnum=a.attnum", "t.relnamespace",
                    "t.relname,a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull,"
                    "a.attidentity,a.attgenerated,pg_get_expr(d.adbin,d.adrelid)"),
        "constraints": ("pg_constraint k", "k.connamespace",
                        "k.conname,k.conrelid::regclass::text,k.convalidated,pg_get_constraintdef(k.oid)"),
        "policies": ("pg_policies p", "p.schemaname", "to_jsonb(p)"),
        "functions": ("pg_proc f", "f.pronamespace",
                      "pg_get_userbyid(f.proowner),pg_get_functiondef(f.oid)"),
        "triggers": ("pg_trigger g JOIN pg_class t ON t.oid=g.tgrelid", "t.relnamespace",
                     "g.tgenabled,pg_get_triggerdef(g.oid)"),
    }
    extra = {"columns": "AND a.attnum>0 AND NOT a.attisdropped",
             "triggers": "AND NOT g.tgisinternal", "functions": "AND f.prokind IN ('f','p','w')"}
    result = {"tables": db.rows("\n".join(queries))}
    for label, (source, column, fields) in catalogs.items():
        key = "n.nspname" if label == "policies" else "n.oid"
        sql = f"""SELECT json_build_array(n.nspname,{fields}) FROM {source}
                  JOIN pg_namespace n ON {column}={key} WHERE {scope} {extra.get(label,'')};"""
        rows = db.rows(sql)
        if label in ("relations", "constraints"):
            for row in rows:
                if row[-1]:
                    row[-1] = canonical_definition(row[-1])
        lines = sorted(json.dumps(x, sort_keys=True) for x in rows)
        result[label] = [len(lines), hashlib.sha256(json.dumps(lines).encode()).hexdigest()]
    result["financial"] = db.rows("""
    SELECT json_build_array('ledger',type,flow_kind,deleted_at IS NULL,count(*),sum(amount)::text)
    FROM public.money_entries GROUP BY type,flow_kind,deleted_at IS NULL ORDER BY type,flow_kind,deleted_at IS NULL;
    SELECT json_build_array('goals',sum(target_amount)::text,sum(current_amount)::text)
      FROM public.finance_targets;
    SELECT json_build_array('allocated',sum(amount)::text) FROM public.savings_goal_allocations;
    """)
    result["history"] = {}
    for s, t, _ in tables:
        if t in ("schema_migrations", "migrations", "__drizzle_migrations"):
            result["history"][s+"."+t] = db.rows(f"""
              SELECT coalesce(to_jsonb(m)->'version',to_jsonb(m)->'id', 'null'::jsonb)
              FROM {quote(s)}.{quote(t)} m ORDER BY 1;""")
    check(not db.rows(f"""
      SELECT 1 FROM pg_constraint k JOIN pg_namespace n ON k.connamespace=n.oid
      WHERE {scope} AND k.contype='f' AND NOT k.convalidated LIMIT 1;
    """), "unvalidated foreign key requires review")
    return result


def dump(db, path, info):
    check(db.snapshot, "missing exported snapshot")
    schemas = ["--schema=" + s for s in info["included"]]
    with path.open("xb") as dst:
        db.run("pg_dump", "-w", "-Fc", "--no-publications", "--no-subscriptions",
               "--no-tablespaces", "--snapshot=" + db.snapshot, *schemas, stdout=dst)


def restore(path, info, expected):
    # No target or connection string argument. Only an empty, networkless container.
    with disposable() as db:
        for role in info["roles"]:
            if role != "postgres":
                check(re.fullmatch(r"[a-zA-Z0-9_.-]+", role), "unsupported role name")
                db.sql(f"CREATE ROLE {quote(role)} NOLOGIN;")
        db.sql("CREATE SCHEMA extensions;")
        db.sql("ALTER SCHEMA public OWNER TO " + quote(info["public_owner"]) + ";")
        for ext, schema, version in info["extensions"]:
            if ext in CONTRIB and schema in ("public", "extensions"):
                db.sql(f"CREATE EXTENSION {quote(ext)} SCHEMA {quote(schema)} VERSION {literal(version)};")
        # Explicit -n public makes pg_dump include CREATE SCHEMA public. PG17's
        # clean database already has that schema, possibly hosting contrib objects.
        # Keep every ACL, comment, and contained object, skipping only that CREATE.
        with path.open("rb") as source:
            toc = db.run("pg_restore", "--list", stdin=source, stdout=subprocess.PIPE).stdout
        plan = b"".join(line for line in toc.splitlines(keepends=True)
                        if not re.match(rb"^\d+; \d+ \d+ SCHEMA - public ", line))
        db.run("sh", "-c", "cat > /tmp/restore.list", input=plan, stdout=subprocess.DEVNULL)
        with path.open("rb") as source:
            db.run("pg_restore", "--exit-on-error", "--single-transaction", "-d", "postgres",
                   "--use-list=/tmp/restore.list",
                   stdin=source, stdout=subprocess.DEVNULL)
        actual = evidence(db, info["included"])
        for key in expected:
            check(actual[key] == expected[key], "restored " + key + " differs")
        return objects(db)
