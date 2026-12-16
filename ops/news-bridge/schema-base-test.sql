CREATE TABLE IF NOT EXISTS news_editions (
 id TEXT PRIMARY KEY,
 content_json TEXT NOT NULL,
 revision INTEGER NOT NULL DEFAULT 1,
 version INTEGER NOT NULL DEFAULT 1,
 state TEXT NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','review','approved','published')),
 approval_rev INTEGER,
 approved_by TEXT,
 approved_at TEXT,
 approved_targets TEXT,
 public_json TEXT,
 published_at TEXT,
 mutation_id TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS news_audit (
 event_id TEXT PRIMARY KEY,
 edition_id TEXT NOT NULL,
 revision INTEGER NOT NULL,
 action TEXT NOT NULL,
 actor TEXT NOT NULL,
 occurred_at TEXT NOT NULL,
 content_hash TEXT NOT NULL,
 targets TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS news_audit_edition ON news_audit(edition_id,occurred_at);

CREATE TABLE IF NOT EXISTS news_sessions (
 token_hash TEXT PRIMARY KEY,
 email TEXT NOT NULL,
 expires_at INTEGER NOT NULL,
 auth_fingerprint TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS news_sessions_expiry ON news_sessions(expires_at);
CREATE TABLE IF NOT EXISTS news_login_limits (
 bucket TEXT PRIMARY KEY,
 attempts INTEGER NOT NULL,
 reset_at INTEGER NOT NULL
);
