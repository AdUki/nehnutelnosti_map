import { $, $$, h, api, esc, fmtPrice, fmtNum, ago, debounce, favs, hidden, seen, compare, notes, toast, store, dealLabel, dealHex, roomsLabel, CAT_LABEL } from './util.js';
import { state } from './state.js';
import { renderFilters, updateFacets, syncInputs, activeFilterCount, subLabel } from './filters.js';
import { initMap, setPins, highlight, focusListing, invalidate, syncArea, setStatus, refreshPin, fitToPins } from './map.js';
import { initDetail, openDetail, openCompare, openSaved, saveSearch, openData, closeModal } from './detail.js';

let meta = null;
let lastPinsKey = '';
let lastFacetsKey = '';
let firstPins = true;

// ---------- query assembly ----------
function baseQuery() {
  const mode = state.get('mode');
  if (mode === 'favs' || mode === 'hidden') {
    // personal lists ignore the search filters
    const ids = (mode === 'favs' ? favs : hidden).list().join(',') || 'none';
    return new URLSearchParams({ ids, inactive: 'all', sort: state.get('sort') || 'newest' });
  }
  const q = state.query();
  if (hidden.size) {
    q.set('exclude', hidden.list().join(','));
  }
  return q;
}

// ---------- loading ----------
async function loadListings() {
  const q = baseQuery();
  q.set('page', state.get('page') || 1);
  q.set('limit', 24);
  const cards = $('#cards');
  if (!cards.children.length || cards.querySelector('.empty')) cards.innerHTML = '<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>';
  cards.style.opacity = '.55';
  try {
    const r = await api('/listings', q, { key: 'listings' });
    renderCards(r);
  } catch (e) {
    if (e.name !== 'AbortError') cards.innerHTML = `<div class="empty">Chyba pri načítaní: ${esc(e.message)}</div>`;
  } finally {
    cards.style.opacity = '';
  }
}

async function loadPins() {
  const q = baseQuery();
  q.delete('bbox');
  q.delete('sort');
  const key = q.toString();
  if (key === lastPinsKey) return;
  lastPinsKey = key;
  setStatus('Načítavam body na mape…');
  try {
    const r = await api('/pins', q, { key: 'pins' });
    setPins(r.pins);
    const missing = r.total - r.count;
    setStatus(`${fmtNum(r.count)} na mape${missing > 0 ? ` · ${fmtNum(missing)} zatiaľ bez polohy` : ''}`);
    const located = state.get('mode') === 'favs' || state.has('district') || state.has('city') || state.has('county') || state.has('q') || state.has('poly') || state.has('near');
    if (!state.get('bbox') && r.pins.length && (located || !firstPins)) fitToPins();
    firstPins = false;
  } catch (e) {
    if (e.name !== 'AbortError') setStatus('Chyba pri načítaní mapy');
  }
}

async function loadFacets() {
  const q = baseQuery();
  q.delete('sort');
  const key = q.toString();
  if (key === lastFacetsKey) return;
  lastFacetsKey = key;
  try {
    const f = await api('/facets', q, { key: 'facets' });
    updateFacets(f);
    renderChips();
  } catch { /* ignore */ }
}

async function loadStats() {
  const panel = $('#stats-panel');
  if (panel.hidden) return;
  const q = baseQuery();
  try {
    const s = await api('/stats', q, { key: 'stats' });
    const tx = state.get('tx');
    const max = Math.max(...s.districts.map((d) => d.medianPm2 || 0), 1);
    panel.innerHTML = '';
    panel.append(
      h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '6px' } },
        h('b', {}, 'Ceny podľa okresov'),
        h('span', { class: 'muted' }, s.medianPrice ? `medián ceny ${fmtPrice(s.medianPrice, tx)} · medián ${fmtNum(s.medianPm2)} €/m²` : '')),
      h('div', { class: 'stats-scroll' }, h('table', {},
        h('tr', {}, h('th', {}, 'Okres'), h('th', { class: 'num' }, 'Ponúk'), h('th', { class: 'num' }, 'Medián ceny'), h('th', { class: 'num' }, 'Medián €/m²'), h('th', { style: { width: '25%' } }, '')),
        s.districts.map((d) => h('tr', { class: 'click', title: 'Filtrovať tento okres', onclick: () => state.set({ district: [d.district] }) },
          h('td', {}, d.district.replace('okres ', '')), h('td', { class: 'num' }, fmtNum(d.count)), h('td', { class: 'num' }, d.medianPrice ? fmtPrice(d.medianPrice, tx) : '–'),
          h('td', { class: 'num' }, fmtNum(d.medianPm2)), h('td', {}, h('div', { class: 'bar', style: { width: `${((d.medianPm2 || 0) / max) * 100}%` } })))))));
  } catch { /* ignore */ }
}

