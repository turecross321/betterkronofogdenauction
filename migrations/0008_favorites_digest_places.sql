ALTER TABLE users ADD COLUMN favorite_end_minutes INTEGER NOT NULL DEFAULT 120;
ALTER TABLE users ADD COLUMN favorite_scanned_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN digest_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN digest_start_event INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN digest_day TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN digest_cutoff INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN digest_due_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN digest_attempts INTEGER NOT NULL DEFAULT 0;
CREATE INDEX users_digest ON users(digest_day, digest_due_at, id) WHERE digest_enabled = 1;
CREATE INDEX users_favorite_scan ON users(favorite_scanned_at, id);

ALTER TABLE favorites ADD COLUMN removed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE favorites ADD COLUMN max_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE favorites ADD COLUMN max_previous INTEGER;
ALTER TABLE favorites ADD COLUMN max_wait_for_crossing INTEGER NOT NULL DEFAULT 0;
UPDATE favorites SET max_previous = max_price;
CREATE INDEX favorites_current ON favorites(user_id, item_id) WHERE removed = 0;
CREATE INDEX favorites_by_item ON favorites(item_id) WHERE max_wait_for_crossing = 1;
CREATE TRIGGER favorite_max_rearm AFTER UPDATE OF bid ON items
WHEN COALESCE(new.bid, 0) < COALESCE(old.bid, 0)
BEGIN
  UPDATE favorites SET max_wait_for_crossing = 0
  WHERE item_id = new.id AND max_wait_for_crossing = 1 AND COALESCE(new.bid, 0) <= max_price;
END;

CREATE TABLE favorite_outbox (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  notification_key TEXT NOT NULL,
  version INTEGER NOT NULL,
  due_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, notification_key)
);

CREATE TABLE notification_leases (
  job TEXT PRIMARY KEY,
  token TEXT,
  until_at INTEGER NOT NULL DEFAULT 0
);
INSERT INTO notification_leases(job) VALUES ('favorites'), ('digest');
CREATE INDEX saved_searches_digest_scan ON saved_searches(scanned_at, id) WHERE paused = 0 AND delivery = 'digest';

CREATE TABLE pickup_places (
  id INTEGER PRIMARY KEY,
  address TEXT NOT NULL,
  address_key TEXT NOT NULL UNIQUE,
  geocode_status TEXT NOT NULL DEFAULT 'pending' CHECK (geocode_status IN ('pending', 'located', 'missing', 'failed')),
  lat REAL,
  lng REAL
);
CREATE INDEX pickup_places_pending ON pickup_places(id) WHERE geocode_status = 'pending';
ALTER TABLE items ADD COLUMN pickup_place_id INTEGER REFERENCES pickup_places(id);
ALTER TABLE items ADD COLUMN pickup_place_checked INTEGER NOT NULL DEFAULT 0;
CREATE INDEX items_pickup_unchecked ON items(status, id) WHERE pickup_place_checked = 0;
CREATE INDEX items_pickup_active ON items(pickup_place_id, id) WHERE status = 'active';
CREATE TRIGGER items_pickup_changed AFTER UPDATE OF pickup, location_id ON items
WHEN old.pickup IS NOT new.pickup OR old.location_id IS NOT new.location_id
BEGIN
  UPDATE items SET pickup_place_id = NULL, pickup_place_checked = 0 WHERE id = new.id;
END;
CREATE TABLE geocode_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  next_at INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0
);
INSERT INTO geocode_state(id) VALUES (1);
