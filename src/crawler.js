// Crawler: walks nehnutelnosti.sk search results in slices small enough to be fully
// paginated (the site caps results at 33 pages), stores cards, then fetches each
// listing's detail page for GPS coordinates and full parameters.
import {
  fetchHtml, parseListPage, parseDetailPage, listUrl, detailUrl,
  MAIN_CATEGORIES, TRANSACTIONS, PAGE_SIZE, MAX_PAGES,
} from './source.js';
import { DISTRICTS } from './districts.js';
import { openDb, now } from './db.js';
import { Geocoder } from './geocode.js';

const CAP = PAGE_SIZE * MAX_PAGES - 10; // ~980 reachable results per query
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Subcategory slugs usable in place of the main category in the URL; used to split big slices.
const SUBCATS = {
  byty: ['garsonky', '1-izbove-byty', '2-izbove-byty', '3-izbove-byty', '4-izbove-byty', '5-a-viac-izbove-byty', 'apartmany', 'lofty', 'mezonety'],
  pozemky: ['pozemky-rodinne-domy', 'rekreacne-pozemky', 'komercne-pozemky', 'zahrady', 'sady-vinice-chmelnice', 'polnohospodarske-lesne-pozemky'],
  'priestory-a-objekty': ['garaze-parkovanie', 'kancelarie-administrativa', 'obchody', 'restauracie', 'sklady', 'vyroba', 'hotely-penziony', 'ine-priestory-a-objekty'],
};

class Limiter {
  constructor(concurrency, gapMs) { this.c = concurrency; this.gap = gapMs; this.active = 0; this.q = []; }
  run(fn) {
    return new Promise((resolve, reject) => {
      this.q.push({ fn, resolve, reject });
      this.#next();
    });
  }
  #next() {
    if (this.active >= this.c || !this.q.length) return;
    const { fn, resolve, reject } = this.q.shift();
    this.active++;
    fn().then(resolve, reject).finally(async () => {
      await sleep(this.gap);
      this.active--;
      this.#next();
    });
  }
}

export class Crawler {
  constructor({ db = openDb(), concurrency = 4, gapMs = 200, log = console.log } = {}) {
    this.db = db;
    this.http = new Limiter(concurrency, gapMs);
    this.log = log;
    this.stats = { pages: 0, cards: 0, newListings: 0, priceChanges: 0, details: 0, detailErrors: 0, errors: 0 };
    this.status = { phase: 'idle' };
    this.failed = [];
    this.prep();
  }

  prep() {
    const db = this.db;
    this.qGet = db.prepare('SELECT id, price, detail_at FROM listings WHERE id = ?');
    this.qInsert = db.prepare(`INSERT INTO listings (id, title, slug, category, category_label, subcategory_label, transaction_type,
      price, price_text, area, address, state, is_dev_project, photo, agency, first_seen, last_seen, active, county, district, city, street, rooms, price_m2)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?)`);
    this.qTouch = db.prepare(`UPDATE listings SET last_seen = ?, active = 1, title = ?, price = ?, price_text = ?, photo = COALESCE(?, photo),
      area = COALESCE(area, ?), category = COALESCE(category, ?), transaction_type = COALESCE(transaction_type, ?) WHERE id = ?`);
    this.qHist = db.prepare('INSERT OR IGNORE INTO price_history (id, ts, price, price_text) VALUES (?,?,?,?)');
    this.qStatus = db.prepare("INSERT INTO kv (k, v) VALUES ('crawl_status', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v");
    this.qLog = db.prepare('INSERT OR REPLACE INTO crawl_log (ts, kind, message) VALUES (?,?,?)');
  }

  setStatus(patch) {
    Object.assign(this.status, patch);
    this.qStatus.run(JSON.stringify({ ...this.status, stats: this.stats, at: now() }));
  }