// ---------- cards ----------
function card(it) {
  const tx = it.transaction_type;
  const isNew = Date.now() - Date.parse(it.published_at || it.first_seen) < 3 * 864e5;
  const tags = [];
  if (isNew) tags.push(h('span', { class: 'tag new' }, 'Nové'));
  if (it.deal_score != null && it.deal_score < 0.8) tags.push(h('span', { class: 'tag deal' }, 'Výhodná cena'));
  if (it.is_new) tags.push(h('span', { class: 'tag' }, 'Novostavba'));
  if (it.geo_approx) tags.push(h('span', { class: 'tag approx', title: 'Inzerent neuviedol presnú polohu' }, 'Približná poloha'));
  if (!it.active) tags.push(h('span', { class: 'tag', style: { background: '#b91c1c' } }, 'Neaktívny'));
  const facts = [it.area ? `${fmtNum(it.area, 1)} m²` : null, roomsLabel(it.rooms), it.land_area && it.category !== 'byty' ? `pozemok ${fmtNum(it.land_area)} m²` : null,
    it.floor != null && it.category === 'byty' ? (it.floor === 0 ? 'prízemie' : `${it.floor}. posch.`) : null].filter(Boolean);
  const favBtn = h('button', { class: favs.has(it.id) ? 'on' : '', title: 'Obľúbiť', onclick: (e) => { e.stopPropagation(); const on = favs.toggle(it.id); e.currentTarget.classList.toggle('on', on); e.currentTarget.textContent = on ? '♥' : '♡'; refreshPin(it.id); } }, favs.has(it.id) ? '♥' : '♡');
  const cmpBtn = h('button', { class: 'cmp' + (compare.has(it.id) ? ' on' : ''), title: 'Porovnať', onclick: (e) => { e.stopPropagation(); if (!compare.has(it.id) && compare.size >= 4) return toast('Porovnať môžete max. 4 ponuky'); e.currentTarget.classList.toggle('on', compare.toggle(it.id)); } }, '⇄');
  const hideBtn = h('button', { title: hidden.has(it.id) ? 'Zobraziť znova' : 'Skryť (nezaujíma ma)', onclick: (e) => { e.stopPropagation(); hidden.toggle(it.id); el.remove(); lastPinsKey = ''; loadPins(); toast(hidden.has(it.id) ? 'Skryté. Nájdete ich v menu Obľúbené → Skryté.' : 'Zobrazené'); } }, hidden.has(it.id) ? '↺' : '✕');
  const note = notes.get(it.id);
  const el = h('article', { class: 'card' + (seen.has(it.id) ? ' seen' : ''), 'data-id': it.id, tabindex: 0,
    onclick: () => openDetail(it.id), onkeydown: (e) => { if (e.key === 'Enter') openDetail(it.id); },
    onmouseenter: () => highlight(it.id), onmouseleave: () => highlight(null) },
  h('div', { class: 'ph' + (it.photo ? '' : ' nophoto'), style: { backgroundImage: it.photo ? `url('${it.photo}')` : 'none' } },
    h('div', { class: 'tags' }, tags),
    h('div', { class: 'acts' }, cmpBtn, favBtn, hideBtn),
    it.photo_count ? h('span', { class: 'tag cnt' }, `📷 ${it.photo_count}`) : null),
  h('div', { class: 'body' },
    h('div', { class: 'price' }, fmtPrice(it.price, tx), it.price_m2 && it.price > 1 ? h('small', {}, `${fmtNum(it.price_m2)} €/m²`) : null),
    it.deal_score != null && it.price > 1 ? h('div', { class: 'dealbar', style: { color: dealHex(it.deal_score) } }, dealLabel(it.deal_score)) : null,
    h('div', { class: 'ttl' }, it.title),
    h('div', { class: 'facts' }, facts.map((f) => h('span', {}, f))),
    h('div', { class: 'addr' }, it.address || it.city || ''),
    h('div', { class: 'facts' }, h('span', {}, it.subcategory_label || CAT_LABEL[it.category] || ''), h('span', {}, ago(it.published_at || it.first_seen))),
    note ? h('div', { class: 'note' }, '📝 ', note) : null));
  return el;
}

