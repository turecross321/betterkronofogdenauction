ALTER TABLE item_images ADD COLUMN downloaded INTEGER NOT NULL DEFAULT 0;
ALTER TABLE item_images ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE item_images ADD COLUMN last_attempt_at INTEGER;

CREATE INDEX item_images_pending ON item_images(item_id DESC, position ASC) WHERE downloaded = 0;

-- Re-queue closed lots that never got a final outcome or sold price.
INSERT OR IGNORE INTO jobs(id, kind, payload, priority, run_at)
SELECT 'outcome:' || id, 'outcome', json_object('kind', 'outcome', 'id', id), 5, 0
FROM items
WHERE status = 'closed' AND lot_number IS NOT NULL
  AND (outcome = 'unknown' OR (outcome = 'sold' AND final_price IS NULL));
