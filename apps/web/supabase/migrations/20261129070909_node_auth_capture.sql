-- Additive authentication/capture state. Existing guide@1 and v1 rows are unchanged.
CREATE TABLE stepdoc_v2.members (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES stepdoc_v2.workspaces(id),
  email TEXT NOT NULL UNIQUE CHECK(email=lower(email)), name TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('owner','editor','viewer')), created_at TEXT NOT NULL, last_seen_at TEXT,
  UNIQUE(workspace_id,id)
);
ALTER TABLE stepdoc_v2.tokens ADD COLUMN created_by TEXT;
ALTER TABLE stepdoc_v2.tokens ADD COLUMN expires_at BIGINT;
ALTER TABLE stepdoc_v2.tokens ADD CONSTRAINT token_member_workspace FOREIGN KEY(workspace_id,created_by)
  REFERENCES stepdoc_v2.members(workspace_id,id) ON DELETE CASCADE;
CREATE INDEX tokens_member ON stepdoc_v2.tokens(created_by);
CREATE TABLE stepdoc_v2.sessions (
  id_hash TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES stepdoc_v2.members(id) ON DELETE CASCADE,
  expires_at BIGINT NOT NULL, user_agent_hash TEXT NOT NULL, role TEXT NOT NULL, method TEXT NOT NULL
);
CREATE INDEX sessions_member ON stepdoc_v2.sessions(member_id);
CREATE TABLE stepdoc_v2.passkeys (
  id TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES stepdoc_v2.members(id) ON DELETE CASCADE,
  credential_id TEXT NOT NULL UNIQUE, public_key TEXT NOT NULL, sign_count BIGINT NOT NULL,
  transports JSONB NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX passkeys_member ON stepdoc_v2.passkeys(member_id);
CREATE TABLE stepdoc_v2.auth_challenges (
  id_hash TEXT PRIMARY KEY, challenge_hash TEXT NOT NULL, mode TEXT NOT NULL, email_hash TEXT,
  member_id TEXT REFERENCES stepdoc_v2.members(id) ON DELETE CASCADE, actor TEXT, expires_at BIGINT NOT NULL, used_at BIGINT
);
CREATE INDEX challenges_member ON stepdoc_v2.auth_challenges(member_id);
CREATE TABLE stepdoc_v2.login_codes (email_hash TEXT PRIMARY KEY,code_hash TEXT NOT NULL,expires_at BIGINT NOT NULL,attempts INTEGER NOT NULL);
CREATE TABLE stepdoc_v2.recovery_codes (
  member_id TEXT NOT NULL REFERENCES stepdoc_v2.members(id) ON DELETE CASCADE,code_hash TEXT NOT NULL,used_at BIGINT,
  PRIMARY KEY(member_id,code_hash)
);
CREATE TABLE stepdoc_v2.auth_rates (key_hash TEXT PRIMARY KEY,window_started BIGINT NOT NULL,attempts INTEGER NOT NULL);
CREATE TABLE stepdoc_v2.pairing_codes (
  code_hash TEXT PRIMARY KEY,workspace_id TEXT NOT NULL REFERENCES stepdoc_v2.workspaces(id),created_by TEXT NOT NULL,
  member_id TEXT REFERENCES stepdoc_v2.members(id) ON DELETE CASCADE,expires_at BIGINT NOT NULL,used_at BIGINT
);
CREATE INDEX pairing_member ON stepdoc_v2.pairing_codes(member_id);
CREATE INDEX pairing_workspace ON stepdoc_v2.pairing_codes(workspace_id);
CREATE TABLE stepdoc_v2.capture_uploads (
  workspace_id TEXT NOT NULL REFERENCES stepdoc_v2.workspaces(id),guide_id TEXT NOT NULL,uuid TEXT NOT NULL,
  actor TEXT NOT NULL,updated_at BIGINT NOT NULL,committed_at BIGINT,commit_id TEXT,
  PRIMARY KEY(workspace_id,guide_id),UNIQUE(workspace_id,uuid)
);
CREATE TABLE stepdoc_v2.capture_blobs (
  key TEXT PRIMARY KEY,workspace_id TEXT NOT NULL,guide_id TEXT NOT NULL,step_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('original','rendered')),mime TEXT NOT NULL,bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,created_at TEXT NOT NULL,
  UNIQUE(workspace_id,guide_id,step_id,kind),
  FOREIGN KEY(workspace_id,guide_id) REFERENCES stepdoc_v2.capture_uploads(workspace_id,guide_id) ON DELETE CASCADE
);
CREATE FUNCTION stepdoc_v2.rotate_member_sessions() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN IF OLD.role<>NEW.role THEN DELETE FROM stepdoc_v2.sessions WHERE member_id=NEW.id; END IF; RETURN NEW; END $$;
CREATE TRIGGER rotate_member_sessions AFTER UPDATE OF role ON stepdoc_v2.members FOR EACH ROW EXECUTE FUNCTION stepdoc_v2.rotate_member_sessions();
REVOKE ALL ON FUNCTION stepdoc_v2.rotate_member_sessions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION stepdoc_v2.rotate_member_sessions() TO stepdoc_v2_app;

