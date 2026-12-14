-- WhatsApp digest + Android listener sync (feat/whatsapp-integrate-v2).
-- FILE ONLY: not applied to any hosted database. Apply through the approved
-- migration gate after 0026/0027/0028. Additive only: three new tables and
-- one function; nothing existing is altered or dropped.
--
-- Privacy shape:
--   * whatsapp_digests stores the DIGEST only (announcements with short
--     original quotes, topics, material pointers) — never the raw chat
--     export, never captured message text as a transcript, never media.
--     Heavy materials stay in NotebookLM/Drive.
--   * Listener tokens are stored ONLY as SHA-256 hashes of a 256-bit
--     secret, scoped to 'whatsapp:sync', revocable, optionally expiring.
--     The plaintext is shown once at creation and never stored or logged.
--   * Dedupe rows hold salted content hashes only (no text), pruned after
--     30 days. Sync-log rows hold counts only, pruned after 7 days.
--   * Owner isolation: every row carries user_id; RLS policies pin
--     authenticated access to auth.uid() = user_id. The dedupe/log tables
--     have RLS on with NO authenticated policies (server-only via the
--     service role). The ingest function is SECURITY DEFINER with a pinned
--     search_path, executable by service_role only, and derives the owner
--     from the token row — the client never supplies a user id.
BEGIN;

CREATE TABLE public.whatsapp_digests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  group_name text CHECK (group_name IS NULL OR length(group_name) BETWEEN 1 AND 200),
  source_file_name text CHECK (source_file_name IS NULL OR length(source_file_name) <= 255),
  source text NOT NULL DEFAULT 'export' CHECK (source IN ('export', 'listener', 'paste')),
  message_count integer NOT NULL DEFAULT 0 CHECK (message_count >= 0),
  urgent_count integer NOT NULL DEFAULT 0
    CHECK (urgent_count >= 0 AND urgent_count <= message_count),
  announcement_count integer NOT NULL DEFAULT 0
    CHECK (announcement_count >= 0 AND announcement_count <= message_count),
  -- Hard size cap so a direct PostgREST insert cannot stash arbitrary blobs
  -- here bypassing the API's validation. Real digests are far smaller.
  digest jsonb NOT NULL CHECK (
    jsonb_typeof(digest) = 'object' AND octet_length(digest::text) <= 262144
  ),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX whatsapp_digests_user_idx
  ON public.whatsapp_digests(user_id, created_at DESC);

ALTER TABLE public.whatsapp_digests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.whatsapp_digests FROM anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.whatsapp_digests TO authenticated;
CREATE POLICY "Users can read their own whatsapp digests"
  ON public.whatsapp_digests FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can insert their own whatsapp digests"
  ON public.whatsapp_digests FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can delete their own whatsapp digests"
  ON public.whatsapp_digests FOR DELETE USING (auth.uid() = user_id);
-- No UPDATE policy/grant: a saved digest is immutable; delete + re-import.

CREATE TABLE public.whatsapp_listener_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  scopes text[] NOT NULL DEFAULT ARRAY['whatsapp:sync']
    CHECK (cardinality(scopes) >= 1 AND scopes <@ ARRAY['whatsapp:sync']),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  expires_at timestamptz CHECK (expires_at IS NULL OR expires_at > created_at),
  revoked_at timestamptz
);
CREATE INDEX whatsapp_listener_tokens_user_idx
  ON public.whatsapp_listener_tokens(user_id, created_at DESC);

ALTER TABLE public.whatsapp_listener_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.whatsapp_listener_tokens FROM anon, authenticated;
-- Column-level grants: even the owner cannot read token_hash back through
-- PostgREST, and cannot rewrite scopes/expiry after creation. Revocation
-- (revoked_at) and renaming are the only owner updates.
GRANT SELECT (id, user_id, name, scopes, created_at, last_used_at, expires_at, revoked_at)
  ON public.whatsapp_listener_tokens TO authenticated;
GRANT INSERT (user_id, name, token_hash, scopes, expires_at)
  ON public.whatsapp_listener_tokens TO authenticated;
GRANT UPDATE (name, revoked_at) ON public.whatsapp_listener_tokens TO authenticated;
CREATE POLICY "Users can read their own listener tokens"
  ON public.whatsapp_listener_tokens FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can create their own listener tokens"
  ON public.whatsapp_listener_tokens FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can revoke their own listener tokens"
  ON public.whatsapp_listener_tokens FOR UPDATE
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- Server-only tables: RLS on, no authenticated/anon grants or policies.
CREATE TABLE public.whatsapp_listener_dedupe (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  dedupe_hash text NOT NULL CHECK (dedupe_hash ~ '^[0-9a-f]{64}$'),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, dedupe_hash)
);
CREATE INDEX whatsapp_listener_dedupe_prune_idx
  ON public.whatsapp_listener_dedupe(user_id, first_seen_at);
ALTER TABLE public.whatsapp_listener_dedupe ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.whatsapp_listener_dedupe FROM anon, authenticated;

