CREATE TABLE workspaces (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, settings_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
);
-- statement-breakpoint
CREATE TABLE tokens (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('token','extension')), token_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL CHECK(json_valid(scopes)), extension_id TEXT, last_seen_at TEXT, revoked_at TEXT
);
-- statement-breakpoint
CREATE TABLE guides (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id), id TEXT NOT NULL, slug TEXT NOT NULL,
  title TEXT NOT NULL, status TEXT NOT NULL, collection_id TEXT, public_id TEXT,
  is_public INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL CHECK(version>0),
  doc_json TEXT NOT NULL CHECK(json_valid(doc_json)), updated_at TEXT NOT NULL,
  created_at TEXT NOT NULL, deleted_at TEXT, write_id TEXT NOT NULL, updated_by TEXT NOT NULL,
  PRIMARY KEY(workspace_id,id)
);
-- statement-breakpoint
CREATE TABLE guide_search (
  workspace_id TEXT NOT NULL, guide_id TEXT NOT NULL, summary_json TEXT NOT NULL,
  search_text TEXT NOT NULL, needs_review INTEGER NOT NULL, verification TEXT NOT NULL,
  updated_at TEXT NOT NULL, status TEXT NOT NULL, collection_id TEXT,
  PRIMARY KEY(workspace_id,guide_id),
  FOREIGN KEY(workspace_id,guide_id) REFERENCES guides(workspace_id,id)
);
-- statement-breakpoint
CREATE INDEX guide_search_page ON guide_search(workspace_id,updated_at DESC,guide_id);
-- statement-breakpoint
CREATE TABLE guide_versions (
  workspace_id TEXT NOT NULL, guide_id TEXT NOT NULL, version INTEGER NOT NULL,
  doc_json TEXT NOT NULL, member_id TEXT NOT NULL, summary TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY(workspace_id,guide_id,version),
  FOREIGN KEY(workspace_id,guide_id) REFERENCES guides(workspace_id,id)
);
-- statement-breakpoint
CREATE TABLE blobs (
  key TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, guide_id TEXT NOT NULL, step_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('original','rendered','thumb')), mime TEXT NOT NULL,
  bytes INTEGER NOT NULL, sha256 TEXT NOT NULL, created_at TEXT NOT NULL,
  FOREIGN KEY(workspace_id,guide_id) REFERENCES guides(workspace_id,id)
);
-- statement-breakpoint
CREATE INDEX blobs_guide ON blobs(workspace_id,guide_id);
-- statement-breakpoint
CREATE TABLE audit_log (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), member_id TEXT NOT NULL,
  action TEXT NOT NULL, subject TEXT NOT NULL, meta_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
);
-- statement-breakpoint
CREATE TRIGGER guide_insert_blobs BEFORE INSERT ON guides BEGIN
  SELECT RAISE(ABORT,'sd_invalid_blob') WHERE EXISTS (
    SELECT 1 FROM json_each(NEW.doc_json,'$.steps') s
    JOIN json_each(s.value,'$.screenshot') r
    WHERE r.key IN ('original','rendered') AND r.value IS NOT NULL AND r.value!=''
    AND NOT EXISTS (SELECT 1 FROM blobs b WHERE b.workspace_id=NEW.workspace_id AND b.guide_id=NEW.id AND b.key=r.value)
  );
END;
-- statement-breakpoint
CREATE TRIGGER guide_update_blobs BEFORE UPDATE OF doc_json ON guides BEGIN
  SELECT RAISE(ABORT,'sd_invalid_blob') WHERE EXISTS (
    SELECT 1 FROM json_each(NEW.doc_json,'$.steps') s
    JOIN json_each(s.value,'$.screenshot') r
    WHERE r.key IN ('original','rendered') AND r.value IS NOT NULL AND r.value!=''
    AND NOT EXISTS (SELECT 1 FROM blobs b WHERE b.workspace_id=NEW.workspace_id AND b.guide_id=NEW.id AND b.key=r.value)
  );
END;
-- statement-breakpoint
CREATE TRIGGER guide_created AFTER INSERT ON guides BEGIN
  INSERT INTO guide_versions VALUES(NEW.workspace_id,NEW.id,NEW.version,NEW.doc_json,NEW.updated_by,'Created',NEW.updated_at);
  INSERT INTO audit_log VALUES(lower(hex(randomblob(16))),NEW.workspace_id,NEW.updated_by,'guide.create',NEW.id,'{}',NEW.updated_at);
END;
-- statement-breakpoint
CREATE TRIGGER guide_updated AFTER UPDATE OF version ON guides WHEN NEW.version!=OLD.version BEGIN
  INSERT INTO guide_versions VALUES(NEW.workspace_id,NEW.id,NEW.version,NEW.doc_json,NEW.updated_by,'Updated',NEW.updated_at);
  INSERT INTO audit_log VALUES(lower(hex(randomblob(16))),NEW.workspace_id,NEW.updated_by,'guide.save',NEW.id,'{}',NEW.updated_at);
END;
-- statement-breakpoint
CREATE TRIGGER guide_trashed AFTER UPDATE OF deleted_at ON guides WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL BEGIN
  DELETE FROM guide_search WHERE workspace_id=NEW.workspace_id AND guide_id=NEW.id;
  INSERT INTO audit_log VALUES(lower(hex(randomblob(16))),NEW.workspace_id,NEW.updated_by,'guide.trash',NEW.id,'{}',NEW.deleted_at);
END;
-- statement-breakpoint
CREATE TRIGGER history_immutable_update BEFORE UPDATE ON guide_versions BEGIN SELECT RAISE(ABORT,'sd_immutable_history'); END;
-- statement-breakpoint
CREATE TRIGGER history_immutable_delete BEFORE DELETE ON guide_versions BEGIN SELECT RAISE(ABORT,'sd_immutable_history'); END;
-- statement-breakpoint
CREATE TRIGGER blob_created AFTER INSERT ON blobs BEGIN
  INSERT INTO audit_log VALUES(lower(hex(randomblob(16))),NEW.workspace_id,'storage','blob.create',NEW.key,'{}',NEW.created_at);
END;
