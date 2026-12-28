BEGIN;
-- Only an authenticated owner can retrieve their own persistent wrapping
-- material. No key is embedded in the app, client storage or account exports.
CREATE TABLE crystrack_overview.capture_keys (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  material bytea NOT NULL CHECK (octet_length(material)=32)
);
ALTER TABLE crystrack_overview.capture_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON crystrack_overview.capture_keys FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.owner_capture_key() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  u uuid := auth.uid();
  k bytea;
BEGIN
  IF u IS NULL THEN RAISE EXCEPTION 'Unauthorized' USING ERRCODE='42501'; END IF;
  SELECT material INTO k FROM crystrack_overview.capture_keys WHERE user_id=u;
  IF NOT FOUND THEN
    INSERT INTO crystrack_overview.capture_keys VALUES(u,extensions.gen_random_bytes(32))
      ON CONFLICT(user_id) DO NOTHING;
    SELECT material INTO STRICT k FROM crystrack_overview.capture_keys WHERE user_id=u;
  END IF;
  RETURN jsonb_build_object('owner',u,'material',encode(k,'base64'));
END $$;
REVOKE ALL ON FUNCTION public.owner_capture_key() FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.owner_capture_key() TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
