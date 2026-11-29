-- Additive v2 storage only. public.guides/public.steps and v1 images stay intact.
CREATE SCHEMA stepdoc_v2;
REVOKE ALL ON SCHEMA stepdoc_v2 FROM PUBLIC;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='stepdoc_v2_app') THEN
    CREATE ROLE stepdoc_v2_app NOLOGIN;
  END IF;
END $$;
GRANT USAGE ON SCHEMA stepdoc_v2 TO stepdoc_v2_app;

CREATE TABLE stepdoc_v2.schema_migrations (
  version TEXT PRIMARY KEY, sha256 TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE stepdoc_v2.workspaces (
  id TEXT COLLATE "C" PRIMARY KEY, name TEXT NOT NULL,
  settings_json JSONB NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
);
CREATE TABLE stepdoc_v2.tokens (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES stepdoc_v2.workspaces(id),
  name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('token','extension')),
  token_hash TEXT NOT NULL UNIQUE, scopes JSONB NOT NULL CHECK(jsonb_typeof(scopes)='array'),
  extension_id TEXT, last_seen_at TEXT, revoked_at TEXT
);
CREATE INDEX tokens_workspace ON stepdoc_v2.tokens(workspace_id);
-- Only the minimal registered-origin metadata is visible without auth context.
CREATE TABLE stepdoc_v2.extension_origins (origin TEXT PRIMARY KEY);
CREATE TABLE stepdoc_v2.guides (
  workspace_id TEXT NOT NULL REFERENCES stepdoc_v2.workspaces(id),
  id TEXT COLLATE "C" NOT NULL, slug TEXT NOT NULL, title TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('draft','published','archived')), collection_id TEXT,
  public_id TEXT, is_public BOOLEAN NOT NULL DEFAULT false,
  version INTEGER NOT NULL CHECK(version>0), doc_json JSONB NOT NULL,
  updated_at TEXT COLLATE "C" NOT NULL, created_at TEXT NOT NULL, deleted_at TEXT,
  write_id TEXT NOT NULL, updated_by TEXT NOT NULL, PRIMARY KEY(workspace_id,id)
);
CREATE TABLE stepdoc_v2.guide_search (
  workspace_id TEXT NOT NULL, guide_id TEXT COLLATE "C" NOT NULL, summary_json JSONB NOT NULL,
  search_text JSONB NOT NULL, needs_review BOOLEAN NOT NULL, verification TEXT NOT NULL,
  updated_at TEXT COLLATE "C" NOT NULL, status TEXT NOT NULL, collection_id TEXT,
  PRIMARY KEY(workspace_id,guide_id),
  FOREIGN KEY(workspace_id,guide_id) REFERENCES stepdoc_v2.guides(workspace_id,id)
);
CREATE INDEX guide_search_page ON stepdoc_v2.guide_search(workspace_id,updated_at DESC,guide_id);
CREATE TABLE stepdoc_v2.guide_versions (
  workspace_id TEXT NOT NULL, guide_id TEXT COLLATE "C" NOT NULL, version INTEGER NOT NULL,
  doc_json JSONB NOT NULL, member_id TEXT NOT NULL, summary TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY(workspace_id,guide_id,version),
  FOREIGN KEY(workspace_id,guide_id) REFERENCES stepdoc_v2.guides(workspace_id,id)
);
CREATE TABLE stepdoc_v2.blobs (
  key TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, guide_id TEXT COLLATE "C" NOT NULL,
  step_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('original','rendered','thumb')),
  mime TEXT NOT NULL CHECK(mime IN ('image/png','image/webp')), bytes INTEGER NOT NULL CHECK(bytes>0),
  sha256 TEXT NOT NULL, created_at TEXT NOT NULL,
  FOREIGN KEY(workspace_id,guide_id) REFERENCES stepdoc_v2.guides(workspace_id,id) DEFERRABLE
);
CREATE INDEX blobs_guide ON stepdoc_v2.blobs(workspace_id,guide_id);
CREATE TABLE stepdoc_v2.audit_log (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES stepdoc_v2.workspaces(id),
  member_id TEXT NOT NULL, action TEXT NOT NULL, subject TEXT NOT NULL,
  meta_json JSONB NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
);
CREATE INDEX audit_workspace ON stepdoc_v2.audit_log(workspace_id,created_at);

CREATE FUNCTION stepdoc_v2.guide_blobs() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.doc_json->>'id' IS DISTINCT FROM NEW.id OR NEW.doc_json->'version' IS DISTINCT FROM to_jsonb(NEW.version) THEN
    RAISE EXCEPTION 'sd_invalid_guide';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(NEW.doc_json->'steps') AS s(step)
    CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(s.step->'screenshot')='object' THEN s.step->'screenshot' ELSE '{}' END) AS r(key,value)
    WHERE r.key IN ('original','rendered') AND r.value!='null'::jsonb AND r.value!='""'::jsonb
    AND NOT EXISTS(SELECT 1 FROM stepdoc_v2.blobs b WHERE b.workspace_id=NEW.workspace_id AND b.guide_id=NEW.id AND b.key=r.value#>>'{}')
  ) THEN RAISE EXCEPTION 'sd_invalid_blob'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guide_blobs BEFORE INSERT OR UPDATE OF doc_json ON stepdoc_v2.guides FOR EACH ROW EXECUTE FUNCTION stepdoc_v2.guide_blobs();

