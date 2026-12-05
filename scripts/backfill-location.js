// Fill county/district/city from the card address for listings without a fetched detail.
import { openDb } from '../src/db.js';
import { locationFromAddress, COUNTY_NAMES, roomsFromLabel } from '../src/crawler.js';
import { DISTRICTS } from '../src/districts.js';

const db = openDb();
// district name -> county slug, learned from listings that already have a detail
const byDistrict = new Map(db.prepare('SELECT DISTINCT district, county FROM listings WHERE county IS NOT NULL AND district IS NOT NULL').all().map((r) => [r.district, r.county]));
const slugOf = Object.fromEntries(Object.entries(COUNTY_NAMES).map(([k, v]) => [v, k]));
const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[\s-]+/g, '-');
const countyByDistrictSlug = new Map(Object.entries(DISTRICTS).flatMap(([c, ds]) => ds.map((d) => [d, c])));
const rows = db.prepare('SELECT id, address FROM listings WHERE district IS NULL AND address IS NOT NULL').all();
const st = db.prepare('UPDATE listings SET county = COALESCE(county, ?), district = ?, city = COALESCE(city, ?), street = COALESCE(street, ?) WHERE id = ?');
db.exec('BEGIN');
let n = 0;
for (const r of rows) {
  const loc = locationFromAddress(r.address);
  if (!loc.district) continue;
  const county = byDistrict.get(loc.district) || COUNTY_NAMES[countyByDistrictSlug.get(norm(loc.district))] || null;
  st.run(county, loc.district, loc.city, loc.street, r.id);
  n++;
}
db.exec('COMMIT');
console.log(`backfilled ${n}/${rows.length}`);
const rr = db.prepare('SELECT id, subcategory_label, price, area FROM listings WHERE detail_at IS NULL').all();
const st2 = db.prepare('UPDATE listings SET rooms = COALESCE(rooms, ?), price_m2 = COALESCE(price_m2, ?) WHERE id = ?');
db.exec('BEGIN');
for (const r of rr) st2.run(roomsFromLabel(r.subcategory_label), r.price > 1 && r.area > 0 ? Math.round((r.price / r.area) * 100) / 100 : null, r.id);
db.exec('COMMIT');
console.log(`rooms/price_m2 for ${rr.length}`);
void slugOf;
