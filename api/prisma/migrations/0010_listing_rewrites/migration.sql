-- A suggestion never revises the inventory row or invalidates an approval.
CREATE TABLE listing_rewrites (
    id UUID PRIMARY KEY,
    sku TEXT NOT NULL REFERENCES items(sku) ON DELETE CASCADE ON UPDATE CASCADE,
    revision INTEGER NOT NULL,
    field TEXT NOT NULL,
    fields JSONB,
    run JSONB,
    suggestion TEXT,
    finished BOOLEAN NOT NULL DEFAULT FALSE,
    expires_at TIMESTAMPTZ(3) NOT NULL
);
CREATE INDEX listing_rewrites_sku_idx ON listing_rewrites(sku);