function renderCards(r) {
  const cards = $('#cards');
  cards.innerHTML = '';
  $('#total').textContent = fmtNum(r.total);
  $('#total-label').textContent = r.total === 1 ? 'ponuka' : r.total >= 2 && r.total <= 4 ? 'ponuky' : 'ponúk';
  if (!r.items.length) {
    const mode = state.get('mode');
    cards.append(h('div', { class: 'empty' }, mode === 'favs' ? 'Zatiaľ nemáte obľúbené ponuky. Kliknite na ♡ na karte.' : 'Žiadne ponuky nezodpovedajú filtrom.',
      h('br'), mode ? h('button', { class: 'btn', style: { marginTop: '10px' }, onclick: () => state.set({ mode: null }) }, 'Späť na všetky ponuky') :
        h('button', { class: 'btn', style: { marginTop: '10px' }, onclick: () => state.reset() }, 'Zrušiť filtre')));
  }
  for (const it of r.items) cards.append(card(it));
  renderPager(r);
  $('#results').scrollTop = 0;
}

function renderPager({ total, page, limit }) {
  const pages = Math.ceil(total / limit);
  const p = $('#pager');
  p.innerHTML = '';
  if (pages <= 1) return;
  const btn = (n, label = n) => h('button', { class: n === page ? 'on' : '', onclick: () => state.set({ page: n }, { keepPage: true }) }, label);
  if (page > 1) p.append(btn(page - 1, '‹'));
  const shown = new Set([1, pages, page - 2, page - 1, page, page + 1, page + 2].filter((n) => n >= 1 && n <= pages));
  let prev = 0;
  for (const n of [...shown].sort((a, b) => a - b)) {
    if (n - prev > 1) p.append(h('span', { class: 'muted', style: { padding: '6px' } }, '…'));
    p.append(btn(n));
    prev = n;
  }
  if (page < pages) p.append(btn(page + 1, '›'));
}

// ---------- chips ----------
const CHIP_LABELS = {
  q: (v) => `„${v}“`, city: (v) => v, district: (v) => v.replace('okres ', 'okres '), county: (v) => v, cat: (v) => CAT_LABEL[v] || v,
  sub: (v) => subLabel(v), state: (v) => v, construction: (v) => v, energy: (v) => `trieda ${v}`, adv: (v) => (v === 'AGENT' ? 'RK' : 'súkromná osoba'),
  rooms: (v) => `${v === '5' ? '5+' : v} izb.`, days: (v) => `posledných ${v} dní`,
};
const RANGE_LABELS = { price: ['Cena', '€'], area: ['Plocha', 'm²'], pm2: ['€/m²', ''], land: ['Pozemok', 'm²'], floor: ['Poschodie', ''], year: ['Rok', ''] };
const FLAG_LABELS = { balcony: 'balkón', loggia: 'lodžia', terrace: 'terasa', elevator: 'výťah', cellar: 'pivnica', garage: 'garáž', parking: 'parkovanie', garden: 'záhrada', furnished: 'zariadený', pets: 'zvieratá', price_drop: 'znížená cena', has_price: 's cenou', is_new: 'novostavba', photos: 's fotkami', has_video: 'video', has_tour: '3D', has_floorplan: 'pôdorys', exact_geo: 'presná poloha', not_ground: 'nie prízemie', not_top: 'nie posledné', bbox: 'oblasť mapy', poly: 'nakreslená oblasť', near: 'okruh', since: 'nové' };

