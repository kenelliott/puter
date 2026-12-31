-- Existing unpriced drafts must survive the upgrade.
ALTER TABLE items
  ADD COLUMN asking_cents integer CHECK (asking_cents > 0),
  ADD COLUMN minimum_cents integer CHECK (minimum_cents > 0),
  ADD CONSTRAINT valid_prices CHECK (
    minimum_cents IS NULL OR (asking_cents IS NOT NULL AND minimum_cents <= asking_cents)
  );
--> statement-breakpoint
CREATE TABLE seed_history (version integer PRIMARY KEY);
