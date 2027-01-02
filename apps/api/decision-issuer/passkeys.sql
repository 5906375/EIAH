-- Reviewed installation only. No automatic DDL or production grants.
BEGIN;
CREATE SCHEMA decision_keys;
REVOKE ALL ON SCHEMA decision_keys FROM PUBLIC;
CREATE TABLE decision_keys.credentials (
  ref text PRIMARY KEY CHECK (ref ~ '^[0-9a-f]{32}$'),
  tenant_id text NOT NULL, workspace_id text NOT NULL, user_id text NOT NULL,
  rp text NOT NULL, credential_id text UNIQUE NOT NULL, handle text UNIQUE NOT NULL,
  public_key text UNIQUE NOT NULL, cose_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), revoked_at timestamptz
);
CREATE UNIQUE INDEX one_live_key ON decision_keys.credentials (tenant_id,workspace_id,user_id) WHERE revoked_at IS NULL;
CREATE TABLE decision_keys.invites (
  digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
  tenant_id text NOT NULL, workspace_id text NOT NULL, user_id text NOT NULL,
  expires_at timestamptz NOT NULL, used_at timestamptz, issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (expires_at > issued_at AND expires_at <= issued_at + interval '15 minutes')
);
CREATE TABLE decision_keys.requests (
  id text PRIMARY KEY, tenant_id text NOT NULL, workspace_id text NOT NULL, user_id text NOT NULL,
  session_id text NOT NULL, origin text NOT NULL, handle text NOT NULL, challenge text NOT NULL,
  registration text NOT NULL, target text REFERENCES decision_keys.credentials(ref),
  expires_at timestamptz NOT NULL, UNIQUE (tenant_id,workspace_id,user_id,session_id)
);
REVOKE ALL ON ALL TABLES IN SCHEMA decision_keys FROM PUBLIC;
CREATE FUNCTION decision_keys.only_revoke() RETURNS trigger LANGUAGE plpgsql AS $body$
BEGIN
  IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL THEN
    RAISE EXCEPTION 'Invalid revocation';
  END IF;
  NEW.revoked_at := clock_timestamp();
  RETURN NEW;
END $body$;
CREATE TRIGGER revoke_once BEFORE UPDATE OF revoked_at ON decision_keys.credentials
  FOR EACH ROW EXECUTE FUNCTION decision_keys.only_revoke();
COMMIT;
