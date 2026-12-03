-- Older live snapshots can have a close date only in results. Keep the date sort indexable.
UPDATE items SET ends_at = (SELECT closed_at FROM results WHERE item_id = items.id)
  WHERE status = 'closed' AND ends_at IS NULL AND id IN (SELECT item_id FROM results);

CREATE INDEX items_feed_ending ON items(status, COALESCE(ends_at, 9007199254740991), id)
  WHERE status IN ('active', 'closed');
CREATE INDEX items_feed_all_ending ON items(
  CASE WHEN status = 'closed' THEN 9007199254740991 - COALESCE(ends_at, 0) ELSE COALESCE(ends_at, 9007199254740991) END, id
) WHERE status IN ('active', 'closed');
CREATE INDEX items_feed_recently_ended ON items(
  COALESCE(CASE WHEN status = 'closed' THEN ends_at END, -9007199254740991) DESC, id DESC
) WHERE status IN ('active', 'closed');
CREATE INDEX items_feed_ended_status ON items(
  status, COALESCE(CASE WHEN status = 'closed' THEN ends_at END, -9007199254740991) DESC, id DESC
) WHERE status IN ('active', 'closed');
CREATE INDEX items_feed_newest ON items(first_seen DESC, id DESC)
  WHERE status IN ('active', 'closed');
CREATE INDEX items_category ON items(category_id);
CREATE INDEX items_leaf_category ON items(leaf_category_id);
CREATE INDEX items_location ON items(location_id);
CREATE INDEX locations_county ON locations(county);
