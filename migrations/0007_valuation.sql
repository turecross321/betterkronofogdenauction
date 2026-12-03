CREATE TABLE valuation_jobs (
  item_id INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  due_at INTEGER NOT NULL DEFAULT 0,
  lease TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0
);
INSERT INTO valuation_jobs(item_id) SELECT id FROM items WHERE status = 'active';

CREATE TABLE item_estimates (
  item_id INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  value REAL NOT NULL CHECK (value > 0),
  confidence TEXT NOT NULL CHECK (confidence IN ('low', 'medium', 'high')),
  base_value REAL,
  base_confidence TEXT,
  sources TEXT NOT NULL,
  ends_at INTEGER
);
CREATE INDEX item_estimates_expiry ON item_estimates(ends_at);

CREATE TRIGGER valuation_insert AFTER INSERT ON items WHEN new.status = 'active'
BEGIN
  INSERT INTO valuation_jobs(item_id) VALUES (new.id);
END;

CREATE TRIGGER valuation_update AFTER UPDATE OF status, title, description, start_price, category_id,
  leaf_category_id, warning_tags, regnr, ends_at, detailed_at ON items
WHEN new.status = 'active' AND (old.status != new.status OR old.title IS NOT new.title
  OR old.description IS NOT new.description OR old.start_price IS NOT new.start_price
  OR old.category_id IS NOT new.category_id OR old.leaf_category_id IS NOT new.leaf_category_id
  OR old.warning_tags IS NOT new.warning_tags OR old.regnr IS NOT new.regnr
  OR old.detailed_at IS NOT new.detailed_at
  OR (old.ends_at IS NOT new.ends_at AND NOT EXISTS (SELECT 1 FROM item_estimates WHERE item_id = new.id)))
BEGIN
  DELETE FROM item_estimates WHERE item_id = new.id;
  INSERT INTO valuation_jobs(item_id) VALUES (new.id)
    ON CONFLICT(item_id) DO UPDATE SET due_at = 0, lease = NULL, lease_until = 0;
END;

CREATE TRIGGER valuation_extension AFTER UPDATE OF ends_at ON items
WHEN new.status = 'active' AND old.ends_at IS NOT new.ends_at
BEGIN
  UPDATE item_estimates SET ends_at = new.ends_at WHERE item_id = new.id;
END;

CREATE TRIGGER valuation_close AFTER UPDATE OF status ON items
WHEN old.status = 'active' AND new.status != 'active'
BEGIN
  DELETE FROM item_estimates WHERE item_id = new.id;
  DELETE FROM valuation_jobs WHERE item_id = new.id;
END;

CREATE TABLE valuation_providers (
  provider TEXT PRIMARY KEY,
  next_at INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  request_day INTEGER NOT NULL DEFAULT 0,
  requests_today INTEGER NOT NULL DEFAULT 0,
  cache TEXT,
  cache_until INTEGER NOT NULL DEFAULT 0
);
INSERT INTO valuation_providers(provider) VALUES ('auctionet'), ('tradera');

CREATE TABLE auctionet_cache (
  query TEXT PRIMARY KEY,
  source TEXT,
  expires_at INTEGER NOT NULL
);
CREATE INDEX auctionet_cache_expiry ON auctionet_cache(expires_at);

CREATE TABLE tradera_requests (
  at INTEGER PRIMARY KEY
);

ALTER TABLE alert_prefs ADD COLUMN scanned_at INTEGER NOT NULL DEFAULT 0;
CREATE INDEX deal_preferences_scan ON alert_prefs(scanned_at, user_id) WHERE enabled = 1;
CREATE INDEX deal_preferences_search ON alert_prefs(saved_search_id) WHERE saved_search_id IS NOT NULL;

CREATE TRIGGER deal_scope_delete BEFORE DELETE ON saved_searches
BEGIN
  UPDATE alert_prefs SET enabled = 0 WHERE saved_search_id = old.id;
END;

CREATE TABLE deal_outbox (
  user_id INTEGER NOT NULL REFERENCES alert_prefs(user_id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  due_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, item_id)
);
CREATE TRIGGER deal_outbox_close AFTER UPDATE OF status ON items
WHEN old.status = 'active' AND new.status != 'active'
BEGIN
  DELETE FROM deal_outbox WHERE item_id = new.id;
END;
CREATE INDEX deal_outbox_item ON deal_outbox(item_id);

CREATE TABLE deal_alert_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  lease TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0
);
INSERT INTO deal_alert_state(id) VALUES (1);
