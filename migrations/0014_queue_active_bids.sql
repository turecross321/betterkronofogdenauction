-- Read the earlier bid history of lots that are running now, ahead of the closed lots queued by 0013.
INSERT OR IGNORE INTO jobs(id, kind, payload, priority, run_at)
SELECT 'bids:' || id, 'bids', json_object('kind', 'bids', 'id', id), 4, -1
FROM items WHERE status = 'active' AND lot_number IS NOT NULL AND bid > 0;
