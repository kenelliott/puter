-- Combine the seller's review and the previously authorized text independently.
-- Using the review for both would give the assistant access to unapproved details.
WITH converted AS (
  SELECT sku, section, jsonb_set(
    (workflow -> section) - old_key,
    '{agentDescription}',
    to_jsonb(COALESCE((
      SELECT string_agg(
        CASE entry ->> 'source'
          WHEN 'Reference' THEN 'Reference specification: '
          WHEN 'Observed' THEN 'Photo observation: '
          WHEN 'Unknown' THEN 'Unverified: '
          ELSE ''
        END || (entry ->> 'text'), E'\n\n' ORDER BY position
      )
      FROM jsonb_array_elements(workflow -> section -> old_key)
        WITH ORDINALITY AS notes(entry, position)
    ), ''))
  ) AS content
  FROM items
  CROSS JOIN (VALUES ('review', 'facts'), ('approval', 'approvedFacts')) AS keys(section, old_key)
  WHERE jsonb_typeof(workflow -> section -> old_key) = 'array'
)
UPDATE items AS i
SET workflow = i.workflow || changes.sections
FROM (
  SELECT sku, jsonb_object_agg(section, content) AS sections
  FROM converted GROUP BY sku
) AS changes
WHERE i.sku = changes.sku;
