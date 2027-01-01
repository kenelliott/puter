-- Older listings have a product type but no reviewed Facebook category.
ALTER TABLE items ADD COLUMN facebook_category TEXT;
