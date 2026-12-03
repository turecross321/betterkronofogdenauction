ALTER TABLE items ADD COLUMN outcome TEXT NOT NULL DEFAULT 'unknown'
  CHECK (outcome IN ('sold', 'unsold', 'unknown'));