function renderChips() {
  const box = $('#active-chips');
  box.innerHTML = '';
  const chip = (label, onRemove) => box.append(h('span', { class: 'chip' }, label, h('button', { title: 'Odstrániť', onclick: onRemove }, '×')));
  const mode = state.get('mode');
  if (mode === 'favs') chip(`♥ Obľúbené (${favs.size})`, () => state.set({ mode: null }));
  if (mode === 'hidden') chip(`Skryté (${hidden.size})`, () => state.set({ mode: null }));
  if (mode) {
    box.append(h('span', { class: 'muted', style: { fontSize: '12px', alignSelf: 'center' } }, mode === 'favs' ? 'Zobrazujú sa všetky obľúbené bez ohľadu na filtre.' : 'Skryté ponuky. Kliknutím na ↺ ich vrátite do výsledkov.'));
    if (mode === 'favs' && hidden.size) box.append(h('button', { class: 'link', style: { fontSize: '12px' }, onclick: () => state.set({ mode: 'hidden' }) }, `Zobraziť skryté (${hidden.size})`));
    return;
  }
  for (const [k, fn] of Object.entries(CHIP_LABELS)) {
    for (const v of state.list(k)) {
      if (k === 'q') { chip(fn(state.get('q')), () => { state.set({ q: null }); $('#q').value = ''; }); break; }
      chip(fn(v), () => (k === 'days' ? state.set({ days: null }) : state.toggleIn(k, v)));
    }
  }
  for (const [k, [label, unit]] of Object.entries(RANGE_LABELS)) {
    const lo = state.get(`${k}_min`), hi = state.get(`${k}_max`);
    if (!lo && !hi) continue;
    const t = lo && hi ? `${fmtNum(+lo)} – ${fmtNum(+hi)}` : lo ? `od ${fmtNum(+lo)}` : `do ${fmtNum(+hi)}`;
    chip(`${label} ${t} ${unit}`.trim(), () => { state.set({ [`${k}_min`]: null, [`${k}_max`]: null }); syncInputs(); });
  }
  for (const [k, l] of Object.entries(FLAG_LABELS)) if (state.has(k)) chip(l, () => { state.set({ [k]: null }); syncInputs(); syncArea(); });
  const n = activeFilterCount();
  $('#filter-count').textContent = n ? `(${n})` : '';
}

// ---------- search ----------
function initSearch() {
  const input = $('#q');
  const sug = $('#suggest');
  input.value = state.get('q');
  let items = [];
  let hl = -1;
  const show = () => {
    sug.innerHTML = '';
    if (!items.length) { sug.hidden = true; return; }
    items.forEach((it, i) => sug.append(h('button', { class: i === hl ? 'hl' : '', onmousedown: (e) => { e.preventDefault(); pick(it); } },
      h('span', {}, it.label), h('span', { class: 'muted' }, it.sub))));
    sug.hidden = false;
  };
  const pick = (it) => {
    if (it.city) state.set({ city: [...new Set([...state.list('city'), it.city])], q: null });
    else state.set({ q: input.value.trim() || null });
    if (it.city) input.value = '';
    items = []; show();
  };
  input.addEventListener('input', debounce(async () => {
    const v = input.value.trim();
    if (v.length < 2) { items = []; show(); return; }
    const res = await api('/cities', { q: v }, { key: 'cities' }).catch(() => []);
    items = res.map((c) => ({ city: c.city, label: c.city, sub: `${(c.district || '').replace('okres ', 'okr. ')} · ${fmtNum(c.n)}` }));
    items.push({ label: `Hľadať text „${v}“`, sub: 'v názve, adrese a popise' });
    hl = -1;
    show();
  }, 200));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { hl = Math.min(items.length - 1, hl + 1); show(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { hl = Math.max(-1, hl - 1); show(); e.preventDefault(); }
    else if (e.key === 'Enter') { if (hl >= 0) pick(items[hl]); else { state.set({ q: input.value.trim() || null }); items = []; show(); } }
    else if (e.key === 'Escape') { items = []; show(); }
  });
  input.addEventListener('blur', () => setTimeout(() => { sug.hidden = true; }, 150));
  input.addEventListener('search', () => { if (!input.value) state.set({ q: null }); });
  document.addEventListener('keydown', (e) => { if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); input.focus(); } });
}

// ---------- view / top bar ----------
function applyView() {
  const v = state.get('view') || 'split';
  $('#layout').className = `layout view-${v}`;
  for (const b of $$('#views button')) b.classList.toggle('on', b.dataset.view === v);
  invalidate();
}
function applyTx() {
  for (const b of $$('#tx-seg button')) b.classList.toggle('on', b.dataset.tx === state.get('tx'));
}
function updateBadges() {
  const fb = $('#fav-badge');
  fb.hidden = !favs.size; fb.textContent = favs.size;
  $('#btn-compare').hidden = !compare.size;
  $('#cmp-badge').textContent = compare.size;
  const saved = store.get('saved', []);
  const sb = $('#saved-badge');
  sb.hidden = !saved.length; sb.textContent = saved.length;
}

function summary() {
  const parts = [state.get('tx') === 'prenajom' ? 'Prenájom' : 'Predaj'];
  parts.push(state.list('cat').map((c) => CAT_LABEL[c]).join(', ') || 'všetko');
  const loc = [...state.list('city'), ...state.list('district').map((d) => d.replace('okres ', '')), ...state.list('county')];
  if (loc.length) parts.push(loc.join(', '));
  if (state.get('price_max')) parts.push(`do ${fmtNum(+state.get('price_max'))} €`);
  if (state.list('rooms').length) parts.push(state.list('rooms').join('/') + ' izb.');
  return parts.join(' · ');
}

