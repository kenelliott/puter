-- One revision governs both the private review and the public item fields.
-- Existing manual listings have no workflow and continue to use their cover URL.
ALTER TABLE items
  ADD COLUMN phase text,
  ADD COLUMN workflow jsonb,
  ADD CONSTRAINT capture_state CHECK (
    (phase IS NULL AND workflow IS NULL) OR
    (workflow IS NOT NULL AND phase IS NOT NULL AND phase IN
      ('uploading','analyzing','researching','generating','needs-info','ready','failed','approved','published'))
  );

CREATE TABLE item_photos (
  sku text NOT NULL REFERENCES items(sku) ON UPDATE CASCADE ON DELETE CASCADE,
  digest text NOT NULL,
  original bytea NOT NULL,
  preview bytea NOT NULL,
  PRIMARY KEY(sku, digest)
);
