CREATE VIRTUAL TABLE items_words USING fts5(
  title, description, content='items', content_rowid='id',
  tokenize='unicode61 remove_diacritics 0 categories ''L* N* M*'''
);
INSERT INTO items_words(items_words) VALUES ('rebuild');

CREATE TRIGGER items_words_insert AFTER INSERT ON items
WHEN new.title IS NOT NULL OR new.description IS NOT NULL
BEGIN
  INSERT INTO items_words(rowid, title, description) VALUES (new.id, new.title, new.description);
END;

CREATE TRIGGER items_words_update AFTER UPDATE OF title, description ON items
WHEN old.title IS NOT new.title OR old.description IS NOT new.description
BEGIN
  INSERT INTO items_words(items_words, rowid, title, description)
  SELECT 'delete', old.id, old.title, old.description
  WHERE old.title IS NOT NULL OR old.description IS NOT NULL;
  INSERT INTO items_words(rowid, title, description)
  SELECT new.id, new.title, new.description WHERE new.title IS NOT NULL OR new.description IS NOT NULL;
END;

CREATE TRIGGER items_words_delete AFTER DELETE ON items
WHEN old.title IS NOT NULL OR old.description IS NOT NULL
BEGIN
  INSERT INTO items_words(items_words, rowid, title, description)
  VALUES ('delete', old.id, old.title, old.description);
END;

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_expiry ON sessions(expires_at);
ALTER TABLE login_tokens ADD COLUMN language TEXT NOT NULL DEFAULT 'sv';
CREATE INDEX login_tokens_expiry ON login_tokens(expires_at);

CREATE TABLE login_limits (
  key TEXT PRIMARY KEY NOT NULL,
  window INTEGER NOT NULL,
  count INTEGER NOT NULL
);
CREATE INDEX login_limits_window ON login_limits(window);

CREATE TABLE mail_budgets (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  day INTEGER NOT NULL,
  count INTEGER NOT NULL
);

CREATE TABLE alert_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  event INTEGER NOT NULL DEFAULT 0,
  lease TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0
);
INSERT INTO alert_state(id) VALUES (1);

-- Only items first inserted as live enter the queue. An archive import cannot
-- enqueue an existing item or make an imported row eligible if it is reopened.
CREATE TABLE alert_items (
  item_id INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  first_event INTEGER NOT NULL,
  event INTEGER NOT NULL UNIQUE
);

CREATE TRIGGER alert_items_insert AFTER INSERT ON items
WHEN new.status != 'closed'
BEGIN
  UPDATE alert_state SET event = event + 1 WHERE id = 1;
  INSERT INTO alert_items SELECT new.id, event, event FROM alert_state WHERE id = 1;
END;

CREATE TRIGGER alert_items_update AFTER UPDATE ON items
WHEN new.status = 'active' AND EXISTS (SELECT 1 FROM alert_items WHERE item_id = new.id)
AND (old.status != new.status OR old.title IS NOT new.title OR old.description IS NOT new.description
  OR old.detailed_at IS NOT new.detailed_at OR old.lot_number IS NOT new.lot_number
  OR old.category_id IS NOT new.category_id OR old.leaf_category_id IS NOT new.leaf_category_id
  OR old.location_id IS NOT new.location_id OR old.shipping_offered IS NOT new.shipping_offered
  OR old.warning_tags IS NOT new.warning_tags
  OR COALESCE(NULLIF(new.bid, 0), new.start_price) <
    COALESCE(NULLIF(old.bid, 0), old.start_price, 9007199254740991))
BEGIN
  UPDATE alert_state SET event = event + 1 WHERE id = 1;
  UPDATE alert_items SET event = (SELECT event FROM alert_state WHERE id = 1) WHERE item_id = new.id;
END;

CREATE TRIGGER alert_items_county AFTER UPDATE OF county ON locations
WHEN old.county IS NOT new.county AND EXISTS (
  SELECT 1 FROM items JOIN alert_items ON item_id = items.id WHERE location_id = new.id AND status = 'active'
)
BEGIN
  UPDATE alert_state SET event = event + (
    SELECT count(*) FROM items JOIN alert_items ON item_id = items.id WHERE location_id = new.id AND status = 'active'
  ) WHERE id = 1;
  UPDATE alert_items SET event = (SELECT event FROM alert_state WHERE id = 1) - affected.offset
  FROM (
    SELECT items.id, ROW_NUMBER() OVER (ORDER BY items.id DESC) - 1 AS offset
    FROM items JOIN alert_items ON item_id = items.id WHERE location_id = new.id AND status = 'active'
  ) AS affected WHERE item_id = affected.id;
END;

ALTER TABLE saved_searches ADD COLUMN paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1));
ALTER TABLE saved_searches ADD COLUMN start_event INTEGER NOT NULL DEFAULT 0;
ALTER TABLE saved_searches ADD COLUMN scan_event INTEGER NOT NULL DEFAULT 0;
ALTER TABLE saved_searches ADD COLUMN scanned_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE saved_searches ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
-- The legacy table uses ROWID allocation. Keep IDs referenced by sent keys from being recycled.
CREATE TABLE saved_search_ids (id INTEGER PRIMARY KEY CHECK (id = 1), last_id INTEGER NOT NULL);
INSERT INTO saved_search_ids SELECT 1, COALESCE(MAX(id), 0) FROM saved_searches;
CREATE INDEX saved_searches_user ON saved_searches(user_id);
CREATE INDEX saved_searches_scan ON saved_searches(scanned_at, id) WHERE paused = 0 AND delivery = 'instant';

CREATE TABLE alert_outbox (
  search_id INTEGER NOT NULL REFERENCES saved_searches(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  due_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (search_id, item_id)
);
CREATE INDEX alert_outbox_due ON alert_outbox(due_at, search_id, item_id);
