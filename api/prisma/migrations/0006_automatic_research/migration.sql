-- Retain old seller entries outside both editable review data and pricing inputs.
-- A seller's chosen asking price and any existing approval stay unchanged.
UPDATE items
SET workflow = (workflow #- '{review,manual}')
  || CASE WHEN workflow #> '{review,manual}' <> '[]'::jsonb
    THEN jsonb_build_object('archivedComparables', workflow #> '{review,manual}')
    ELSE '{}'::jsonb END
  || CASE WHEN workflow #>> '{analysis,model}' = 'WH-1000XM5'
    AND jsonb_array_length(workflow -> 'research') > 0
    THEN jsonb_build_object('research', (
      SELECT jsonb_agg(
        CASE WHEN entry ->> 'source' ~ '^Demo [1-4]$' AND entry ->> 'url' = ''
          THEN entry || jsonb_build_object(
            'source', 'Sample listing ' || right(entry ->> 'source', 1),
            'url', '/?sample-listing=xm5-' || right(entry ->> 'source', 1))
          ELSE entry END ORDER BY position
      )
      FROM jsonb_array_elements(workflow -> 'research') WITH ORDINALITY AS sources(entry, position)
    ))
    ELSE '{}'::jsonb END
WHERE workflow -> 'review' ? 'manual';
