-- ATTENZIONE: cancella TUTTI i dati (oggetti, tag, luoghi, classificazioni) e ricrea lo schema v4.
DROP TABLE IF EXISTS item_tags CASCADE;
DROP TABLE IF EXISTS items CASCADE;
DROP TABLE IF EXISTS locations CASCADE;
DROP TABLE IF EXISTS categories CASCADE;

CREATE TABLE categories (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  parent_id INT REFERENCES categories(id) ON DELETE RESTRICT,
  level INT NOT NULL DEFAULT 1 CHECK (level BETWEEN 1 AND 2)
);
CREATE UNIQUE INDEX idx_categories_parent_name
  ON categories (COALESCE(parent_id, 0), lower(name));

CREATE TABLE locations (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  parent_id INT REFERENCES locations(id) ON DELETE RESTRICT,
  level INT NOT NULL CHECK (level BETWEEN 1 AND 4)
);

CREATE TABLE items (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  item_type TEXT NOT NULL,
  description TEXT NOT NULL,
  notes TEXT DEFAULT '',
  qty INT NOT NULL DEFAULT 1 CHECK (qty >= 1),
  category_id INT REFERENCES categories(id) ON DELETE RESTRICT,
  location_id INT REFERENCES locations(id) ON DELETE RESTRICT,
  needs_check BOOLEAN NOT NULL DEFAULT FALSE,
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

CREATE TABLE item_tags (
  item_id INT REFERENCES items(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY (item_id, tag)
);

CREATE INDEX idx_items_search ON items
USING GIN (to_tsvector('italian', coalesce(item_type,'') || ' ' || coalesce(description,'') || ' ' || coalesce(notes,'') || ' ' || coalesce(action_text,'') || ' ' || coalesce(barcode,'')));

INSERT INTO categories (name, parent_id, level) VALUES
  ('Presepe', NULL, 1),
  ('Fumetti', NULL, 1),
  ('Attrezzi', NULL, 1),
  ('Riviste', NULL, 1),
  ('Cantina', NULL, 1);