  async listPage(params) {
    const url = listUrl(params);
    const r = await this.http.run(() => fetchHtml(url));
    this.stats.pages++;
    if (!r.html) return { totalCount: 0, cards: [] };
    return parseListPage(r.html);
  }

  storeCards(cards, slice) {
    const ts = now();
    let fresh = 0;
    this.db.exec('BEGIN');
    try {
      for (const c of cards) {
        this.stats.cards++;
        const row = this.qGet.get(c.id);
        if (!row) {
          this.qInsert.run(c.id, c.title, c.slug, slice.categoryKey, c.category, c.subcategory, slice.transaction,
            c.price, c.priceText, c.area, c.address, c.state, c.isDevProject ? 1 : 0, c.photo, c.agency, ts, ts,
            ...Object.values(locationFromAddress(c.address, slice.county)), roomsFromLabel(c.subcategory),
            c.price && c.area ? Math.round((c.price / c.area) * 100) / 100 : null);
          this.qHist.run(c.id, ts, c.price, c.priceText);
          this.stats.newListings++;
          fresh++;
        } else {
          if ((row.price ?? null) !== (c.price ?? null)) {
            this.qHist.run(c.id, ts, c.price, c.priceText);
            this.stats.priceChanges++;
          }
          this.qTouch.run(ts, c.title, c.price, c.priceText, c.photo, c.area, slice.categoryKey, slice.transaction, c.id);
        }
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return fresh;
  }

  // Crawl every page of a query whose total fits under the cap.
  async crawlPages(params, first, slice) {
    this.storeCards(first.cards, slice);
    const pages = Math.min(MAX_PAGES, Math.ceil((first.totalCount || 0) / PAGE_SIZE));
    const jobs = [];
    for (let p = 2; p <= pages; p++) {
      const q = { ...params, page: p };
      jobs.push(this.listPage(q).then((r) => this.storeCards(r.cards, slice)).catch((e) => { this.failed.push({ q, slice }); this.log('retry later', e.message, JSON.stringify(q)); }));
    }
    await Promise.all(jobs);
  }

  err(kind, e, ctx) {
    this.stats.errors++;
    const msg = `${kind}: ${e.message} ${ctx ? JSON.stringify(ctx) : ''}`;
    this.qLog.run(now() + Math.random().toString(36).slice(2, 6), 'error', msg);
    this.log('ERR', msg);
  }

  // Price-range bisection for a query too big to paginate.
  async crawlPriceRange(params, lo, hi, slice, depth = 0) {
    const q = { ...params, priceFrom: lo, priceTo: hi };
    const first = await this.listPage(q);
    if ((first.totalCount || 0) <= CAP || hi - lo <= 1 || depth > 24) {
      return this.crawlPages(q, first, slice);
    }
    const mid = lo <= 0 ? Math.max(1, Math.round(hi / 16)) : Math.round(Math.sqrt(lo * hi));
    const m = mid <= lo || mid >= hi ? Math.round((lo + hi) / 2) : mid;
    await this.crawlPriceRange(params, lo, m, slice, depth + 1);
    await this.crawlPriceRange(params, m, hi, slice, depth + 1);
  }

  async crawlSlice(params, slice, allowSub = true) {
    let first;
    try { first = await this.listPage(params); } catch (e) { return this.err('slice', e, params); }
    const total = first.totalCount || 0;
    if (total <= CAP) return this.crawlPages(params, first, slice);
    const subs = allowSub && SUBCATS[params.category];
    if (subs) {
      for (const sub of subs) await this.crawlSlice({ ...params, category: sub }, slice, false);
      // also catch listings without a subcategory / price: newest + both price ends
      for (const order of ['NEWEST', 'PRICE_ASC', 'PRICE_DESC']) {
        const f = await this.listPage({ ...params, order });
        await this.crawlPages({ ...params, order }, f, slice);
      }
      return;
    }
    this.storeCards(first.cards, slice);
    await this.crawlPriceRange(params, 0, 100_000_000, slice);
    // listings with "price by agreement" are not in any price range: grab what the newest-first order shows
    const f = await this.listPage({ ...params, order: 'NEWEST' });
    await this.crawlPages({ ...params, order: 'NEWEST' }, f, slice);
  }

  slices({ categories, transactions, counties } = {}) {
    const out = [];
    for (const cat of MAIN_CATEGORIES) {
      if (categories?.length && !categories.includes(cat.slug)) continue;
      for (const tr of TRANSACTIONS) {
        if (transactions?.length && !transactions.includes(tr.slug)) continue;
        for (const [county, districts] of Object.entries(DISTRICTS)) {
          if (counties?.length && !counties.includes(county)) continue;
          for (const d of districts) {
            out.push({ params: { category: cat.slug, location: d, transaction: tr.slug }, slice: { categoryKey: cat.slug, transaction: tr.slug, county } });
          }
        }
      }
    }
    return out;
  }

  // Full crawl of the selected scope.
  async crawlLists(scope = {}) {
    const all = this.slices(scope);
    const started = now();
    this.setStatus({ phase: 'lists', done: 0, total: all.length, started });
    let done = 0;
    await Promise.all(all.map(({ params, slice }) =>
      this.crawlSlice(params, slice).catch((e) => this.err('slice', e, params)).finally(() => {
        done++;
        if (done % 5 === 0 || done === all.length) {
          this.setStatus({ done, current: `${params.category}/${params.location}/${params.transaction}` });
          this.log(`[lists] ${done}/${all.length} slices, ${this.stats.cards} cards, ${this.stats.newListings} new`);
        }
      })));
    // second chance for pages that failed (timeouts, locks)
    const retry = this.failed.splice(0);
    if (retry.length) this.log(`[lists] retrying ${retry.length} failed pages`);
    for (const { q, slice } of retry) {
      try { this.storeCards((await this.listPage(q)).cards, slice); } catch (e) { this.err('page', e, q); }
    }
    return started;
  }

  // Quick refresh: newest-first pages of each county until we run into known listings.
  async crawlNewest(scope = {}, maxPages = 5) {
    const jobs = [];
    for (const cat of MAIN_CATEGORIES) {
      if (scope.categories?.length && !scope.categories.includes(cat.slug)) continue;
      for (const tr of TRANSACTIONS) {
        if (scope.transactions?.length && !scope.transactions.includes(tr.slug)) continue;
        for (const county of Object.keys(DISTRICTS)) {
          if (scope.counties?.length && !scope.counties.includes(county)) continue;
          jobs.push({ category: cat.slug, location: county, transaction: tr.slug, order: 'NEWEST' });
        }
      }
    }
    this.setStatus({ phase: 'newest', done: 0, total: jobs.length });
    let done = 0;
    await Promise.all(jobs.map(async (params) => {
      const slice = { categoryKey: params.category, transaction: params.transaction, county: params.location };
      for (let p = 1; p <= maxPages; p++) {
        try {
          const r = await this.listPage({ ...params, page: p });
          const fresh = this.storeCards(r.cards, slice);
          if (fresh === 0 || r.cards.length < PAGE_SIZE) break;
        } catch (e) { this.err('newest', e, params); break; }
      }
      this.setStatus({ done: ++done });
    }));
  }

  // Fetch details for listings that have none yet (or are stale).
  async crawlDetails({ staleDays = 21, limit = Infinity, reverse = false } = {}) {
    const cutoff = new Date(Date.now() - staleDays * 864e5).toISOString();
    const ids = this.db.prepare(`SELECT id, slug FROM listings WHERE active = 1 AND (detail_at IS NULL OR detail_at < ?)
      ORDER BY detail_at IS NOT NULL, first_seen ${reverse ? 'ASC' : 'DESC'}, id ${reverse ? 'DESC' : 'ASC'}`).all(cutoff).slice(0, limit === Infinity ? undefined : limit);
    this.setStatus({ phase: 'details', done: 0, total: ids.length });
    this.log(`[details] ${ids.length} to fetch`);
    const upd = prepareDetailUpdate(this.db);
    let done = 0;
    const isDone = this.db.prepare('SELECT detail_at FROM listings WHERE id = ?');
    await Promise.all(ids.map(({ id, slug }) => this.http.run(async () => {
      if (isDone.get(id)?.detail_at > cutoff) { done++; return; } // fetched meanwhile (other worker / live view)
      try {
        const r = await fetchHtml(detailUrl(id, slug));
        if (!r.html) {
          this.db.prepare('UPDATE listings SET active = 0, detail_at = ?, detail_error = ? WHERE id = ?').run(now(), `HTTP ${r.status}`, id);
        } else {
          const d = parseDetailPage(r.html);
          if (!d) throw new Error('detail not parsed');
          upd(d);
          this.stats.details++;
        }
      } catch (e) {
        this.stats.detailErrors++;
        this.db.prepare('UPDATE listings SET detail_error = ? WHERE id = ?').run(String(e.message).slice(0, 200), id);
      }
      done++;
      if (done % 25 === 0 || done === ids.length) {
        this.setStatus({ done });
        if (done % 250 === 0 || done === ids.length) this.log(`[details] ${done}/${ids.length}`);
      }
    })));
  }

  deactivateMissing(started) {
    const r = this.db.prepare('UPDATE listings SET active = 0 WHERE active = 1 AND last_seen < ?').run(started);
    this.log(`[cleanup] ${r.changes} listings no longer on the site marked inactive`);
  }

  async run({ mode = 'full', scope = {}, detailLimit, geocode = true, reverse = false } = {}) {
    const t0 = Date.now();
    this.qLog.run(now(), 'start', JSON.stringify({ mode, scope }));
    try {
      if (mode === 'full') {
        const started = await this.crawlLists(scope);
        const scoped = scope.categories?.length || scope.transactions?.length || scope.counties?.length;
        if (!scoped && this.stats.errors === 0) this.deactivateMissing(started);
      } else if (mode === 'newest') {
        await this.crawlNewest(scope);
      }
      await this.crawlDetails({ limit: detailLimit, reverse });
      approximateMissingGeo(this.db, this.log); // instant rough placement first
      if (geocode) await new Geocoder(this.db, this.log).run({ onProgress: (p) => this.setStatus(p) });
      this.setStatus({ phase: 'done', finishedIn: Math.round((Date.now() - t0) / 1000) });
    } catch (e) {
      this.err('run', e);
      this.setStatus({ phase: 'failed', error: e.message });
    }
    this.qLog.run(now(), 'end', JSON.stringify(this.stats));
    this.db.prepare("INSERT INTO kv (k, v) VALUES ('last_crawl', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(now());
    return this.stats;
  }
}

export const COUNTY_NAMES = {
  'bratislavsky-kraj': 'Bratislavský kraj', 'trnavsky-kraj': 'Trnavský kraj', 'trenciansky-kraj': 'Trenčiansky kraj', 'nitriansky-kraj': 'Nitriansky kraj',
  'zilinsky-kraj': 'Žilinský kraj', 'banskobystricky-kraj': 'Banskobystrický kraj', 'presovsky-kraj': 'Prešovský kraj', 'kosicky-kraj': 'Košický kraj',
};

// "Röntgenova, Bratislava-Petržalka, okres Bratislava V" -> { county, district, city, street }
export function locationFromAddress(address, countySlug) {
  const parts = String(address || '').split(',').map((s) => s.trim()).filter(Boolean);
  const di = parts.findIndex((p) => /^okres /.test(p));
  const district = di >= 0 ? parts[di] : null;
  const city = di > 0 ? parts[di - 1] : null;
  const street = di > 1 && /\p{L}/u.test(parts.slice(0, di - 1).join('')) ? parts.slice(0, di - 1).join(', ') : null;
  return { county: COUNTY_NAMES[countySlug] || null, district, city, street };
}

export function roomsFromLabel(label) {
  if (!label) return null;
  if (/garsón/i.test(label)) return 1;
  const m = /^(\d)\s*(a viac )?izb/i.exec(label);
  return m ? Number(m[1]) : null;
}

// ---------- detail normalization ----------

const ROOMS_BY_SUB = {
  STUDIO_APARTMENT: 1, SECONDARY_STUDIO_APARTMENT: 1, ONE_ROOM_APARTMENT: 1, TWO_ROOM_APARTMENT: 2,
  THREE_ROOM_APARTMENT: 3, SECONDARY_THREE_ROOM_APARTMENT: 3, FOUR_ROOM_APARTMENT: 4, FIVE_PLUS_ROOM_APARTMENT: 5,
};

const toNum = (s) => {
  if (s == null) return null;
  if (typeof s === 'number') return s;
  const m = String(s).replace(/ /g, ' ').match(/-?\d[\d ]*(?:[.,]\d+)?/);
  if (!m) return null;
  const n = parseFloat(m[0].replace(/ /g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};

export function normalizeDetail(d) {
  const attr = {};
  for (const a of d.attributes || []) if (a.label) attr[a.label.trim().toLowerCase()] = String(a.value ?? '');
  const blob = Object.entries(attr).map(([k, v]) => `${k}: ${v}`).join(' | ').toLowerCase();
  const find = (re) => Object.entries(attr).find(([k]) => re.test(k))?.[1];
  const yesish = (re) => (re.test(blob) ? 1 : 0);
  const x = d.extra || {};

  let rooms = ROOMS_BY_SUB[d.subcategory] ?? null;
  if (d.subcategory === 'STUDIO_APARTMENT' || d.subcategory === 'SECONDARY_STUDIO_APARTMENT') rooms = 1;
  const roomAttr = toNum(find(/počet izieb/));
  if (rooms == null && roomAttr != null && roomAttr < 50) rooms = roomAttr;

  const energy = typeof x.energyRatingCertificate === 'string' && /^[A-G]\d?$/.test(x.energyRatingCertificate) ? x.energyRatingCertificate : null;
  const year = toNum(x.yearOfConstruction) ?? toNum(find(/rok kolaudácie|rok výstavby/));
  const pets = find(/domáce zvieratá/);
  const area = d.area ?? null;
  const price = d.price ?? null;
  return {
    land_area: toNum(find(/plocha pozemku/)),
    rooms,
    floors_total: toNum(x.numberOfFloors),
    year_built: year && year > 1700 && year < 2100 ? year : null,
    energy_class: energy,
    elevator: x.hasElevator === true || /výťah/.test(blob) ? 1 : 0,
    balcony: yesish(/balkón/),
    loggia: yesish(/lodži/),
    terrace: yesish(/teras/),
    cellar: yesish(/pivnic/),
    garage: yesish(/garáž/),
    parking: yesish(/parkov/),
    garden: yesish(/záhrad/),
    furnished: find(/^zariadenie/) || null,
    ownership: find(/vlastníctvo/) || null,
    heating: find(/vykurovanie/) || null,
    pets: pets == null ? null : /áno/i.test(pets) ? 1 : 0,
    price_m2: price && area && area > 0 ? Math.round((price / area) * 100) / 100 : null,
  };
}

export function prepareDetailUpdate(db) {
  const st = db.prepare(`UPDATE listings SET
    title = ?, slug = ?, description = ?, subcategory = ?, subcategory_label = COALESCE(subcategory_label, ?),
    price = ?, price_text = ?, price_m2 = ?, price_negotiable = ?, area = ?, land_area = ?, rooms = ?, floor = ?, floors_total = ?,
    year_built = ?, state = ?, construction = ?, energy_class = ?, elevator = ?, balcony = ?, loggia = ?, terrace = ?,
    cellar = ?, garage = ?, parking = ?, garden = ?, furnished = ?, ownership = ?, heating = ?, pets = ?, is_new = ?,
    county = ?, district = ?, city = ?, street = ?, address = ?, lat = ?, lng = ?, geo_approx = 0,
    photo = COALESCE(?, photo), photo_count = ?, has_video = ?, has_tour = ?, has_floorplan = ?,
    advertiser_type = ?, agency = ?, is_top = ?, is_premium = ?,
    created_at = ?, published_at = ?, updated_at = ?, active = ?, detail_at = ?, detail_error = NULL, data = ?
    WHERE id = ?`);
  return (d) => {
    const n = normalizeDetail(d);
    const b = (v) => (v ? 1 : 0);
    st.run(
      d.title, d.slug, d.description, d.subcategory, d.subcategoryLabel,
      d.price, d.priceText, n.price_m2, b(d.priceNegotiable), d.area, n.land_area, n.rooms, d.floor, n.floors_total,
      n.year_built, d.state, d.construction, n.energy_class, n.elevator, n.balcony, n.loggia, n.terrace,
      n.cellar, n.garage, n.parking, n.garden, n.furnished, n.ownership, n.heating, n.pets, b(d.state === 'Novostavba'),
      d.county, d.district, d.city, d.street, d.address, d.lat, d.lng,
      d.photos[0]?.medium ?? null, d.photos.length, b(d.videos.length), b(d.tours.length), b(d.floorPlans.length),
      d.advertiser?.type ?? null, d.advertiser?.agency || (d.advertiser?.type === 'PRIVATE_PERSON' ? null : d.advertiser?.name) || null,
      b(d.isTop), b(d.isPremium),
      d.createdAt, d.publishedAt, d.updatedAt, b(d.isActive), now(),
      JSON.stringify({ attributes: d.attributes, extra: d.extra, photos: d.photos, floorPlans: d.floorPlans, videos: d.videos, tours: d.tours, advertiser: d.advertiser, unitPriceText: d.unitPriceText, energyCosts: d.energyCosts, energyIncluded: d.energyIncluded, streetNumber: d.streetNumber, geoRadius: d.geoRadius }),
      d.id,
    );
  };
}

// Listings whose detail has no GPS point get the median position of other listings in the
// same city (or district), with a small deterministic offset so they do not stack exactly.
export function approximateMissingGeo(db, log = () => {}) {
  const rows = db.prepare('SELECT city, district, lat, lng FROM listings WHERE lat IS NOT NULL AND geo_approx = 0').all();
  const med = (arr) => { const s = [...arr].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
  const group = (key) => {
    const m = new Map();
    for (const r of rows) {
      const k = r[key];
      if (!k) continue;
      if (!m.has(k)) m.set(k, { lat: [], lng: [] });
      m.get(k).lat.push(r.lat); m.get(k).lng.push(r.lng);
    }
    return new Map([...m].map(([k, v]) => [k, { lat: med(v.lat), lng: med(v.lng) }]));
  };
  const byCity = group('city');
  const byDistrict = group('district');
  const todo = db.prepare('SELECT id, city, district FROM listings WHERE detail_at IS NOT NULL AND lat IS NULL').all();
  const st = db.prepare('UPDATE listings SET lat = ?, lng = ?, geo_approx = 1 WHERE id = ?');
  let n = 0;
  db.exec('BEGIN');
  for (const r of todo) {
    const c = byCity.get(r.city) || byDistrict.get(r.district);
    if (!c) continue;
    let h = 0;
    for (const ch of r.id) h = (h * 31 + ch.charCodeAt(0)) | 0;
    const dx = ((h & 0xff) / 255 - 0.5) * 0.004;
    const dy = (((h >> 8) & 0xff) / 255 - 0.5) * 0.003;
    st.run(c.lat + dy, c.lng + dx, r.id);
    n++;
  }
  db.exec('COMMIT');
  log(`[geo] ${n} listings placed approximately (city/district centre)`);
}
