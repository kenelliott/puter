-- PostgreSQL delivers notifications only on commit and folds duplicate SKUs
-- within one transaction. Keep the actual listing data behind the HTTP API.
CREATE FUNCTION notify_listing_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  affected_sku text;
BEGIN
  IF TG_TABLE_NAME = 'messages' THEN
    SELECT item_sku INTO affected_sku FROM conversations
      WHERE id = COALESCE(NEW.conversation_id, OLD.conversation_id);
  ELSIF TG_TABLE_NAME = 'conversations' THEN
    affected_sku := COALESCE(NEW.item_sku, OLD.item_sku);
  ELSE
    affected_sku := COALESCE(NEW.sku, OLD.sku);
  END IF;
  IF affected_sku IS NOT NULL THEN
    PERFORM pg_notify('puter_listings', affected_sku);
  END IF;
  RETURN NULL;
END;
$$;

-- Worker leases and cost reservations update only workflow. They don't change the view.
CREATE TRIGGER listing_changed AFTER INSERT OR DELETE OR UPDATE OF
  revision, phase, title, description, status, asking_cents, minimum_cents, photo,
  condition, channels, facebook_url, ebay_url, created_at, event_at, agreed_cents, notes
  ON items FOR EACH ROW EXECUTE FUNCTION notify_listing_change();
CREATE TRIGGER photo_changed AFTER INSERT OR DELETE ON item_photos
  FOR EACH ROW EXECUTE FUNCTION notify_listing_change();
CREATE TRIGGER conversation_changed AFTER INSERT OR UPDATE OR DELETE ON conversations
  FOR EACH ROW EXECUTE FUNCTION notify_listing_change();
CREATE TRIGGER message_changed AFTER INSERT OR UPDATE OR DELETE ON messages
  FOR EACH ROW EXECUTE FUNCTION notify_listing_change();
