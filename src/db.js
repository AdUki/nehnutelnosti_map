import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import fs from 'node:fs';

const DB_PATH = process.env.DB_PATH || path.resolve(import.meta.dirname, '..', 'data', 'listings.db');

export function openDb(file = DB_PATH) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 60000;
    CREATE TABLE IF NOT EXISTS listings (
      id TEXT PRIMARY KEY,
      title TEXT, slug TEXT,
      category TEXT, category_label TEXT, subcategory TEXT, subcategory_label TEXT,
      transaction_type TEXT,           -- 'predaj' | 'prenajom'
      price REAL, price_text TEXT, price_m2 REAL, price_negotiable INTEGER,
      area REAL, land_area REAL, rooms INTEGER, floor INTEGER, floors_total INTEGER,
      year_built INTEGER, state TEXT, construction TEXT, energy_class TEXT,
      elevator INTEGER, balcony INTEGER, loggia INTEGER, terrace INTEGER, cellar INTEGER,
      garage INTEGER, parking INTEGER, garden INTEGER, furnished TEXT, ownership TEXT, heating TEXT,
      pets INTEGER, is_new INTEGER,
      county TEXT, district TEXT, city TEXT, street TEXT, address TEXT,
      lat REAL, lng REAL, geo_approx INTEGER DEFAULT 0,
      photo TEXT, photo_count INTEGER, has_video INTEGER, has_tour INTEGER, has_floorplan INTEGER,
      advertiser_type TEXT, agency TEXT, is_top INTEGER, is_premium INTEGER, is_dev_project INTEGER,
      description TEXT,
      created_at TEXT, published_at TEXT, updated_at TEXT,
      first_seen TEXT, last_seen TEXT, active INTEGER DEFAULT 1,
      detail_at TEXT, detail_error TEXT,
      data TEXT                          -- full parsed detail JSON
    );
    CREATE INDEX IF NOT EXISTS ix_l_core ON listings(active, transaction_type, category);
    CREATE INDEX IF NOT EXISTS ix_l_geo ON listings(lat, lng);
    CREATE INDEX IF NOT EXISTS ix_l_price ON listings(price);
    CREATE INDEX IF NOT EXISTS ix_l_district ON listings(district);
    CREATE INDEX IF NOT EXISTS ix_l_detail ON listings(detail_at);
    CREATE TABLE IF NOT EXISTS price_history (
      id TEXT NOT NULL, ts TEXT NOT NULL, price REAL, price_text TEXT,
      PRIMARY KEY (id, ts)
    );
    CREATE TABLE IF NOT EXISTS crawl_log (
      ts TEXT PRIMARY KEY, kind TEXT, message TEXT
    );
    CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);
  `);
  const cols = new Set(db.prepare('PRAGMA table_info(listings)').all().map((c) => c.name));
  if (!cols.has('deal_score')) db.exec('ALTER TABLE listings ADD COLUMN deal_score REAL');
  if (!cols.has('city_part')) db.exec('ALTER TABLE listings ADD COLUMN city_part TEXT');
  return db;
}

export const now = () => new Date().toISOString();
