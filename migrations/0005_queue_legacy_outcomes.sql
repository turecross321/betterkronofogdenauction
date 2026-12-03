-- A result row identifies a live-feed close. Preserve any outcome check already queued.
INSERT OR IGNORE INTO jobs(id, kind, payload, priority, run_at)
SELECT 'outcome:' || i.id, 'outcome', json_object('kind', 'outcome', 'id', i.id),
  2, r.closed_at + 120000
FROM results r JOIN items i ON i.id = r.item_id
WHERE i.status = 'closed' AND i.outcome = 'unknown' AND i.final_price IS NULL;
