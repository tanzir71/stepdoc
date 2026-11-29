CREATE TABLE members (
 id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id),
 email TEXT NOT NULL COLLATE NOCASE UNIQUE, name TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('owner','editor','viewer')), created_at TEXT NOT NULL, last_seen_at TEXT
);
-- statement-breakpoint
ALTER TABLE tokens ADD COLUMN created_by TEXT REFERENCES members(id) ON DELETE CASCADE;
-- statement-breakpoint
ALTER TABLE tokens ADD COLUMN expires_at INTEGER;
-- statement-breakpoint
CREATE TABLE sessions (
 id_hash TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL,
 user_agent_hash TEXT NOT NULL, role TEXT NOT NULL, method TEXT NOT NULL
);
-- statement-breakpoint
CREATE TABLE passkeys (
 id TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE, credential_id TEXT NOT NULL UNIQUE,
 public_key TEXT NOT NULL, sign_count INTEGER NOT NULL, transports TEXT NOT NULL, created_at TEXT NOT NULL,
 last_auth_id TEXT
);
-- statement-breakpoint
CREATE TABLE auth_challenges (
 id_hash TEXT PRIMARY KEY, challenge_hash TEXT NOT NULL, mode TEXT NOT NULL, email_hash TEXT,
 member_id TEXT REFERENCES members(id) ON DELETE CASCADE, actor TEXT, expires_at INTEGER NOT NULL, used_at INTEGER
);
-- statement-breakpoint
CREATE TABLE login_codes (email_hash TEXT PRIMARY KEY,code_hash TEXT NOT NULL,expires_at INTEGER NOT NULL,attempts INTEGER NOT NULL);
-- statement-breakpoint
CREATE TABLE recovery_codes (member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,code_hash TEXT NOT NULL,used_at INTEGER,PRIMARY KEY(member_id,code_hash));
-- statement-breakpoint
CREATE TABLE auth_rates (key_hash TEXT PRIMARY KEY,window_started INTEGER NOT NULL,attempts INTEGER NOT NULL);
-- statement-breakpoint
CREATE TABLE pairing_codes (
 code_hash TEXT PRIMARY KEY,workspace_id TEXT NOT NULL REFERENCES workspaces(id),created_by TEXT NOT NULL,
 member_id TEXT REFERENCES members(id) ON DELETE CASCADE,expires_at INTEGER NOT NULL,used_at INTEGER,claim_id TEXT
);
-- statement-breakpoint
CREATE TABLE capture_uploads (
 workspace_id TEXT NOT NULL REFERENCES workspaces(id),guide_id TEXT NOT NULL,uuid TEXT NOT NULL,
 actor TEXT NOT NULL,updated_at INTEGER NOT NULL,committed_at INTEGER,commit_id TEXT,
 PRIMARY KEY(workspace_id,guide_id),UNIQUE(workspace_id,uuid)
);
-- statement-breakpoint
CREATE TABLE capture_blobs (
 key TEXT PRIMARY KEY,workspace_id TEXT NOT NULL,guide_id TEXT NOT NULL,step_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('original','rendered')),mime TEXT NOT NULL,bytes INTEGER NOT NULL,
 sha256 TEXT NOT NULL,created_at TEXT NOT NULL,
 UNIQUE(workspace_id,guide_id,step_id,kind),
 FOREIGN KEY(workspace_id,guide_id) REFERENCES capture_uploads(workspace_id,guide_id) ON DELETE CASCADE
);
-- statement-breakpoint
CREATE TRIGGER members_rotate_sessions AFTER UPDATE OF role ON members WHEN OLD.role<>NEW.role BEGIN DELETE FROM sessions WHERE member_id=NEW.id; END;
