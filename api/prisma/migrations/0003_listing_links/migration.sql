ALTER TABLE items
  ADD COLUMN facebook_url text,
  ADD COLUMN ebay_url text;

-- Manual pickups use half-hour slots. Concurrent edits on different items
-- must not reserve the same seller time, even from separate API processes.
CREATE UNIQUE INDEX items_pending_pickup ON items(event_at) WHERE status = 'pending';
