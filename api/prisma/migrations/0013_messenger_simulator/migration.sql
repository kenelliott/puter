-- Disposable test transcripts share no foreign keys, triggers or delivery queues with the seller inbox.
CREATE TABLE messenger_simulations (
  sku text PRIMARY KEY,
  version uuid NOT NULL DEFAULT gen_random_uuid(),
  state jsonb NOT NULL DEFAULT '{}'::jsonb
);
INSERT INTO messenger_simulations (sku) VALUES ('mixer'), ('headphones'), ('camera');
