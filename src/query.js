// Translate URL search params into a SQL WHERE clause over the listings table.

const csv = (v) => (v ? String(v).split(',').map((s) => s.trim()).filter(Boolean) : []);
const numOr = (v) => (v === undefined || v === null || v === '' || isNaN(+v) ? null : +v);

export const FEATURES = ['elevator', 'balcony', 'loggia', 'terrace', 'cellar', 'garage', 'parking', 'garden', 'pets', 'is_new', 'has_video', 'has_tour', 'has_floorplan'];

export function buildWhere(p, { skip = [] } = {}) {
  const w = [];
  const a = [];
  const on = (k) => !skip.includes(k);
  const inList = (col, vals) => {
    if (!vals.length) return;
    w.push(`${col} IN (${vals.map(() => '?').join(',')})`);
    a.push(...vals);
  };
  const range = (col, lo, hi) => {
    if (lo != null) { w.push(`${col} >= ?`); a.push(lo); }
    if (hi != null) { w.push(`${col} <= ?`); a.push(hi); }
  };

  if (p.get('inactive') === '1') w.push('active = 0');
  else if (p.get('inactive') !== 'all') w.push('active = 1');

  if (on('tx')) inList('transaction_type', csv(p.get('tx')));
  if (on('cat')) inList('category', csv(p.get('cat')));
  if (on('sub')) inList('subcategory', csv(p.get('sub')));
  if (on('county')) inList('county', csv(p.get('county')));
  if (on('district')) inList('district', csv(p.get('district')));
  if (on('city')) {
    const cities = csv(p.get('city'));
    if (cities.length) {
      w.push(`(${cities.map(() => '(city = ? OR city LIKE ?)').join(' OR ')})`);
      for (const c of cities) a.push(c, `${c}-%`);
    }
  }
  if (on('state')) inList('state', csv(p.get('state')));
  if (on('construction')) inList('construction', csv(p.get('construction')));
  if (on('energy')) {
    const e = csv(p.get('energy'));
    if (e.length) { w.push(`substr(energy_class,1,1) IN (${e.map(() => '?').join(',')})`); a.push(...e); }
  }
  if (on('adv')) inList('advertiser_type', csv(p.get('adv')));
  if (on('rooms')) {
    const r = csv(p.get('rooms')).map(Number).filter((n) => n > 0);
    if (r.length) {
      const parts = r.map((n) => (n >= 5 ? 'rooms >= 5' : 'rooms = ?'));
      w.push(`(${parts.join(' OR ')})`);
      a.push(...r.filter((n) => n < 5));
    }
  }
  range('price', numOr(p.get('price_min')), numOr(p.get('price_max')));
  range('area', numOr(p.get('area_min')), numOr(p.get('area_max')));
  range('price_m2', numOr(p.get('pm2_min')), numOr(p.get('pm2_max')));
  range('land_area', numOr(p.get('land_min')), numOr(p.get('land_max')));
  range('floor', numOr(p.get('floor_min')), numOr(p.get('floor_max')));
  range('year_built', numOr(p.get('year_min')), numOr(p.get('year_max')));
  if (p.get('not_ground') === '1') w.push('(floor IS NULL OR floor > 0)');
  if (p.get('not_top') === '1') w.push('(floor IS NULL OR floors_total IS NULL OR floor < floors_total)');
  if (p.get('has_price') === '1') w.push('price IS NOT NULL AND price > 1');
  for (const f of FEATURES) if (p.get(f) === '1') w.push(`${f} = 1`);
  if (p.get('photos') === '1') w.push('photo IS NOT NULL');
  if (p.get('exact_geo') === '1') w.push('geo_approx = 0 AND lat IS NOT NULL');
  if (p.get('furnished') === '1') w.push("furnished LIKE 'Zariaden%'");
  const days = numOr(p.get('days'));
  if (days) { w.push('COALESCE(published_at, first_seen) >= ?'); a.push(new Date(Date.now() - days * 864e5).toISOString()); }
  const since = p.get('since');
  if (since && !isNaN(Date.parse(since))) { w.push('first_seen >= ?'); a.push(new Date(since).toISOString()); }
  if (p.get('price_drop') === '1') {
    w.push('id IN (SELECT h.id FROM price_history h GROUP BY h.id HAVING COUNT(*) > 1 AND MAX(h.price) > (SELECT price FROM listings l2 WHERE l2.id = h.id))');
  }
  const ids = csv(p.get('ids'));
  if (ids.length) inList('id', ids);
  const excl = csv(p.get('exclude'));
  if (excl.length) { w.push(`id NOT IN (${excl.map(() => '?').join(',')})`); a.push(...excl); }

  const q = (p.get('q') || '').trim();
  if (q) {
    for (const term of q.split(/\s+/).slice(0, 6)) {
      w.push('(title LIKE ? OR address LIKE ? OR description LIKE ? OR agency LIKE ?)');
      const t = `%${term}%`;
      a.push(t, t, t, t);
    }
  }
  if (on('bbox')) {
    const bb = csv(p.get('bbox')).map(Number);
    if (bb.length === 4 && bb.every(Number.isFinite)) {
      w.push('lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?');
      a.push(bb[1], bb[3], bb[0], bb[2]);
    }
  }
  // radius search: near=lat,lng,km
  const near = csv(p.get('near')).map(Number);
  if (near.length === 3 && near.every(Number.isFinite)) {
    const [la, ln, km] = near;
    const dLat = km / 111.32;
    const dLng = km / (111.32 * Math.cos((la * Math.PI) / 180));
    w.push('lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?');
    a.push(la - dLat, la + dLat, ln - dLng, ln + dLng);
  }
  return { where: w.length ? 'WHERE ' + w.join(' AND ') : '', args: a };
}

// Post-filters that SQL cannot do cheaply: polygon and exact radius.
export function postFilter(p) {
  const poly = (p.get('poly') || '').split(';').map((s) => s.split(',').map(Number)).filter((x) => x.length === 2 && x.every(Number.isFinite));
  const near = csv(p.get('near')).map(Number);
  const fns = [];
  if (poly.length >= 3) fns.push((r) => r.lat != null && pointInPolygon(r.lat, r.lng, poly));
  if (near.length === 3 && near.every(Number.isFinite)) fns.push((r) => r.lat != null && haversineKm(near[0], near[1], r.lat, r.lng) <= near[2]);
  return fns.length ? (r) => fns.every((f) => f(r)) : null;
}

export function pointInPolygon(lat, lng, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [yi, xi] = poly[i];
    const [yj, xj] = poly[j];
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function haversineKm(a1, o1, a2, o2) {
  const R = 6371;
  const toR = (d) => (d * Math.PI) / 180;
  const dA = toR(a2 - a1);
  const dO = toR(o2 - o1);
  const h = Math.sin(dA / 2) ** 2 + Math.cos(toR(a1)) * Math.cos(toR(a2)) * Math.sin(dO / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export const SORTS = {
  newest: 'COALESCE(published_at, first_seen) DESC',
  oldest: 'COALESCE(published_at, first_seen) ASC',
  price_asc: 'price IS NULL OR price <= 1, price ASC',
  price_desc: 'price IS NULL, price DESC',
  pm2_asc: 'price_m2 IS NULL OR price_m2 <= 0, price_m2 ASC',
  pm2_desc: 'price_m2 IS NULL, price_m2 DESC',
  area_desc: 'area IS NULL, area DESC',
  area_asc: 'area IS NULL, area ASC',
  updated: 'COALESCE(updated_at, last_seen) DESC',
  deal: 'deal_score IS NULL, deal_score ASC',
};
