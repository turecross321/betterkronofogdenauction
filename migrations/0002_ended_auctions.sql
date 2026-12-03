ALTER TABLE items ADD COLUMN final_price INTEGER CHECK (final_price >= 0);
ALTER TABLE items ADD COLUMN regnr TEXT;
ALTER TABLE items ADD COLUMN warning_tags TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(warning_tags) AND json_type(warning_tags) = 'array');

CREATE TABLE thumbnails (
  item_id INTEGER PRIMARY KEY REFERENCES items(id),
  content_type TEXT NOT NULL CHECK (content_type = 'image/jpeg'),
  data BLOB NOT NULL CHECK (typeof(data) = 'blob' AND length(data) BETWEEN 1 AND 40960)
);

CREATE VIRTUAL TABLE items_fts USING fts5(
  title, description, content='items', content_rowid='id', tokenize='trigram'
);

-- Populate the index for installations that already have live data.
INSERT INTO items_fts(rowid, title, description)
SELECT id, title, description FROM items WHERE title IS NOT NULL OR description IS NOT NULL;

CREATE TRIGGER items_fts_insert AFTER INSERT ON items
WHEN new.title IS NOT NULL OR new.description IS NOT NULL
BEGIN
  INSERT INTO items_fts(rowid, title, description) VALUES (new.id, new.title, new.description);
END;

CREATE TRIGGER items_fts_update AFTER UPDATE OF title, description ON items
WHEN old.title IS NOT new.title OR old.description IS NOT new.description
BEGIN
  INSERT INTO items_fts(items_fts, rowid, title, description)
  SELECT 'delete', old.id, old.title, old.description
  WHERE old.title IS NOT NULL OR old.description IS NOT NULL;
  INSERT INTO items_fts(rowid, title, description)
  SELECT new.id, new.title, new.description WHERE new.title IS NOT NULL OR new.description IS NOT NULL;
END;

CREATE TABLE valuations (
  item_id INTEGER NOT NULL REFERENCES items(id),
  source TEXT NOT NULL,
  value INTEGER NOT NULL CHECK (value >= 0),
  low INTEGER CHECK (low >= 0),
  high INTEGER CHECK (high >= 0),
  sample_size INTEGER CHECK (sample_size >= 0),
  match_note TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (item_id, source)
);

CREATE TABLE manual_values (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id),
  value INTEGER NOT NULL CHECK (value >= 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, item_id)
);

CREATE TABLE alert_prefs (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  max_bid_percent INTEGER NOT NULL DEFAULT 60 CHECK (max_bid_percent BETWEEN 1 AND 100),
  ends_within_minutes INTEGER NOT NULL DEFAULT 120 CHECK (ends_within_minutes > 0),
  saved_search_id INTEGER REFERENCES saved_searches(id) ON DELETE SET NULL,
  category_id TEXT REFERENCES categories(id)
);

CREATE TABLE push_subscriptions (
  endpoint TEXT PRIMARY KEY NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE place_watches (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  place TEXT NOT NULL COLLATE NOCASE,
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, place)
);
