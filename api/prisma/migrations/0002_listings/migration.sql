ALTER TABLE items
  DROP CONSTRAINT items_status_check,
  ADD CONSTRAINT items_status_check CHECK (status IN ('draft','active','pending','sold','removed')),
  ADD COLUMN photo text,
  ADD COLUMN condition text,
  ADD COLUMN channels text[] NOT NULL DEFAULT '{}',
  ADD COLUMN created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN event_at timestamptz(3),
  ADD COLUMN agreed_cents integer CHECK (agreed_cents > 0),
  ADD COLUMN notes text;

CREATE TABLE conversations (
  id text PRIMARY KEY,
  item_sku text NOT NULL REFERENCES items(sku) ON UPDATE CASCADE ON DELETE CASCADE,
  buyer text NOT NULL,
  channel text NOT NULL
);
CREATE INDEX conversations_item_sku_idx ON conversations(item_sku);

CREATE TABLE messages (
  id text PRIMARY KEY,
  conversation_id text NOT NULL REFERENCES conversations(id) ON UPDATE CASCADE ON DELETE CASCADE,
  sender text NOT NULL CHECK (sender IN ('buyer','seller')),
  body text NOT NULL,
  sent_at timestamptz(3) NOT NULL,
  offer_cents integer CHECK (offer_cents > 0),
  unread boolean NOT NULL DEFAULT false
);
CREATE INDEX messages_conversation_id_sent_at_idx ON messages(conversation_id, sent_at);
