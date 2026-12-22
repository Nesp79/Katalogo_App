require('dotenv').config();
const path = require('path');
const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');

const app = express();
const PORT = process.env.PORT || 3000;
const APP_PIN = (process.env.APP_PIN || '').trim();

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL mancante');
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

app.use(cors());
app.use(express.json({ limit: '25mb' }));

app.use('/api', (req, res, next) => {
  if (!APP_PIN) return next();
  const pin = (req.header('x-app-pin') || '').trim();
  if (pin !== APP_PIN) {
    return res.status(401).json({ error: 'PIN non valido' });
  }
  next();
});

async function ensureSchema() {
  await pool.query(`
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

    ALTER TABLE items ADD COLUMN IF NOT EXISTS container_id INT REFERENCES containers(id) ON DELETE SET NULL;
    ALTER TABLE items ADD COLUMN IF NOT EXISTS to_discard BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE items ADD COLUMN IF NOT EXISTS expiry_date DATE;
    ALTER TABLE items ADD COLUMN IF NOT EXISTS warranty_until DATE;
    ALTER TABLE items ADD COLUMN IF NOT EXISTS receipt_ref TEXT DEFAULT '';
    ALTER TABLE items ADD COLUMN IF NOT EXISTS attachments JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE items ADD COLUMN IF NOT EXISTS barcode TEXT DEFAULT '';
    ALTER TABLE items ADD COLUMN IF NOT EXISTS internal_barcode TEXT DEFAULT '';
    ALTER TABLE items ADD COLUMN IF NOT EXISTS photos JSONB NOT NULL DEFAULT '[]'::jsonb;

    CREATE TABLE IF NOT EXISTS item_tags (
      item_id INT REFERENCES items(id) ON DELETE CASCADE,
      tag TEXT NOT NULL,
      PRIMARY KEY (item_id, tag)
    );
  `);
}

async function getNextCode(client, table, prefix, attempt = 0) {
  const { rows } = await client.query(`
    SELECT GREATEST(
      COALESCE(MAX((regexp_match(code, '(\d+)'))[1]::int), 0),
      COALESCE(MAX(id), 0)
    ) + 1 + $1 AS next_num
    FROM ${table}
  `, [attempt]);
  const num = rows[0]?.next_num || 1;
  return prefix + '-' + String(num).padStart(4, '0');
}

async function getLocationLevel(client, parentId) {
  if (!parentId) return 1;
  const { rows } = await client.query('SELECT level FROM locations WHERE id = $1', [parentId]);
  if (!rows.length) throw new Error('Nodo padre non trovato');
  return rows[0].level + 1;
}

async function getCategoryLevel(client, parentId) {
  if (!parentId) return 1;
  const { rows } = await client.query('SELECT level FROM categories WHERE id = $1', [parentId]);
  if (!rows.length) throw new Error('Classificazione padre non trovata');
  return rows[0].level + 1;
}

function normalizePhotos(photos, fallbackImageData) {
  const list = Array.isArray(photos) ? photos.filter(p => p && p.data) : [];
  if (!list.length && fallbackImageData) {
    return [{ id: 'legacy-0', data: fallbackImageData, is_primary: true }];
  }
  if (!list.length) return [];
  let hasPrimary = list.some(p => p.is_primary);
  return list.map((p, idx) => ({
    id: p.id || `ph-${idx}-${Date.now()}`,
    data: String(p.data),
    is_primary: hasPrimary ? Boolean(p.is_primary) : idx === 0
  }));
}

function toJsonbParam(val) {
  if (val === null || val === undefined || val === '') return '[]';
  if (typeof val === 'string') {
    const t = val.trim();
    if (!t) return '[]';
    try {
      const parsed = JSON.parse(t);
      return JSON.stringify(Array.isArray(parsed) ? parsed : []);
    } catch {
      return '[]';
    }
  }
  return JSON.stringify(Array.isArray(val) ? val : []);
}

