-- Riparazione e blindatura colonne JSONB su tabella items (PostgreSQL)
BEGIN;

-- 1. Assicura colonne e default JSONB
ALTER TABLE items ADD COLUMN IF NOT EXISTS to_discard BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE items ADD COLUMN IF NOT EXISTS attachments JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE items ADD COLUMN IF NOT EXISTS photos JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE items ALTER COLUMN attachments SET DEFAULT '[]'::jsonb;
ALTER TABLE items ALTER COLUMN photos SET DEFAULT '[]'::jsonb;

-- 2. Ripara eventuali record con NULL o JSON non array
UPDATE items
SET attachments = '[]'::jsonb
WHERE attachments IS NULL OR jsonb_typeof(attachments) <> 'array';

UPDATE items
SET photos = '[]'::jsonb
WHERE photos IS NULL OR jsonb_typeof(photos) <> 'array';

COMMIT;

-- Verifica rapida
SELECT
  COUNT(*) AS total_items,
  COUNT(*) FILTER (WHERE jsonb_typeof(attachments) = 'array') AS valid_attachments,
  COUNT(*) FILTER (WHERE jsonb_typeof(photos) = 'array') AS valid_photos
FROM items;
