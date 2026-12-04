CREATE INDEX jobs_detail_pending ON jobs(kind, attempts) WHERE kind = 'detail' AND attempts = 0;
CREATE INDEX valuation_jobs_due ON valuation_jobs(due_at, lease_until);

CREATE INDEX items_facets ON items(status, category_id, leaf_category_id, location_id)
  WHERE status IN ('active', 'closed');
CREATE INDEX items_feed_status_newest ON items(status, first_seen DESC, id DESC)
  WHERE status IN ('active', 'closed');
CREATE INDEX items_map_active_id ON items(status, id) WHERE status = 'active' AND title IS NOT NULL;