function normalizeAttachments(attachments) {
  if (!Array.isArray(attachments)) return [];
  return attachments
    .map(a => ({
      label: String(a?.label || a?.name || a?.url || '').trim(),
      url: String(a?.url || '').trim()
    }))
    .filter(a => a.url);
}

app.get('/api/bootstrap', async (req, res) => {
  try {
    const [catsRes, locsRes, contsRes, logsRes, itemsRes] = await Promise.all([
      pool.query(`
        WITH RECURSIVE cat_tree AS (
          SELECT id, name, parent_id, level, name::text AS full_path
          FROM categories WHERE parent_id IS NULL
          UNION ALL
          SELECT c.id, c.name, c.parent_id, c.level, cat_tree.full_path || ' › ' || c.name
          FROM categories c JOIN cat_tree ON c.parent_id = cat_tree.id
        )
        SELECT id, name, parent_id, level, full_path FROM cat_tree ORDER BY full_path ASC
      `),
      pool.query(`
        WITH RECURSIVE tree AS (
          SELECT id, name, parent_id, level, name::text AS full_path
          FROM locations WHERE parent_id IS NULL
          UNION ALL
          SELECT l.id, l.name, l.parent_id, l.level, tree.full_path || ' › ' || l.name
          FROM locations l JOIN tree ON l.parent_id = tree.id
        )
        SELECT id, name, parent_id, level, full_path FROM tree ORDER BY full_path ASC
      `),
      pool.query(`
        WITH RECURSIVE loc_tree AS (
          SELECT id, name::text AS full_path FROM locations WHERE parent_id IS NULL
          UNION ALL
          SELECT l.id, loc_tree.full_path || ' › ' || l.name FROM locations l JOIN loc_tree ON l.parent_id = loc_tree.id
        )
        SELECT
          c.id, c.code, c.description, c.container_type, c.location_id,
          COALESCE(lt.full_path, 'Non assegnato') AS location_path,
          c.image_data, COALESCE(c.notes, '') AS notes, c.created_at,
          COUNT(i.id)::int AS item_count
        FROM containers c
        LEFT JOIN loc_tree lt ON lt.id = c.location_id
        LEFT JOIN items i ON i.container_id = c.id
        GROUP BY c.id, lt.full_path
        ORDER BY c.id DESC
      `),
      pool.query(`
        WITH RECURSIVE loc_tree AS (
          SELECT id, name::text AS full_path FROM locations WHERE parent_id IS NULL
          UNION ALL
          SELECT l.id, loc_tree.full_path || ' › ' || l.name FROM locations l JOIN loc_tree ON l.parent_id = loc_tree.id
        )
        SELECT
          cl.id, cl.container_id, c.code AS container_code, c.description AS container_desc,
          cl.from_location_id, COALESCE(lf.full_path, 'Non assegnato') AS from_location_path,
          cl.to_location_id, COALESCE(lt.full_path, 'Non assegnato') AS to_location_path,
          COALESCE(cl.note, '') AS note, cl.moved_at
        FROM container_logs cl
        JOIN containers c ON c.id = cl.container_id
        LEFT JOIN loc_tree lf ON lf.id = cl.from_location_id
        LEFT JOIN loc_tree lt ON lt.id = cl.to_location_id
        ORDER BY cl.moved_at DESC, cl.id DESC
        LIMIT 250
      `),
      pool.query(`
        WITH RECURSIVE loc_tree AS (
          SELECT id, name::text AS full_path FROM locations WHERE parent_id IS NULL
          UNION ALL
          SELECT l.id, loc_tree.full_path || ' › ' || l.name FROM locations l JOIN loc_tree ON l.parent_id = loc_tree.id
        ),
        cat_tree AS (
          SELECT id, name::text AS full_path FROM categories WHERE parent_id IS NULL
          UNION ALL
          SELECT c.id, cat_tree.full_path || ' › ' || c.name FROM categories c JOIN cat_tree ON c.parent_id = cat_tree.id
        )
        SELECT
          i.id, i.code, i.item_type, i.description, i.notes, i.qty,
          i.category_id, COALESCE(ct.full_path, '') AS category_name,
          i.location_id, COALESCE(lt.full_path, 'Non assegnato') AS location_path,
          i.container_id,
          COALESCE(cn.code, '') AS container_code,
          COALESCE(cn.description, '') AS container_desc,
          i.needs_check,
          i.to_discard,
          COALESCE(i.action_text, '') AS action_text,
          to_char(i.check_date, 'YYYY-MM-DD') AS check_date,
          to_char(i.expiry_date, 'YYYY-MM-DD') AS expiry_date,
          to_char(i.warranty_until, 'YYYY-MM-DD') AS warranty_until,
          COALESCE(i.receipt_ref, '') AS receipt_ref,
          COALESCE(i.attachments, '[]'::jsonb) AS attachments,
          COALESCE(i.barcode, '') AS barcode,
          COALESCE(i.internal_barcode, '') AS internal_barcode,
          COALESCE(i.photos, '[]'::jsonb) AS photos,
          i.image_data,
          i.created_at,
          COALESCE(array_remove(array_agg(DISTINCT it.tag), NULL), '{}') AS tags
        FROM items i
        LEFT JOIN cat_tree ct ON ct.id = i.category_id
        LEFT JOIN loc_tree lt ON lt.id = i.location_id
        LEFT JOIN containers cn ON cn.id = i.container_id
        LEFT JOIN item_tags it ON it.item_id = i.id
        GROUP BY i.id, ct.full_path, lt.full_path, cn.code, cn.description
        ORDER BY i.id DESC
      `)
    ]);
    const items = itemsRes.rows.map(i => {
      const photos = normalizePhotos(i.photos, i.image_data);
      const primary = photos.find(p => p.is_primary) || photos[0] || null;
      return {
        ...i,
        photos,
        image_data: primary ? primary.data : (i.image_data || null),
        attachments: normalizeAttachments(i.attachments)
      };
    });
    res.json({
      categories: catsRes.rows,
      locations: locsRes.rows,
      containers: contsRes.rows,
      container_logs: logsRes.rows,
      items
    });
  } catch (err) {
    console.error('Errore /api/bootstrap:', err);
    res.status(500).json({ error: 'Errore nel caricamento dati' });
  }
});