CREATE FUNCTION stepdoc_v2.guide_history() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE verb TEXT;
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.version<>1 THEN RAISE EXCEPTION 'sd_invalid_version'; END IF;
    verb:='Created';
  ELSE
    IF NEW.version=OLD.version THEN RETURN NEW; END IF;
    IF NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'sd_invalid_version'; END IF;
    verb:='Updated';
  END IF;
  INSERT INTO stepdoc_v2.guide_versions VALUES(NEW.workspace_id,NEW.id,NEW.version,NEW.doc_json,NEW.updated_by,verb,NEW.updated_at);
  INSERT INTO stepdoc_v2.audit_log VALUES(replace(gen_random_uuid()::text,'-',''),NEW.workspace_id,NEW.updated_by,
    CASE WHEN TG_OP='INSERT' THEN 'guide.create' ELSE 'guide.save' END,NEW.id,'{}',NEW.updated_at);
  RETURN NEW;
END $$;
CREATE TRIGGER guide_history AFTER INSERT OR UPDATE OF version ON stepdoc_v2.guides FOR EACH ROW EXECUTE FUNCTION stepdoc_v2.guide_history();

CREATE FUNCTION stepdoc_v2.guide_trashed() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN
    DELETE FROM stepdoc_v2.guide_search WHERE workspace_id=NEW.workspace_id AND guide_id=NEW.id;
    INSERT INTO stepdoc_v2.audit_log VALUES(replace(gen_random_uuid()::text,'-',''),NEW.workspace_id,NEW.updated_by,'guide.trash',NEW.id,'{}',NEW.deleted_at);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guide_trashed AFTER UPDATE OF deleted_at ON stepdoc_v2.guides FOR EACH ROW EXECUTE FUNCTION stepdoc_v2.guide_trashed();

CREATE FUNCTION stepdoc_v2.immutable_history() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION 'sd_immutable_history'; END $$;
CREATE TRIGGER immutable_history BEFORE UPDATE OR DELETE ON stepdoc_v2.guide_versions FOR EACH ROW EXECUTE FUNCTION stepdoc_v2.immutable_history();

CREATE FUNCTION stepdoc_v2.blob_created() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  INSERT INTO stepdoc_v2.audit_log VALUES(replace(gen_random_uuid()::text,'-',''),NEW.workspace_id,'storage','blob.create',NEW.key,'{}',NEW.created_at);
  RETURN NEW;
END $$;
CREATE TRIGGER blob_created AFTER INSERT ON stepdoc_v2.blobs FOR EACH ROW EXECUTE FUNCTION stepdoc_v2.blob_created();

-- Every application transaction sets these local values with bound parameters.
-- Commit/rollback clears the context before a pooled connection can be reused.
DO $$ DECLARE relation TEXT; BEGIN
  FOREACH relation IN ARRAY ARRAY['guides','guide_search','guide_versions','blobs','audit_log'] LOOP
    EXECUTE format('ALTER TABLE stepdoc_v2.%I ENABLE ROW LEVEL SECURITY',relation);
    EXECUTE format('CREATE POLICY workspace_scope ON stepdoc_v2.%I TO stepdoc_v2_app USING(workspace_id=current_setting(''stepdoc.workspace_id'',true)) WITH CHECK(workspace_id=current_setting(''stepdoc.workspace_id'',true))',relation);
  END LOOP;
END $$;
ALTER TABLE stepdoc_v2.workspaces ENABLE ROW LEVEL SECURITY;
CREATE POLICY workspace_scope ON stepdoc_v2.workspaces TO stepdoc_v2_app USING(id=current_setting('stepdoc.workspace_id',true));
ALTER TABLE stepdoc_v2.tokens ENABLE ROW LEVEL SECURITY;
CREATE POLICY token_lookup ON stepdoc_v2.tokens TO stepdoc_v2_app
  USING(token_hash=current_setting('stepdoc.token_hash',true)) WITH CHECK(token_hash=current_setting('stepdoc.token_hash',true));
ALTER TABLE stepdoc_v2.schema_migrations ENABLE ROW LEVEL SECURITY;
CREATE POLICY migration_check ON stepdoc_v2.schema_migrations FOR SELECT TO stepdoc_v2_app USING(true);
ALTER TABLE stepdoc_v2.extension_origins ENABLE ROW LEVEL SECURITY;
CREATE POLICY origin_check ON stepdoc_v2.extension_origins FOR SELECT TO stepdoc_v2_app USING(true);

REVOKE ALL ON ALL TABLES IN SCHEMA stepdoc_v2 FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA stepdoc_v2 FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA stepdoc_v2 REVOKE ALL ON TABLES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA stepdoc_v2 REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
GRANT SELECT ON stepdoc_v2.schema_migrations,stepdoc_v2.extension_origins,stepdoc_v2.workspaces,stepdoc_v2.tokens TO stepdoc_v2_app;
GRANT UPDATE(last_seen_at) ON stepdoc_v2.tokens TO stepdoc_v2_app;
GRANT SELECT,INSERT,UPDATE ON stepdoc_v2.guides TO stepdoc_v2_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON stepdoc_v2.guide_search TO stepdoc_v2_app;
GRANT SELECT,INSERT ON stepdoc_v2.guide_versions,stepdoc_v2.blobs,stepdoc_v2.audit_log TO stepdoc_v2_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA stepdoc_v2 TO stepdoc_v2_app;
