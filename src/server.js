import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import zlib from 'node:zlib';
import { openDb } from './db.js';
import { buildWhere, postFilter, SORTS } from './query.js';
import { computeDealScores, marketStats } from './stats.js';
import { MAIN_CATEGORIES, TRANSACTIONS, detailUrl, fetchHtml, parseDetailPage } from './source.js';
import { prepareDetailUpdate } from './crawler.js';
import { Geocoder, kmBetween } from './geocode.js';
import { DISTRICTS } from './districts.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const db = openDb();

const STATIC = [
  ['/vendor/leaflet/', path.join(ROOT, 'node_modules/leaflet/dist/')],
  ['/vendor/markercluster/', path.join(ROOT, 'node_modules/leaflet.markercluster/dist/')],
  ['/', path.join(ROOT, 'public/')],
];
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };

const CARD_COLS = `id, title, slug, category, category_label, subcategory, subcategory_label, transaction_type, price, price_text, price_m2,
  price_negotiable, area, land_area, rooms, floor, floors_total, year_built, state, construction, energy_class, city, district, street, address,
  lat, lng, geo_approx, photo, photo_count, has_video, has_tour, has_floorplan, advertiser_type, agency, is_top, is_new, elevator, balcony, loggia,
  terrace, cellar, garage, parking, garden, published_at, first_seen, last_seen, active, deal_score`;

function send(res, code, body, headers = {}) {
  const json = typeof body !== 'string' && !Buffer.isBuffer(body);
  let data = json ? JSON.stringify(body) : body;
  const h = { 'content-type': json ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers };
  if (data.length > 8192 && /\bgzip\b/.test(res.req?.headers['accept-encoding'] || '')) {
    data = zlib.gzipSync(data, { level: 4 });
    h['content-encoding'] = 'gzip';
  }
  res.writeHead(code, h);
  res.end(data);
}

function serveStatic(req, res, pathname) {
  for (const [prefix, dir] of STATIC) {
    if (!pathname.startsWith(prefix)) continue;
    let rel = decodeURIComponent(pathname.slice(prefix.length)) || 'index.html';
    const file = path.normalize(path.join(dir, rel));
    if (!file.startsWith(dir)) return send(res, 403, 'forbidden');
    if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': prefix === '/' ? 'no-cache' : 'max-age=86400' });
      return fs.createReadStream(file).pipe(res);
    }
    if (prefix === '/') {
      // SPA fallback
      res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-cache' });
      return fs.createReadStream(path.join(dir, 'index.html')).pipe(res);
    }
  }
  send(res, 404, 'not found');
}

// Run query; apply polygon/radius post filter when present.
function selectRows(p, cols, { order, limit, offset } = {}) {
  const { where, args } = buildWhere(p);
  const post = postFilter(p);
  const orderSql = order ? `ORDER BY ${order}` : '';
  if (!post) {
    const total = db.prepare(`SELECT COUNT(*) n FROM listings ${where}`).get(...args).n;
    const lim = limit != null ? `LIMIT ${limit} OFFSET ${offset || 0}` : '';
    return { total, rows: db.prepare(`SELECT ${cols} FROM listings ${where} ${orderSql} ${lim}`).all(...args) };
  }
  const extra = /\blat\b/.test(cols) ? cols : `${cols}, lat, lng`;
  const all = db.prepare(`SELECT ${extra} FROM listings ${where} ${orderSql}`).all(...args).filter(post);
  return { total: all.length, rows: limit != null ? all.slice(offset || 0, (offset || 0) + limit) : all };
}

