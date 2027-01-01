-- Test conversations belong to one approval. Confirmation advances the item
-- revision but keeps that approval. Revocation, replacement or deletion ends it.
CREATE FUNCTION forget_simulation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR
     OLD.workflow #> '{approval,revision}' IS DISTINCT FROM NEW.workflow #> '{approval,revision}' THEN
    DELETE FROM messenger_simulations WHERE sku = OLD.sku;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER approval_simulation_cleanup AFTER UPDATE OF workflow OR DELETE ON items
  FOR EACH ROW WHEN (OLD.workflow #> '{approval,revision}' IS NOT NULL)
  EXECUTE FUNCTION forget_simulation();
