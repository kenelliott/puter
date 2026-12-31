CREATE TABLE comps_cache (
    query_key TEXT PRIMARY KEY,
    page JSONB NOT NULL,
    fetched_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX comps_cache_fetched_at_idx ON comps_cache (fetched_at);