CREATE TABLE public.whatsapp_listener_sync_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_id uuid NOT NULL REFERENCES public.whatsapp_listener_tokens(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  message_count integer NOT NULL CHECK (message_count BETWEEN 1 AND 100),
  digest_count integer NOT NULL DEFAULT 0 CHECK (digest_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX whatsapp_listener_sync_log_token_idx
  ON public.whatsapp_listener_sync_log(token_id, created_at DESC);
ALTER TABLE public.whatsapp_listener_sync_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.whatsapp_listener_sync_log FROM anon, authenticated;

-- Atomic listener ingest: token validation + rate limit + dedupe + digest
-- insert in one transaction, so a retry after a lost response can neither
-- double-store a digest nor lose one. The route pre-filters already-seen
-- hashes and builds digests from new messages only; if a concurrent sync
-- won the race, this returns reason='duplicate_race' having written
-- nothing, and the route re-filters and retries once.
-- Rate limits (per token): 6 batches/minute, 20 batches/hour,
-- 2000 messages/hour. Normal listener behaviour is <=4 batches/hour
-- (15-minute JobScheduler), so this only bites abuse or a stuck client.
CREATE FUNCTION public.whatsapp_listener_ingest(
  p_token_hash text,
  p_dedupe_hashes text[],
  p_digests jsonb,
  p_message_count integer
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_token public.whatsapp_listener_tokens%ROWTYPE;
  v_batches_1m integer;
  v_batches_1h integer;
  v_messages_1h integer;
  v_existing integer;
  v_item jsonb;
  v_id uuid;
  v_ids uuid[] := '{}';
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$'
     OR p_message_count IS NULL OR p_message_count < 1 OR p_message_count > 100
     OR p_dedupe_hashes IS NULL
     OR coalesce(array_length(p_dedupe_hashes, 1), 0) <> p_message_count
     OR EXISTS (SELECT 1 FROM unnest(p_dedupe_hashes) AS h WHERE h !~ '^[0-9a-f]{64}$')
     OR p_digests IS NULL OR jsonb_typeof(p_digests) <> 'array'
     OR jsonb_array_length(p_digests) < 1 OR jsonb_array_length(p_digests) > 100 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid');
  END IF;

  SELECT * INTO v_token
    FROM public.whatsapp_listener_tokens
   WHERE token_hash = p_token_hash
   FOR UPDATE;
  IF NOT FOUND OR v_token.revoked_at IS NOT NULL
     OR (v_token.expires_at IS NOT NULL AND v_token.expires_at <= now())
     OR NOT ('whatsapp:sync' = ANY (v_token.scopes)) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_token');
  END IF;

  -- Serialize ingests per owner (different tokens, same user included).
  PERFORM pg_advisory_xact_lock(hashtextextended(v_token.user_id::text, 29));

  SELECT count(*) INTO v_batches_1m
    FROM public.whatsapp_listener_sync_log
   WHERE token_id = v_token.id AND created_at > now() - interval '1 minute';
  IF v_batches_1m >= 6 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'rate_limited', 'retry_after_seconds', 60);
  END IF;
  SELECT count(*), coalesce(sum(message_count), 0) INTO v_batches_1h, v_messages_1h
    FROM public.whatsapp_listener_sync_log
   WHERE token_id = v_token.id AND created_at > now() - interval '1 hour';
  IF v_batches_1h >= 20 OR v_messages_1h + p_message_count > 2000 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'rate_limited', 'retry_after_seconds', 600);
  END IF;

  SELECT count(*) INTO v_existing
    FROM public.whatsapp_listener_dedupe
   WHERE user_id = v_token.user_id AND dedupe_hash = ANY (p_dedupe_hashes);
  IF v_existing > 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'duplicate_race', 'existing', v_existing);
  END IF;

  INSERT INTO public.whatsapp_listener_dedupe (user_id, dedupe_hash)
  SELECT v_token.user_id, h FROM unnest(p_dedupe_hashes) AS h
  ON CONFLICT DO NOTHING;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_digests) LOOP
    INSERT INTO public.whatsapp_digests
      (user_id, group_name, source, message_count, urgent_count, announcement_count, digest)
    VALUES (
      v_token.user_id,
      left(nullif(trim(v_item ->> 'group_name'), ''), 200),
      'listener',
      (v_item ->> 'message_count')::integer,
      (v_item ->> 'urgent_count')::integer,
      (v_item ->> 'announcement_count')::integer,
      v_item -> 'digest'
    )
    RETURNING id INTO v_id;
    v_ids := array_append(v_ids, v_id);
  END LOOP;

  INSERT INTO public.whatsapp_listener_sync_log
    (token_id, user_id, message_count, digest_count)
  VALUES (v_token.id, v_token.user_id, p_message_count, coalesce(array_length(v_ids, 1), 0));

  UPDATE public.whatsapp_listener_tokens
     SET last_used_at = now()
   WHERE id = v_token.id;

  -- Retention: dedupe hashes 30 days, sync log 7 days (counts only).
  DELETE FROM public.whatsapp_listener_dedupe
   WHERE user_id = v_token.user_id AND first_seen_at < now() - interval '30 days';
  DELETE FROM public.whatsapp_listener_sync_log
   WHERE token_id = v_token.id AND created_at < now() - interval '7 days';

  RETURN jsonb_build_object(
    'ok', true,
    'user_id', v_token.user_id,
    'digest_ids', to_jsonb(v_ids)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_listener_ingest(text, text[], jsonb, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_listener_ingest(text, text[], jsonb, integer)
  TO service_role;

COMMIT;
