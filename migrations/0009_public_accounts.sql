ALTER TABLE login_tokens RENAME TO legacy_login_tokens;
CREATE TABLE login_tokens (
  token_hash TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE,
  expires_at INTEGER NOT NULL,
  language TEXT NOT NULL
);
INSERT INTO login_tokens SELECT token_hash, email, expires_at, legacy_login_tokens.language
FROM legacy_login_tokens JOIN users ON user_id = users.id WHERE used_at IS NULL;
DROP TABLE legacy_login_tokens;
CREATE INDEX login_tokens_expiry ON login_tokens(expires_at);
CREATE INDEX login_tokens_email ON login_tokens(email);

DROP TABLE login_limits;
CREATE TABLE login_limits (
  key TEXT PRIMARY KEY NOT NULL,
  expires_at INTEGER NOT NULL,
  count INTEGER NOT NULL
);
CREATE INDEX login_limits_expiry ON login_limits(expires_at);

CREATE TABLE mail_daily (
  day INTEGER PRIMARY KEY,
  login INTEGER NOT NULL DEFAULT 0,
  signup INTEGER NOT NULL DEFAULT 0,
  urgent INTEGER NOT NULL DEFAULT 0,
  searches INTEGER NOT NULL DEFAULT 0,
  digest INTEGER NOT NULL DEFAULT 0
);
ALTER TABLE users ADD COLUMN mail_opt_out INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN unsubscribe_key TEXT;
CREATE UNIQUE INDEX users_unsubscribe ON users(unsubscribe_key) WHERE unsubscribe_key IS NOT NULL;
CREATE INDEX sessions_user ON sessions(user_id);
