CREATE TABLE auctions (
  id TEXT PRIMARY KEY,
  title TEXT,
  status TEXT NOT NULL DEFAULT 'observed' CHECK (status IN ('observed', 'upcoming', 'active', 'ended')),
  item_count INTEGER,
  last_seen INTEGER,
  next_mapping_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE counties (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
);

CREATE TABLE locations (
  id INTEGER PRIMARY KEY,
  address TEXT NOT NULL UNIQUE,
  lat REAL,
  lng REAL,
  county TEXT REFERENCES counties(id)
);

CREATE TABLE categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  parent_id TEXT REFERENCES categories(id)
);

CREATE TABLE items (
  id INTEGER PRIMARY KEY,
  auction_id TEXT NOT NULL REFERENCES auctions(id),
  lot_number INTEGER,
  item_number TEXT,
  title TEXT,
  description TEXT,
  thumbnail_url TEXT,
  location_id INTEGER REFERENCES locations(id),
  category_id TEXT REFERENCES categories(id),
  leaf_category_id TEXT REFERENCES categories(id),
  bid INTEGER,
  start_price INTEGER,
  under_reserve INTEGER,
  buy_now INTEGER,
  stop_level TEXT,
  ends_at INTEGER,
  status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'hidden', 'closed')),
  first_seen INTEGER NOT NULL,
  viewing TEXT,
  pickup TEXT,
  fees TEXT,
  shipping_note TEXT,
  shipping_offered INTEGER,
  detailed_at INTEGER
);
CREATE INDEX items_status_end ON items(status, ends_at);

CREATE TABLE item_images (
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  url TEXT NOT NULL,
  PRIMARY KEY (item_id, position)
);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  priority INTEGER NOT NULL,
  run_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  lease_until INTEGER
);
CREATE INDEX jobs_due ON jobs(run_at, priority);

CREATE TABLE sync_state (
  source TEXT PRIMARY KEY,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_success_at INTEGER,
  last_attempt_at INTEGER NOT NULL,
  last_count INTEGER,
  last_error TEXT
);

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  language TEXT NOT NULL DEFAULT 'sv',
  created_at INTEGER NOT NULL
);
CREATE TABLE login_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE TABLE saved_searches (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  query TEXT NOT NULL,
  delivery TEXT NOT NULL CHECK (delivery IN ('instant', 'digest')),
  created_at INTEGER NOT NULL
);
CREATE TABLE favorites (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id),
  max_price INTEGER,
  PRIMARY KEY (user_id, item_id)
);
CREATE TABLE hidden_items (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id),
  PRIMARY KEY (user_id, item_id)
);
CREATE TABLE sent_notifications (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  notification_key TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, notification_key)
);
CREATE TABLE results (
  item_id INTEGER PRIMARY KEY REFERENCES items(id),
  auction_id TEXT NOT NULL REFERENCES auctions(id),
  title TEXT,
  category_id TEXT REFERENCES categories(id),
  location_id INTEGER REFERENCES locations(id),
  final_price INTEGER,
  start_price INTEGER,
  under_reserve INTEGER,
  closed_at INTEGER NOT NULL
);
