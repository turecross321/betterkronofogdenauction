-- Remember thumbnails that could not be fetched, so the catch-up job tries each a few times and then leaves it.
CREATE TABLE thumbnail_misses (
  item_id INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_attempt_at INTEGER NOT NULL
);