async function pollMeta() {
  try {
    meta = await api('/meta');
    const cr = meta.crawl || {};
    const running = meta.crawlRunning || (cr.phase && !['done', 'failed', 'idle'].includes(cr.phase) && Date.now() - Date.parse(cr.at) < 5 * 60e3);
    $('#crawl-dot').hidden = !running;
    $('#btn-data').title = running ? `Prebieha aktualizácia dát… (${cr.phase} ${cr.done || 0}/${cr.total || '?'})` : `Dáta: ${fmtNum(meta.counts.active)} ponúk, aktualizované ${ago(meta.lastCrawl)}`;
    return meta;
  } catch { return null; }
}

// ---------- reactions ----------
const LISTING_ONLY = new Set(['page', 'sort']);
function onChange(patch) {
  if (patch.popstate) {
    const sel = state.get('sel');
    if (sel) openDetail(sel); else if (!$('#modal').hidden) closeModal();
  }
  if (patch.popstate || patch.reset) {
    syncInputs(); applyTx(); applyView(); syncArea();
    $('#sort').value = state.get('sort');
    $('#q').value = state.get('q');
  }
  const keys = Object.keys(patch);
  if (keys.length === 1 && keys[0] === 'view') { applyView(); return; }
  if (keys.length === 1 && keys[0] === 'sel') { return; }
  if ('tx' in patch) { applyTx(); syncInputs(); }
  if ('poly' in patch || 'near' in patch || 'bbox' in patch) syncArea();
  renderChips();
  loadListings();
  if (keys.every((k) => LISTING_ONLY.has(k))) return;
  loadFacets();
  loadPins();
  loadStats();
}

// ---------- boot ----------
async function boot() {
  document.documentElement.dataset.theme = store.get('theme', matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  renderFilters();
  window.dommapa = { map: initMap({ open: openDetail }) };
  initDetail({
    onSeen: (id) => $(`.card[data-id="${CSS.escape(id)}"]`)?.classList.add('seen'),
    onFav: (id) => { refreshPin(id); },
    onHide: () => { lastPinsKey = ''; lastFacetsKey = ''; loadListings(); loadPins(); },
    onNote: () => {},
    onShowOnMap: (id) => { if (state.get('view') === 'list') state.set({ view: 'split' }, { keepPage: true }); setTimeout(() => focusListing(id), 120); },
    updateBadges,
  });
  initSearch();
  applyView(); applyTx(); updateBadges();
  $('#sort').value = state.get('sort');

  state.on(onChange);
  favs.on(updateBadges); compare.on(updateBadges);

  $('#tx-seg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) state.set({ tx: b.dataset.tx, price_min: null, price_max: null, pm2_min: null, pm2_max: null }); });
  $('#views').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) state.set({ view: b.dataset.view }, { keepPage: true }); });
  $('#sort').addEventListener('change', (e) => state.set({ sort: e.target.value }));
  $('#reset').addEventListener('click', () => { state.reset(); $('#q').value = ''; });
  $('#btn-favs').addEventListener('click', () => {
    if (state.get('mode') === 'favs') return state.set({ mode: null });
    state.set({ mode: 'favs' });
  });
  $('#btn-favs').addEventListener('contextmenu', (e) => { e.preventDefault(); state.set({ mode: 'hidden' }); });
  $('#btn-saved').addEventListener('click', openSaved);
  $('#btn-compare').addEventListener('click', openCompare);
  $('#btn-data').addEventListener('click', openData);
  $('#btn-save-search').addEventListener('click', () => saveSearch(summary()));
  $('#btn-stats').addEventListener('click', () => { const p = $('#stats-panel'); p.hidden = !p.hidden; $('#btn-stats').classList.toggle('on', !p.hidden); loadStats(); });
  $('#btn-theme').addEventListener('click', () => { const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = t; store.set('theme', t); });
  $('#open-filters').addEventListener('click', () => $('#filters').classList.add('open'));
  $('#close-filters').addEventListener('click', () => $('#filters').classList.remove('open'));

  meta = await pollMeta();
  if (meta) updateFacets(null, meta);
  setInterval(pollMeta, 20000);
  renderChips();
  loadListings(); loadFacets(); loadPins();
  if (state.get('sel')) openDetail(state.get('sel'));
}

boot();
