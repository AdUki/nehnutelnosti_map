// Market statistics: medians of price per m² per comparable group, and deal scores.
const median = (arr) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const roomBucket = (r) => (r == null ? 'x' : r >= 5 ? '5' : String(r));

// deal_score = listing price/m² ÷ median price/m² of comparable listings
// (same transaction, category, district, room count for apartments). <1 means cheaper than usual.
export function computeDealScores(db) {
  const rows = db.prepare(`SELECT id, transaction_type, category, district, rooms, price_m2 FROM listings
    WHERE active = 1 AND price_m2 > 0 AND area >= 10`).all();
  const groups = new Map();
  const key = (r, withRooms) => `${r.transaction_type}|${r.category}|${r.district}|${withRooms && r.category === 'byty' ? roomBucket(r.rooms) : ''}`;
  for (const r of rows) {
    for (const k of [key(r, true), key(r, false)]) {
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r.price_m2);
    }
  }
  const med = new Map([...groups].filter(([, v]) => v.length >= 5).map(([k, v]) => [k, median(v)]));
  const st = db.prepare('UPDATE listings SET deal_score = ? WHERE id = ?');
  const cur = new Map(db.prepare('SELECT id, deal_score FROM listings WHERE deal_score IS NOT NULL').all().map((r) => [r.id, r.deal_score]));
  const changes = [];
  for (const r of rows) {
    const m = med.get(key(r, true)) ?? med.get(key(r, false));
    const v = m ? Math.round((r.price_m2 / m) * 1000) / 1000 : null;
    if ((cur.get(r.id) ?? null) !== v) changes.push([v, r.id]);
    cur.delete(r.id);
  }
  for (const id of cur.keys()) changes.push([null, id]);
  for (let i = 0; i < changes.length; i += 500) {
    db.exec('BEGIN');
    for (const c of changes.slice(i, i + 500)) st.run(...c);
    db.exec('COMMIT');
  }
}

export function marketStats(db, where, args) {
  const rows = db.prepare(`SELECT district, price, price_m2 FROM listings ${where}`).all(...args);
  const by = new Map();
  for (const r of rows) {
    if (!r.district) continue;
    if (!by.has(r.district)) by.set(r.district, { n: 0, pm2: [], price: [] });
    const g = by.get(r.district);
    g.n++;
    if (r.price_m2 > 0) g.pm2.push(r.price_m2);
    if (r.price > 1) g.price.push(r.price);
  }
  const prices = rows.map((r) => r.price).filter((p) => p > 1);
  const pm2 = rows.map((r) => r.price_m2).filter((p) => p > 0);
  return {
    count: rows.length,
    medianPrice: median(prices),
    medianPm2: median(pm2),
    districts: [...by].map(([district, g]) => ({ district, count: g.n, medianPm2: median(g.pm2), medianPrice: median(g.price) }))
      .sort((a, b) => b.count - a.count),
  };
}
