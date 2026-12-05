// Fetching and parsing of nehnutelnosti.sk public pages.
import { parsePage, walk, resolveText } from './rsc.js';

export const BASE = 'https://www.nehnutelnosti.sk';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

export const MAIN_CATEGORIES = [
  { slug: 'byty', key: 'APARTMENTS', label: 'Byty' },
  { slug: 'domy', key: 'HOUSES', label: 'Domy' },
  { slug: 'pozemky', key: 'LANDS', label: 'Pozemky' },
  { slug: 'rekreacne-nehnutelnosti', key: 'RECREATIONAL', label: 'Rekreačné' },
  { slug: 'priestory-a-objekty', key: 'SPACES', label: 'Priestory a objekty' },
];
export const TRANSACTIONS = [
  { slug: 'predaj', label: 'Predaj' },
  { slug: 'prenajom', label: 'Prenájom' },
];
export const COUNTIES = [
  'bratislavsky-kraj', 'trnavsky-kraj', 'trenciansky-kraj', 'nitriansky-kraj',
  'zilinsky-kraj', 'banskobystricky-kraj', 'presovsky-kraj', 'kosicky-kraj',
];
export const PAGE_SIZE = 30;
export const MAX_PAGES = 33; // the site returns 404 past page 33

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function fetchHtml(url, { retries = 3, rsc = true } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'user-agent': UA, 'accept-language': 'sk,en;q=0.8', accept: rsc ? 'text/x-component' : 'text/html', ...(rsc ? { RSC: '1' } : {}) },
        redirect: 'follow',
        signal: AbortSignal.timeout(45000),
      });
      if (res.status === 404 || res.status === 410) return { status: res.status, html: null, url: res.url };
      if (res.ok) return { status: res.status, html: await res.text(), url: res.url };
      const err = new Error(`HTTP ${res.status} for ${url}`);
      err.status = res.status;
      throw err;
    } catch (e) {
      if (attempt >= retries) throw e;
      const slow = e.status === 429 || e.status === 403;
      await sleep((slow ? 15000 : 2000) * (attempt + 1));
    }
  }
}

export function listUrl({ category, location, transaction, priceFrom, priceTo, page, order }) {
  const parts = ['/vysledky'];
  if (category) parts.push(category);
  parts.push(location || 'slovensko');
  if (transaction) parts.push(transaction);
  const q = new URLSearchParams();
  if (priceFrom != null) q.set('priceFrom', priceFrom);
  if (priceTo != null) q.set('priceTo', priceTo);
  if (order) q.set('order', order);
  if (page && page > 1) q.set('page', page);
  const qs = q.toString();
  return BASE + parts.join('/') + (qs ? '?' + qs : '');
}