const routes = {
  'GET /api/listings'(p) {
    const limit = Math.min(200, Math.max(1, Number(p.get('limit')) || 24));
    const page = Math.max(1, Number(p.get('page')) || 1);
    const order = SORTS[p.get('sort')] || SORTS.newest;
    const { total, rows } = selectRows(p, CARD_COLS, { order: `${order}, id`, limit, offset: (page - 1) * limit });
    return { total, page, limit, items: rows };
  },

  // Compact pins for the map: [id, lat, lng, price, approx(0/1/2), category, price_m2, deal_score]
  'GET /api/pins'(p) {
    const q = new URLSearchParams(p);
    q.delete('bbox'); // map always gets all pins for the current filters; clustering handles density
    const { rows } = selectRows(q, 'id, lat, lng, price, geo_approx, category, price_m2, deal_score, transaction_type');
    const pins = [];
    for (const r of rows) if (r.lat != null) pins.push([r.id, +r.lat.toFixed(6), +r.lng.toFixed(6), r.price, r.geo_approx, r.category, r.price_m2, r.deal_score]);
    return { count: pins.length, total: rows.length, pins };
  },

  'GET /api/facets'(p) {
    const out = {};
    const facet = (key, col, skip) => {
      const { where, args } = buildWhere(p, { skip: [skip] });
      const post = postFilter(p);
      if (post) {
        const rows = db.prepare(`SELECT ${col} v, lat, lng FROM listings ${where}`).all(...args).filter(post);
        const m = new Map();
        for (const r of rows) if (r.v != null) m.set(r.v, (m.get(r.v) || 0) + 1);
        out[key] = [...m].map(([v, n]) => ({ v, n })).sort((a, b) => b.n - a.n);
      } else {
        out[key] = db.prepare(`SELECT ${col} v, COUNT(*) n FROM listings ${where} AND ${col} IS NOT NULL GROUP BY ${col} ORDER BY n DESC`.replace('listings  AND', 'listings WHERE')).all(...args);
      }
    };
    facet('tx', 'transaction_type', 'tx');
    facet('cat', 'category', 'cat');
    facet('sub', 'subcategory', 'sub');
    facet('county', 'county', 'county');
    facet('district', 'district', 'district');
    facet('state', 'state', 'state');
    facet('construction', 'construction', 'construction');
    facet('energy', 'substr(energy_class,1,1)', 'energy');
    facet('adv', 'advertiser_type', 'adv');
    facet('rooms', 'CASE WHEN rooms >= 5 THEN 5 ELSE rooms END', 'rooms');
    // subcategory labels
    out.subLabels = Object.fromEntries(db.prepare(`SELECT subcategory, MAX(subcategory_label) l FROM listings WHERE subcategory IS NOT NULL GROUP BY subcategory`).all().map((r) => [r.subcategory, r.l]));
    return out;
  },

  'GET /api/stats'(p) {
    const { where, args } = buildWhere(p, { skip: ['district', 'bbox'] });
    return marketStats(db, where, args);
  },

  'GET /api/cities'(p) {
    const q = (p.get('q') || '').trim();
    if (q.length < 2) return [];
    return db.prepare(`SELECT city, district, COUNT(*) n FROM listings WHERE active = 1 AND city LIKE ? GROUP BY city, district ORDER BY n DESC LIMIT 15`).all(`%${q}%`);
  },

  async 'GET /api/listing'(p) {
    const id = p.get('id');
    let r = db.prepare('SELECT * FROM listings WHERE id = ?').get(id);
    if (!r) return null;
    // fetch the detail live when we do not have it yet or it is older than a day
    if (r.active && (!r.detail_at || Date.now() - Date.parse(r.detail_at) > 864e5)) {
      try {
        const res = await fetchHtml(detailUrl(r.id, r.slug), { retries: 0 });
        if (!res.html) db.prepare('UPDATE listings SET active = 0, detail_at = ? WHERE id = ?').run(new Date().toISOString(), id);
        else {
          const d = parseDetailPage(res.html);
          if (d) {
            if ((d.price ?? null) !== (r.price ?? null)) db.prepare('INSERT OR IGNORE INTO price_history (id, ts, price, price_text) VALUES (?,?,?,?)').run(id, new Date().toISOString(), d.price, d.priceText);
            (detailUpdate ||= prepareDetailUpdate(db))(d);
            if (d.lat == null && d.city) {
              geocoder ||= new Geocoder(db, () => {});
              const town = await geocoder.lookup(`${Geocoder.cityName(d.city)}, ${(d.district || '').replace(/^okres /, '')}, Slovensko`);
              let g = town;
              let level = 1;
              if (d.street) {
                const st = await geocoder.lookup(`${d.street}, ${Geocoder.cityName(d.city)}, Slovensko`);
                if (st && (!town || kmBetween(town.lat, town.lng, st.lat, st.lng) < 10)) { g = st; level = 2; }
              }
              if (g) db.prepare('UPDATE listings SET lat = ?, lng = ?, geo_approx = ? WHERE id = ?').run(g.lat, g.lng, level, id);
            }
          }
        }
        r = db.prepare('SELECT * FROM listings WHERE id = ?').get(id);
      } catch (e) { console.error('live detail', id, e.message); }
    }
    r.data = r.data ? JSON.parse(r.data) : null;
    r.history = db.prepare('SELECT ts, price, price_text FROM price_history WHERE id = ? ORDER BY ts').all(id);
    r.sourceUrl = detailUrl(r.id, r.slug);
    // comparables: same transaction/category/district, similar size
    if (r.district) {
      r.comparable = db.prepare(`SELECT COUNT(*) n, AVG(price_m2) avg FROM listings WHERE active = 1 AND transaction_type = ? AND category = ? AND district = ? AND price_m2 > 0
        ${r.category === 'byty' && r.rooms ? 'AND rooms = ' + Number(r.rooms) : ''}`).get(r.transaction_type, r.category, r.district);
      const sameArea = db.prepare(`SELECT price_m2 FROM listings WHERE active = 1 AND transaction_type = ? AND category = ? AND district = ? AND price_m2 > 0
        ${r.category === 'byty' && r.rooms ? 'AND rooms = ' + Number(r.rooms) : ''} ORDER BY price_m2`).all(r.transaction_type, r.category, r.district).map((x) => x.price_m2);
      r.comparable.median = sameArea.length ? sameArea[sameArea.length >> 1] : null;
      r.comparable.percentile = r.price_m2 && sameArea.length ? Math.round((sameArea.filter((x) => x < r.price_m2).length / sameArea.length) * 100) : null;
    }
    if (r.lat != null) {
      const d = 0.01;
      r.nearby = db.prepare(`SELECT ${CARD_COLS} FROM listings WHERE active = 1 AND id != ? AND transaction_type = ? AND category = ?
        AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ? ORDER BY ABS(COALESCE(area,0) - ?) LIMIT 8`)
        .all(r.id, r.transaction_type, r.category, r.lat - d, r.lat + d, r.lng - d * 1.5, r.lng + d * 1.5, r.area || 0);
    }
    return r;
  },

  'GET /api/meta'() {
    const kv = Object.fromEntries(db.prepare('SELECT k, v FROM kv').all().map((r) => [r.k, r.v]));
    const counts = db.prepare(`SELECT COUNT(*) total, SUM(active) active, SUM(detail_at IS NOT NULL) detailed, SUM(lat IS NOT NULL AND active = 1) mapped,
      SUM(geo_approx > 0 AND active = 1) approx FROM listings`).get();
    return {
      categories: MAIN_CATEGORIES, transactions: TRANSACTIONS,
      counties: db.prepare('SELECT county, COUNT(*) n FROM listings WHERE active = 1 AND county IS NOT NULL GROUP BY county ORDER BY county').all(),
      districts: db.prepare('SELECT county, district, COUNT(*) n FROM listings WHERE active = 1 AND district IS NOT NULL GROUP BY county, district ORDER BY district').all(),
      counts,
      crawl: kv.crawl_status ? JSON.parse(kv.crawl_status) : null,
      lastCrawl: kv.last_crawl || null,
      crawlRunning: !!crawlProc,
      countySlugs: Object.keys(DISTRICTS),
    };
  },

  'GET /api/crawl/log'() {
    return db.prepare('SELECT ts, kind, message FROM crawl_log ORDER BY ts DESC LIMIT 50').all();
  },

  'POST /api/crawl'(p) {
    if (crawlBusy()) return { started: false, reason: 'already running' };
    const mode = ['full', 'newest', 'details'].includes(p.get('mode')) ? p.get('mode') : 'newest';
    const args = [path.join(ROOT, 'scripts/crawl.js'), '--mode', mode];
    for (const k of ['county', 'category', 'transaction']) if (p.get(k)) args.push(`--${k}`, p.get(k));
    startCrawl(args);
    return { started: true, mode };
  },
};

