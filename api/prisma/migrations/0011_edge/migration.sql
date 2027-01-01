-- One personal installation. Rotate scope to invalidate work across pause/resume and pairing.
CREATE TABLE edge_access (
  id integer PRIMARY KEY CHECK (id = 1),
  origin text,
  code_hash text,
  token_hash text,
  expires_at timestamptz(3),
  scope uuid NOT NULL DEFAULT gen_random_uuid(),
  paused boolean NOT NULL DEFAULT false
);
INSERT INTO edge_access (id) VALUES (1);

-- A possible remote draft survives approval changes until explicitly reconciled.
CREATE TABLE facebook_preparations (
  sku text PRIMARY KEY REFERENCES items(sku) ON UPDATE CASCADE ON DELETE CASCADE,
  version uuid NOT NULL DEFAULT gen_random_uuid(),
  paused boolean NOT NULL DEFAULT false,
  prepared_revision integer,
  trial jsonb
);

ALTER TABLE conversations
  ADD COLUMN taken_over boolean NOT NULL DEFAULT false,
  ADD COLUMN review_reason text,
  ADD COLUMN latest_request uuid;

CREATE TABLE reply_requests (
  id uuid PRIMARY KEY,
  message_id text NOT NULL REFERENCES messages(id) ON UPDATE CASCADE ON DELETE CASCADE,
  revision integer NOT NULL,
  version uuid NOT NULL,
  scope uuid NOT NULL,
  model text NOT NULL,
  policy text NOT NULL,
  outcome text NOT NULL DEFAULT 'queued',
  proposal jsonb,
  expires_at timestamptz(3) NOT NULL DEFAULT clock_timestamp() + interval '60 seconds'
);
CREATE INDEX reply_requests_message_id_idx ON reply_requests(message_id);
CREATE INDEX reply_requests_outcome_expires_at_idx ON reply_requests(outcome, expires_at);
