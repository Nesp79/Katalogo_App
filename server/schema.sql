CREATE TABLE IF NOT EXISTS categories (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS locations (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  parent_id INT REFERENCES locations(id) ON DELETE RESTRICT,
  level INT NOT NULL CHECK (level BETWEEN 1 AND 4)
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
  needs_check BOOLEAN NOT NULL DEFAULT FALSE,
  check_date DATE,
  image_data TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE items ADD COLUMN IF NOT EXISTS needs_check BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE items ADD COLUMN IF NOT EXISTS check_date DATE;
ALTER TABLE items ADD COLUMN IF NOT EXISTS image_data TEXT;

CREATE TABLE IF NOT EXISTS item_tags (
  item_id INT REFERENCES items(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY (item_id, tag)
);

CREATE INDEX IF NOT EXISTS idx_items_search ON items
USING GIN (to_tsvector('italian', coalesce(item_type,'') || ' ' || coalesce(description,'') || ' ' || coalesce(notes,'')));

INSERT INTO categories (name) VALUES
  ('Presepe'), ('Fumetti'), ('Attrezzi'), ('Riviste'), ('Cantina')
ON CONFLICT (name) DO NOTHING;
