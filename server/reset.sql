-- ATTENZIONE: cancella TUTTI i dati e ricrea lo schema v5 completo.
DROP TABLE IF EXISTS item_tags CASCADE;
DROP TABLE IF EXISTS items CASCADE;
DROP TABLE IF EXISTS container_logs CASCADE;
DROP TABLE IF EXISTS containers CASCADE;
DROP TABLE IF EXISTS locations CASCADE;
DROP TABLE IF EXISTS categories CASCADE;

CREATE TABLE IF NOT EXISTS categories (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  parent_id INT REFERENCES categories(id) ON DELETE RESTRICT,
  level INT NOT NULL DEFAULT 1 CHECK (level BETWEEN 1 AND 2)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_categories_parent_name
  ON categories (COALESCE(parent_id, 0), lower(name));

CREATE TABLE IF NOT EXISTS locations (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  parent_id INT REFERENCES locations(id) ON DELETE RESTRICT,
  level INT NOT NULL CHECK (level BETWEEN 1 AND 4)
);

CREATE TABLE IF NOT EXISTS containers (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL,
  container_type TEXT NOT NULL DEFAULT '',
  location_id INT REFERENCES locations(id) ON DELETE RESTRICT,
  image_data TEXT,
  notes TEXT DEFAULT '',
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS container_logs (
  id SERIAL PRIMARY KEY,
  container_id INT NOT NULL REFERENCES containers(id) ON DELETE CASCADE,
  from_location_id INT REFERENCES locations(id) ON DELETE SET NULL,
  to_location_id INT REFERENCES locations(id) ON DELETE SET NULL,
  note TEXT DEFAULT '',
  moved_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS items (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  item_type TEXT NOT NULL,
  description TEXT NOT NULL,
  notes TEXT DEFAULT '',
  qty INT NOT NULL DEFAULT 1 CHECK (qty >= 1),
  category_id INT REFERENCES categories(id) ON DELETE RESTRICT,
  location_id INT REFERENCES locations(id) ON DELETE RESTRICT,
  container_id INT REFERENCES containers(id) ON DELETE SET NULL,
  needs_check BOOLEAN NOT NULL DEFAULT FALSE,
  to_discard BOOLEAN NOT NULL DEFAULT FALSE,
  action_text TEXT DEFAULT '',
  check_date DATE,
  expiry_date DATE,
  warranty_until DATE,
  receipt_ref TEXT DEFAULT '',
  attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
  barcode TEXT DEFAULT '',
  internal_barcode TEXT DEFAULT '',
  photos JSONB NOT NULL DEFAULT '[]'::jsonb,
  image_data TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS item_tags (
  item_id INT REFERENCES items(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY (item_id, tag)
);

CREATE INDEX IF NOT EXISTS idx_items_search ON items
USING GIN (to_tsvector('italian', coalesce(item_type,'') || ' ' || coalesce(description,'') || ' ' || coalesce(notes,'') || ' ' || coalesce(action_text,'') || ' ' || coalesce(barcode,'')));

INSERT INTO categories (name, parent_id, level)
SELECT v.name, NULL, 1
FROM (VALUES ('Presepe'), ('Fumetti'), ('Attrezzi'), ('Riviste'), ('Cantina')) AS v(name)
WHERE NOT EXISTS (SELECT 1 FROM categories c WHERE c.parent_id IS NULL AND lower(c.name) = lower(v.name));
