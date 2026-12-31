CREATE TABLE items (
  sku text PRIMARY KEY,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 150),
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'pending', 'sold')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0)
);