// --- CONTAINERS ---
app.post('/api/containers', async (req, res) => {
  const description = String(req.body.description || '').trim();
  const container_type = String(req.body.container_type || '').trim();
  const location_id = req.body.location_id ? Number(req.body.location_id) : null;
  const image_data = req.body.image_data || null;
  const notes = String(req.body.notes || '').trim();
  if (!description) return res.status(400).json({ error: 'Descrizione contenitore obbligatoria' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const code = await getNextCode(client, 'containers', 'CNT', 0);
    const { rows } = await client.query(
      `INSERT INTO containers (code, description, container_type, location_id, image_data, notes)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [code, description, container_type, location_id, image_data, notes]
    );
    const created = rows[0];
    if (location_id) {
      await client.query(
        `INSERT INTO container_logs (container_id, from_location_id, to_location_id, note)
         VALUES ($1, NULL, $2, 'Posizionamento iniziale')`,
        [created.id, location_id]
      );
    }
    await client.query('COMMIT');
    res.status(201).json(created);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Errore POST /api/containers:', err);
    res.status(500).json({ error: 'Errore salvataggio contenitore' });
  } finally {
    client.release();
  }
});

app.put('/api/containers/:id', async (req, res) => {
  const id = Number(req.params.id);
  const description = String(req.body.description || '').trim();
  const container_type = String(req.body.container_type || '').trim();
  const location_id = req.body.location_id ? Number(req.body.location_id) : null;
  const image_data = req.body.image_data || null;
  const notes = String(req.body.notes || '').trim();
  const move_note = String(req.body.move_note || '').trim();
  if (!description) return res.status(400).json({ error: 'Descrizione contenitore obbligatoria' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: prevRows } = await client.query('SELECT location_id FROM containers WHERE id = $1 FOR UPDATE', [id]);
    if (!prevRows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Contenitore non trovato' });
    }
    const prevLoc = prevRows[0].location_id ? Number(prevRows[0].location_id) : null;

    const { rows } = await client.query(
      `UPDATE containers
       SET description=$1, container_type=$2, location_id=$3, image_data=$4, notes=$5
       WHERE id=$6 RETURNING *`,
      [description, container_type, location_id, image_data, notes, id]
    );

    if (prevLoc !== location_id) {
      await client.query(
        `INSERT INTO container_logs (container_id, from_location_id, to_location_id, note)
         VALUES ($1, $2, $3, $4)`,
        [id, prevLoc, location_id, move_note || 'Spostamento contenitore']
      );
    }

    await client.query('COMMIT');
    res.json(rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Errore PUT /api/containers/:id:', err);
    res.status(500).json({ error: 'Errore aggiornamento contenitore' });
  } finally {
    client.release();
  }
});

app.delete('/api/containers/:id', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT COUNT(*)::int AS cnt FROM items WHERE container_id = $1', [req.params.id]);
    if ((rows[0]?.cnt || 0) > 0) {
      return res.status(409).json({ error: `Impossibile eliminare: contiene ${rows[0].cnt} oggetti` });
    }
    await pool.query('DELETE FROM containers WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(409).json({ error: 'Impossibile eliminare il contenitore' });
  }
});

// --- CATEGORIES ---
app.post('/api/categories', async (req, res) => {
  const name = (req.body.name || '').trim();
  const parentId = req.body.parent_id ? Number(req.body.parent_id) : null;
  if (!name) return res.status(400).json({ error: 'Nome obbligatorio' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const level = await getCategoryLevel(client, parentId);
    if (level > 2) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Massimo 2 livelli consentiti per le classificazioni' });
    }
    const { rows } = await client.query(
      'INSERT INTO categories (name, parent_id, level) VALUES ($1, $2, $3) RETURNING *',
      [name, parentId, level]
    );
    await client.query('COMMIT');
    res.status(201).json(rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') return res.status(409).json({ error: 'Classificazione già presente in questo livello' });
    res.status(400).json({ error: err.message || 'Errore salvataggio classificazione' });
  } finally {
    client.release();
  }
});

app.delete('/api/categories/:id', async (req, res) => {
  try {
    const { rowCount } = await pool.query('SELECT 1 FROM categories WHERE parent_id = $1 LIMIT 1', [req.params.id]);
    if (rowCount > 0) return res.status(409).json({ error: 'Impossibile eliminare: ha sottoclassificazioni' });
    await pool.query('DELETE FROM categories WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(409).json({ error: 'Impossibile eliminare: classificazione in uso' });
  }
});

// --- LOCATIONS ---
app.post('/api/locations', async (req, res) => {
  const name = (req.body.name || '').trim();
  const parentId = req.body.parent_id ? Number(req.body.parent_id) : null;
  if (!name) return res.status(400).json({ error: 'Nome obbligatorio' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const level = await getLocationLevel(client, parentId);
    if (level > 4) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Massimo 4 livelli consentiti' });
    }
    const { rows } = await client.query(
      'INSERT INTO locations (name, parent_id, level) VALUES ($1, $2, $3) RETURNING *',
      [name, parentId, level]
    );
    await client.query('COMMIT');
    res.status(201).json(rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(400).json({ error: err.message || 'Errore salvataggio luogo' });
  } finally {
    client.release();
  }
});

app.delete('/api/locations/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM locations WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(409).json({ error: 'Impossibile eliminare: ha sottolivelli, contenitori o oggetti collegati' });
  }
});

// --- ITEMS ---
app.post('/api/items', async (req, res) => {
  const {
    item_type, description, notes = '', qty = 1,
    category_id, location_id, container_id = null, needs_check = false, to_discard = false, action_text = '',
    check_date = null, expiry_date = null, warranty_until = null,
    receipt_ref = '', attachments = [], barcode = '', internal_barcode = '',
    photos = [], image_data = null, tags = []
  } = req.body;
  if (!item_type || !description) return res.status(400).json({ error: 'Oggetto e descrizione obbligatori' });

  const cleanTags = [...new Set((Array.isArray(tags) ? tags : []).map(t => String(t).trim().toLowerCase()).filter(Boolean))];
  const normPhotos = normalizePhotos(photos, image_data);
  const primaryPhoto = normPhotos.find(p => p.is_primary) || normPhotos[0] || null;
  const normAttachments = normalizeAttachments(attachments);

  const client = await pool.connect();
  try {
    let item = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await client.query('BEGIN');
        const code = await getNextCode(client, 'items', 'CAT', attempt);
        const { rows } = await client.query(
          `INSERT INTO items (
            code, item_type, description, notes, qty, category_id, location_id, container_id,
            needs_check, to_discard, action_text, check_date, expiry_date, warranty_until,
            receipt_ref, attachments, barcode, internal_barcode, photos, image_data
          ) VALUES (
            $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,
            CASE WHEN $15::text IS NULL OR btrim($15::text) = '' THEN '[]'::jsonb ELSE ($15::text)::jsonb END,
            $16,$17,$18,
            CASE WHEN $19::text IS NULL OR btrim($19::text) = '' THEN '[]'::jsonb ELSE ($19::text)::jsonb END,
            $20
          )
          RETURNING *`,
          [
            code,
            String(item_type).trim(),
            String(description).trim(),
            String(notes || '').trim(),
            Math.max(1, Number(qty) || 1),
            category_id || null,
            location_id || null,
            container_id || null,
            Boolean(needs_check),
            Boolean(to_discard),
            String(action_text || '').trim(),
            check_date || null,
            expiry_date || null,
            warranty_until || null,
            String(receipt_ref || '').trim(),
            toJsonbParam(normAttachments),
            String(barcode || '').trim(),
            String(internal_barcode || '').trim(),
            toJsonbParam(normPhotos),
            primaryPhoto ? primaryPhoto.data : null
          ]
        );
        item = rows[0];
        for (const tag of cleanTags) {
          await client.query('INSERT INTO item_tags (item_id, tag) VALUES ($1, $2) ON CONFLICT DO NOTHING', [item.id, tag]);
        }
        await client.query('COMMIT');
        break;
      } catch (err) {
        await client.query('ROLLBACK');
        if (err.code === '23505' && err.constraint === 'items_code_key' && attempt < 2) continue;
        throw err;
      }
    }
    res.status(201).json({ ...item, tags: cleanTags });
  } catch (err) {
    console.error('Errore POST /api/items:', err);
    if (err && err.code === '22P02') {
      return res.status(400).json({ error: 'Formato JSON non valido in allegati o foto (22P02)' });
    }
    res.status(500).json({ error: 'Errore salvataggio oggetto' });
  } finally {
    client.release();
  }
});

app.put('/api/items/:id', async (req, res) => {
  const id = Number(req.params.id);
  const {
    item_type, description, notes = '', qty = 1,
    category_id, location_id, container_id = null, needs_check = false, to_discard = false, action_text = '',
    check_date = null, expiry_date = null, warranty_until = null,
    receipt_ref = '', attachments = [], barcode = '', internal_barcode = '',
    photos = [], image_data = null, tags = []
  } = req.body;
  const normPhotos = normalizePhotos(photos, image_data);
  const primaryPhoto = normPhotos.find(p => p.is_primary) || normPhotos[0] || null;
  const normAttachments = normalizeAttachments(attachments);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `UPDATE items SET
        item_type=$1, description=$2, notes=$3, qty=$4, category_id=$5, location_id=$6, container_id=$7,
        needs_check=$8, to_discard=$9, action_text=$10, check_date=$11, expiry_date=$12, warranty_until=$13,
        receipt_ref=$14,
        attachments=CASE WHEN $15::text IS NULL OR btrim($15::text) = '' THEN '[]'::jsonb ELSE ($15::text)::jsonb END,
        barcode=$16, internal_barcode=$17,
        photos=CASE WHEN $18::text IS NULL OR btrim($18::text) = '' THEN '[]'::jsonb ELSE ($18::text)::jsonb END,
        image_data=$19
       WHERE id=$20 RETURNING *`,
      [
        String(item_type).trim(),
        String(description).trim(),
        String(notes || '').trim(),
        Math.max(1, Number(qty) || 1),
        category_id || null,
        location_id || null,
        container_id || null,
        Boolean(needs_check),
        Boolean(to_discard),
        String(action_text || '').trim(),
        check_date || null,
        expiry_date || null,
        warranty_until || null,
        String(receipt_ref || '').trim(),
        toJsonbParam(normAttachments),
        String(barcode || '').trim(),
        String(internal_barcode || '').trim(),
        toJsonbParam(normPhotos),
        primaryPhoto ? primaryPhoto.data : null,
        id
      ]
    );
    if (!rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Oggetto non trovato' });
    }
    await client.query('DELETE FROM item_tags WHERE item_id = $1', [id]);
    const cleanTags = [...new Set((Array.isArray(tags) ? tags : []).map(t => String(t).trim().toLowerCase()).filter(Boolean))];
    for (const tag of cleanTags) {
      await client.query('INSERT INTO item_tags (item_id, tag) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, tag]);
    }
    await client.query('COMMIT');
    res.json({ ...rows[0], tags: cleanTags });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Errore PUT /api/items/:id:', err);
    res.status(500).json({ error: 'Errore aggiornamento oggetto' });
  } finally {
    client.release();
  }
});

app.post('/api/items/:id/duplicate', async (req, res) => {
  const srcId = Number(req.params.id);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: srcRows } = await client.query('SELECT * FROM items WHERE id = $1', [srcId]);
    if (!srcRows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Oggetto non trovato' });
    }
    const s = srcRows[0];
    const code = await getNextCode(client, 'items', 'CAT', 0);
    const { rows } = await client.query(
      `INSERT INTO items (
        code, item_type, description, notes, qty, category_id, location_id, container_id,
        needs_check, action_text, check_date, expiry_date, warranty_until,
        receipt_ref, attachments, barcode, internal_barcode, photos, image_data
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,
        CASE WHEN $15::text IS NULL OR btrim($15::text) = '' THEN '[]'::jsonb ELSE ($15::text)::jsonb END,
        $16,$17,
        CASE WHEN $18::text IS NULL OR btrim($18::text) = '' THEN '[]'::jsonb ELSE ($18::text)::jsonb END,
        $19
      )
      RETURNING *`,
      [
        code, s.item_type, `${s.description} (copia)`, s.notes, s.qty, s.category_id, s.location_id, s.container_id,
        s.needs_check, s.to_discard, s.action_text, s.check_date, s.expiry_date, s.warranty_until,
        s.receipt_ref, toJsonbParam(s.attachments), s.barcode, s.internal_barcode,
        toJsonbParam(s.photos), s.image_data
      ]
    );
    const dup = rows[0];
    await client.query(
      `INSERT INTO item_tags (item_id, tag) SELECT $1, tag FROM item_tags WHERE item_id = $2 ON CONFLICT DO NOTHING`,
      [dup.id, srcId]
    );
    await client.query('COMMIT');
    res.status(201).json(dup);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Errore duplicate:', err);
    res.status(500).json({ error: 'Errore duplicazione oggetto' });
  } finally {
    client.release();
  }
});

app.delete('/api/items/:id', async (req, res) => {
  await pool.query('DELETE FROM items WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
});

app.use(express.static(path.join(__dirname, '..', 'public')));
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

async function start() {
  try {
    await ensureSchema();
  } catch (err) {
    console.error('Errore migrazione schema:', err.message);
  }
  app.listen(PORT, () => console.log(`App Catalogo v6 in ascolto su porta ${PORT}`));
}

start();
