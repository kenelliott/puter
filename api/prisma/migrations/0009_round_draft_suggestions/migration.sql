-- Captures start at revision 1. Analysis, research and generation each advance
-- it once. A seller save or retry advances it further. Skip those drafts and
-- require both copies of the generated price to agree before changing either.
WITH candidates AS (
  SELECT sku, revision, asking_cents,
    CASE WHEN asking_cents > 5000 THEN 500 ELSE 100 END AS step
  FROM items
  WHERE sku LIKE 'CAP-%' AND status = 'draft' AND phase IN ('ready', 'needs-info')
    AND revision = 4 AND minimum_cents IS NULL AND asking_cents IS NOT NULL
    AND workflow @> '{"attempts":1,"approval":null,"review":{"minimumCents":null}}'
    AND workflow #> '{review,markets}' = '[]'::jsonb
    AND workflow #> '{review,askingCents}' = to_jsonb(asking_cents)
    AND workflow #> '{research,0}' IS NOT NULL
    AND NOT (workflow ? 'archivedComparables')
), rounded AS (
  SELECT sku, revision, asking_cents,
    greatest(100, round(asking_cents::numeric / step)::integer * step) AS suggestion
  FROM candidates
)
UPDATE items AS item
SET asking_cents = rounded.suggestion,
    workflow = jsonb_set(item.workflow, '{review,askingCents}', to_jsonb(rounded.suggestion)),
    revision = item.revision + 1
FROM rounded
WHERE item.sku = rounded.sku AND item.revision = rounded.revision
  AND item.asking_cents = rounded.asking_cents AND rounded.suggestion <> rounded.asking_cents;