const num = (s) => {
  if (s == null) return null;
  if (typeof s === 'number') return s;
  const n = parseFloat(String(s).replace(/\s| /g, '').replace(/[^\d,.-]/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};

// Parse a search results page into cards + total count.
export function parseListPage(html) {
  const { rows, all } = parsePage(html);
  let totalCount = null;
  const cards = [];
  const seen = new Set();
  for (const o of walk(all)) {
    if (totalCount == null && typeof o.totalCount === 'number' && 'advertisementsCount' in o) totalCount = o.totalCount;
    const a = o.advertisement;
    if (a && typeof a === 'object' && a.id && a.price && !seen.has(a.id)) {
      seen.add(a.id);
      cards.push({
        id: a.id,
        title: a.title,
        slug: a.slug,
        area: num(a.area),
        priceText: a.price?.price ?? null,
        unitPriceText: a.price?.unitPrice ?? null,
        price: priceFromText(a.price?.price),
        address: a.address?.location ?? null,
        category: a.category ?? null,
        subcategory: a.subcategory ?? null,
        transaction: a.transaction ?? null,
        state: resolveText(a.realEstateState, rows) ?? null,
        isDevProject: !!a.isDevProject,
        photo: a.photos?.previewPhotoUrl ?? null,
        agency: a.agency?.nameOfAdvertiser ?? null,
      });
    }
  }
  if (totalCount == null) {
    for (const o of walk(all)) if (typeof o.totalCount === 'number') { totalCount = o.totalCount; break; }
  }
  return { totalCount, cards };
}

function priceFromText(t) {
  if (!t || !/\d/.test(t)) return null;
  return num(t);
}

// Parse a detail page into a normalized record.
export function parseDetailPage(html) {
  const { rows, all } = parsePage(html);
  let ad = null;
  for (const o of walk(all)) {
    if (o.id && o.location && o.parameters && ('createdAt' in o || 'publishedAt' in o)) { ad = o; break; }
  }
  if (!ad) return null;
  const p = ad.parameters || {};
  const loc = ad.location || {};
  const pt = loc.point || {};
  const attrs = (p.attributes || []).map((x) => ({ label: resolveText(x.label, rows), value: resolveText(x.value, rows) }));
  const photos = (ad.media?.photos || []).map((ph) => ({
    large: ph.largeUrl || ph.origUrl, medium: ph.mediumUrl || ph.largeUrl, small: ph.smallUrl || ph.mediumUrl,
    w: ph.info?.width, h: ph.info?.height,
  }));
  const floorPlans = (ad.media?.floorPlans || []).map((ph) => ph.largeUrl || ph.origUrl).filter(Boolean);
  const videos = (ad.media?.videos || []).map((v) => v.url || v.originalUrl || v).filter((v) => typeof v === 'string');
  const tours = (ad.media?.inspections3d || []).map((v) => v.url || v).filter((v) => typeof v === 'string');
  const adv = ad.advertiser || {};
  const extra = {};
  for (const [k, v] of Object.entries(p)) {
    if (['title', 'price', 'category', 'attributes', 'transaction'].includes(k)) continue;
    const rv = resolveText(v, rows);
    if (rv !== undefined && rv !== null && rv !== '') extra[k] = rv;
  }
  return {
    id: ad.id,
    title: resolveText(ad.title, rows),
    slug: ad.sefName,
    description: resolveText(ad.description, rows) ?? null,
    isActive: ad.isActive !== false,
    createdAt: ad.createdAt ?? null,
    updatedAt: ad.updatedAt ?? null,
    publishedAt: ad.publishedAt ?? null,
    isTop: !!ad.flags?.isTop,
    isPremium: !!ad.flags?.isPremium,
    lat: typeof pt.latitude === 'number' ? pt.latitude : null,
    lng: typeof pt.longitude === 'number' ? pt.longitude : null,
    geoRadius: pt.radius ?? null,
    address: loc.name ?? null,
    county: loc.county ?? null,
    district: loc.district ?? null,
    city: loc.city ?? null,
    cityPart: loc.cityPart ?? null,
    street: loc.street && /\p{L}/u.test(loc.street) ? loc.street : null,
    streetNumber: loc.streetNumber ?? null,
    category: p.category?.mainValue ?? null,
    subcategory: p.category?.subValue ?? null,
    subcategoryLabel: ad.breadcrumb?.main?.category?.name ?? null,
    transaction: p.transaction ?? null,
    price: p.price?.priceNum ?? num(p.price?.priceValue),
    priceText: p.price?.price ?? null,
    unitPriceText: p.price?.unitPrice ?? null,
    priceNegotiable: !!p.price?.hasPriceOption,
    energyCosts: p.price?.powerCosts?.value || null,
    energyIncluded: !!p.price?.powerCosts?.areIncluded,
    area: num(p.area),
    floor: typeof p.floor === 'number' ? p.floor : num(p.floor),
    state: p.realEstateState ?? null,
    construction: p.construction ?? null,
    extra,
    attributes: attrs,
    photos, floorPlans, videos, tours,
    advertiser: {
      name: adv.name ?? null, type: adv.type ?? null, phone: adv.mainPhone ?? null, photo: adv.photoUrl ?? null,
      agency: adv.agency?.name ?? null, agencyLogo: adv.agency?.logoUrl ?? null, agencyWeb: adv.agency?.webPageUrl ?? null,
    },
  };
}

export const detailUrl = (id, slug) => `${BASE}/detail/${id}/${slug || 'x'}`;
