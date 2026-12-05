// Geocoding fallback for listings whose detail page has no GPS point.
// Uses OpenStreetMap Nominatim (max 1 request/second, results cached forever in the DB).
// geo_approx: 0 = exact point from the listing, 1 = city/district centre, 2 = street-level geocode.
import { now } from './db.js';

const UA = 'nehnutelnosti-map/1.0 (personal real-estate map; low volume, cached)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Geocoder {
  constructor(db, log = console.log) {
    this.db = db;
    this.log = log;
    db.exec('CREATE TABLE IF NOT EXISTS geocache (q TEXT PRIMARY KEY, lat REAL, lng REAL, ts TEXT)');
    this.get = db.prepare('SELECT lat, lng FROM geocache WHERE q = ?');
    this.put = db.prepare('INSERT OR REPLACE INTO geocache (q, lat, lng, ts) VALUES (?,?,?,?)');
    this.last = 0;
  }

  async lookup(q) {
    const hit = this.get.get(q);
    if (hit) return hit.lat == null ? null : hit;
    const wait = this.last + 1100 - Date.now();
    if (wait > 0) await sleep(wait);
    this.last = Date.now();
    const url = 'https://nominatim.openstreetmap.org/search?' + new URLSearchParams({ q, format: 'jsonv2', limit: '1', countrycodes: 'sk' });
    try {
      const r = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'sk' }, signal: AbortSignal.timeout(20000) });
      if (r.status === 429 || r.status >= 500) { await sleep(30000); return null; }
      const j = await r.json();
      const res = j[0] ? { lat: +j[0].lat, lng: +j[0].lon } : null;
      this.put.run(q, res?.lat ?? null, res?.lng ?? null, now());
      return res;
    } catch {
      return null;
    }
  }

  static cityName(city) {
    // "Bratislava-Petržalka" -> Nominatim knows "Petržalka, Bratislava"
    const m = /^(Bratislava|Košice)-(.+)$/.exec(city || '');
    return m ? `${m[2]}, ${m[1]}` : city;
  }

  async run({ streetLevel = true, onProgress } = {}) {
    const rows = this.db.prepare(`SELECT id, city, district, street, data FROM listings
      WHERE detail_at IS NOT NULL AND active = 1 AND (lat IS NULL OR geo_approx = 1)`).all();
    if (!rows.length) return;
    this.log(`[geo] ${rows.length} listings without exact coordinates`);
    const set = this.db.prepare('UPDATE listings SET lat = ?, lng = ?, geo_approx = ? WHERE id = ?');
    const jitter = (id) => {
      let h = 0;
      for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) | 0;
      return [((h & 0xff) / 255 - 0.5) * 0.003, (((h >> 8) & 0xff) / 255 - 0.5) * 0.002];
    };
    // 1) city level for everything
    const cities = [...new Set(rows.map((r) => `${Geocoder.cityName(r.city)}|${r.district || ''}`))];
    let i = 0;
    for (const key of cities) {
      const [city, district] = key.split('|');
      if (!city || city === 'null') continue;
      const res = (await this.lookup(`${city}, ${district.replace(/^okres /, '')}, Slovensko`)) || (await this.lookup(`${city}, Slovensko`));
      if (res) {
        for (const r of rows) {
          if (`${Geocoder.cityName(r.city)}|${r.district || ''}` !== key) continue;
          const [dx, dy] = jitter(r.id);
          set.run(res.lat + dy, res.lng + dx, 1, r.id);
        }
      }
      onProgress?.({ phase: 'geocode-city', done: ++i, total: cities.length });
    }
    if (!streetLevel) return;
    // 2) street level where a street is known
    const withStreet = rows.filter((r) => r.street && /\p{L}/u.test(r.street) && r.street !== r.city);
    const cur = this.db.prepare('SELECT lat, lng FROM listings WHERE id = ?');
    i = 0;
    for (const r of withStreet) {
      const res = await this.lookup(`${r.street}, ${Geocoder.cityName(r.city)}, Slovensko`);
      const c = cur.get(r.id);
      if (res && (!c?.lat || kmBetween(c.lat, c.lng, res.lat, res.lng) < 10)) {
        const [dx, dy] = jitter(r.id);
        set.run(res.lat + dy / 6, res.lng + dx / 6, 2, r.id);
      }
      onProgress?.({ phase: 'geocode-street', done: ++i, total: withStreet.length });
    }
  }
}

export function kmBetween(a1, o1, a2, o2) {
  const dy = (a2 - a1) * 111.32;
  const dx = (o2 - o1) * 111.32 * Math.cos((a1 * Math.PI) / 180);
  return Math.sqrt(dx * dx + dy * dy);
}
