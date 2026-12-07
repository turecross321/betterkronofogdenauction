-- The source lists every bid with its time on a lot's page. Keep it for ended lots.
CREATE TABLE bid_history (
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL CHECK (amount > 0),
  bid_at INTEGER NOT NULL,
  PRIMARY KEY (item_id, amount)
) WITHOUT ROWID;

-- Fetch the history once for lots that closed earlier, after all other crawl work.
INSERT OR IGNORE INTO jobs(id, kind, payload, priority, run_at)
SELECT 'bids:' || id, 'bids', json_object('kind', 'bids', 'id', id), 4, 0
FROM items WHERE status = 'closed' AND lot_number IS NOT NULL AND (bid > 0 OR final_price > 0);