let crawlProc = null;
let detailUpdate = null;
let geocoder = null;
function startCrawl(args) {
  const log = fs.openSync(path.join(ROOT, 'data/crawl.log'), 'a');
  crawlProc = spawn(process.execPath, args, { stdio: ['ignore', log, log] });
  crawlProc.on('exit', () => {
    crawlProc = null;
    try { computeDealScores(db); } catch (e) { console.error('deal scores', e); }
  });
}

// Is a crawler (possibly started from the CLI) currently writing? Recompute deal scores periodically.
setInterval(() => { try { computeDealScores(db); } catch {} }, 10 * 60 * 1000).unref();
try { computeDealScores(db); } catch (e) { console.error(e); }

// Automatic refresh: a quick "newest" crawl every AUTO_REFRESH_HOURS (default 6, 0 = off)
// and a full crawl when the last one is older than FULL_REFRESH_DAYS (default 7).
function crawlBusy() {
  if (crawlProc) return true;
  const st = db.prepare("SELECT v FROM kv WHERE k = 'crawl_status'").get();
  if (!st) return false;
  const s = JSON.parse(st.v);
  return !['done', 'failed', 'idle'].includes(s.phase) && Date.now() - Date.parse(s.at) < 10 * 60e3;
}
const autoH = Number(process.env.AUTO_REFRESH_HOURS ?? 6);
const fullDays = Number(process.env.FULL_REFRESH_DAYS ?? 7);
if (autoH > 0) {
  setInterval(() => {
    if (crawlBusy()) return;
    const lastFull = db.prepare("SELECT MAX(ts) t FROM crawl_log WHERE kind = 'start' AND message LIKE '%\"mode\":\"full\"%'").get()?.t;
    const mode = fullDays > 0 && (!lastFull || Date.now() - Date.parse(lastFull) > fullDays * 864e5) ? 'full' : 'newest';
    startCrawl([path.join(ROOT, 'scripts/crawl.js'), '--mode', mode]);
  }, autoH * 3600e3).unref();
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) {
      let p = url.searchParams;
      if (req.method === 'POST') {
        const body = await new Promise((r) => { let s = ''; req.on('data', (c) => (s += c)); req.on('end', () => r(s)); });
        if (body) { try { p = new URLSearchParams({ ...Object.fromEntries(p), ...JSON.parse(body) }); } catch { /* ignore */ } }
      }
      const h = routes[`${req.method} ${url.pathname}`];
      if (!h) return send(res, 404, { error: 'unknown endpoint' });
      const t = Date.now();
      const out = await h(p);
      if (out === null) return send(res, 404, { error: 'not found' });
      res.setHeader('x-time-ms', Date.now() - t);
      return send(res, 200, out);
    }
    serveStatic(req, res, url.pathname);
  } catch (e) {
    console.error(e);
    send(res, 500, { error: e.message });
  }
});
server.listen(PORT, HOST, () => console.log(`Portal on http://${HOST}:${PORT}`));