-- The credential broker sets auth_mode only for bounded server-auth operations.
-- It does not bypass guide RLS or give the runtime role ownership/BYPASSRLS.
DO $$ DECLARE relation TEXT; BEGIN
  FOREACH relation IN ARRAY ARRAY['members','sessions','passkeys','auth_challenges','login_codes','recovery_codes','auth_rates','pairing_codes'] LOOP
    EXECUTE format('ALTER TABLE stepdoc_v2.%I ENABLE ROW LEVEL SECURITY',relation);
    EXECUTE format('CREATE POLICY auth_broker ON stepdoc_v2.%I TO stepdoc_v2_app USING(current_setting(''stepdoc.auth_mode'',true)=''1'') WITH CHECK(current_setting(''stepdoc.auth_mode'',true)=''1'')',relation);
    EXECUTE format('REVOKE ALL ON stepdoc_v2.%I FROM PUBLIC',relation);
    EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON stepdoc_v2.%I TO stepdoc_v2_app',relation);
  END LOOP;
  FOREACH relation IN ARRAY ARRAY['capture_uploads','capture_blobs'] LOOP
    EXECUTE format('ALTER TABLE stepdoc_v2.%I ENABLE ROW LEVEL SECURITY',relation);
    EXECUTE format('CREATE POLICY capture_workspace ON stepdoc_v2.%I TO stepdoc_v2_app USING(workspace_id=current_setting(''stepdoc.workspace_id'',true)) WITH CHECK(workspace_id=current_setting(''stepdoc.workspace_id'',true))',relation);
    EXECUTE format('REVOKE ALL ON stepdoc_v2.%I FROM PUBLIC',relation);
    EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON stepdoc_v2.%I TO stepdoc_v2_app',relation);
  END LOOP;
END $$;
CREATE POLICY member_lookup ON stepdoc_v2.members FOR SELECT TO stepdoc_v2_app USING(
  workspace_id=current_setting('stepdoc.workspace_id',true) OR EXISTS(
    SELECT 1 FROM stepdoc_v2.tokens t WHERE t.created_by=members.id AND t.token_hash=current_setting('stepdoc.token_hash',true)
  )
);
CREATE POLICY manage_tokens ON stepdoc_v2.tokens TO stepdoc_v2_app
  USING(current_setting('stepdoc.auth_mode',true)='1' AND workspace_id=current_setting('stepdoc.workspace_id',true))
  WITH CHECK(current_setting('stepdoc.auth_mode',true)='1' AND workspace_id=current_setting('stepdoc.workspace_id',true));
GRANT INSERT ON stepdoc_v2.tokens TO stepdoc_v2_app;
GRANT UPDATE(revoked_at) ON stepdoc_v2.tokens TO stepdoc_v2_app;
CREATE POLICY register_origin ON stepdoc_v2.extension_origins FOR INSERT TO stepdoc_v2_app
  WITH CHECK(current_setting('stepdoc.auth_mode',true)='1');
GRANT INSERT ON stepdoc_v2.extension_origins TO stepdoc_v2_app;
