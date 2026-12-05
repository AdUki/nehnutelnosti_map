/* global L */
import { $, h, api, esc, fmtPrice, fmtNum, fmtDate, ago, favs, hidden, seen, compare, notes, toast, dealLabel, dealHex, roomsLabel, CAT_LABEL, store } from './util.js';
import { state } from './state.js';

let current = null;
let gIdx = 0;
let minimap = null;
let hooks = {};

export function initDetail(h_) {
  hooks = h_;
  for (const el of document.querySelectorAll('[data-close]')) el.addEventListener('click', closeModal);
  document.addEventListener('keydown', (e) => {
    if ($('#modal').hidden) return;
    if (e.key === 'Escape') closeModal();
    if (current?.data?.photos?.length && document.activeElement?.tagName !== 'TEXTAREA') {
      if (e.key === 'ArrowRight') showPhoto(gIdx + 1);
      if (e.key === 'ArrowLeft') showPhoto(gIdx - 1);
    }
  });
  for (const el of document.querySelectorAll('[data-close-drawer]')) el.addEventListener('click', closeDrawer);
  $('#drawer').addEventListener('click', (e) => { if (e.target.id === 'drawer') closeDrawer(); });
}

export function closeModal() {
  $('#modal').hidden = true;
  if (minimap) { minimap.remove(); minimap = null; }
  current = null;
  if (state.get('sel')) state.set({ sel: null }, { push: false, keepPage: true });
}

function openModal(content) {
  const body = $('#modal-body');
  body.innerHTML = '';
  body.append(content);
  body.scrollTop = 0;
  $('#modal').hidden = false;
}

const PARAM_LABELS = [
  ['subcategory_label', 'Typ'], ['area', 'Úžitková plocha', (v) => `${fmtNum(v, 1)} m²`], ['land_area', 'Pozemok', (v) => `${fmtNum(v)} m²`],
  ['rooms', 'Izby', roomsLabel], ['floor', 'Poschodie', (v, r) => (v === 0 ? 'prízemie' : v) + (r.floors_total ? ` / ${r.floors_total}` : '')],
  ['state', 'Stav'], ['construction', 'Konštrukcia'], ['year_built', 'Rok výstavby'], ['energy_class', 'Energetická trieda'],
  ['ownership', 'Vlastníctvo'], ['furnished', 'Zariadenie'], ['heating', 'Vykurovanie'],
];

export async function openDetail(id) {
  openModal(h('div', { style: { padding: '40px' } }, h('div', { class: 'skeleton' })));
  let r;
  try { r = await api('/listing', { id }); } catch { openModal(h('div', { style: { padding: '40px' } }, 'Inzerát sa nepodarilo načítať.')); return; }
  current = r;
  seen.add(id);
  hooks.onSeen?.(id);
  if (state.get('sel') !== id) state.set({ sel: id }, { push: false, keepPage: true });
  const photos = r.data?.photos?.length ? r.data.photos : r.photo ? [{ large: r.photo, small: r.photo }] : [];
  gIdx = 0;
  const tx = r.transaction_type;

  const gallery = photos.length ? h('div', {},
    h('div', { class: 'gallery' },
      h('img', { id: 'g-img', src: photos[0].large, alt: '', referrerpolicy: 'no-referrer' }),
      photos.length > 1 ? h('button', { class: 'nav prev', onclick: () => showPhoto(gIdx - 1) }, '‹') : null,
      photos.length > 1 ? h('button', { class: 'nav next', onclick: () => showPhoto(gIdx + 1) }, '›') : null,
      h('span', { class: 'tag idx', id: 'g-idx' }, `1 / ${photos.length}`)),
    photos.length > 1 ? h('div', { class: 'thumbs', id: 'thumbs' }, photos.map((p, i) => h('img', { src: p.small || p.medium, loading: 'lazy', class: i ? '' : 'on', onclick: () => showPhoto(i), referrerpolicy: 'no-referrer' }))) : null)
    : h('div', { class: 'gallery', style: { display: 'grid', placeItems: 'center', color: '#999' } }, 'Bez fotografií');

  const kv = h('div', { class: 'kv' });
  for (const [k, label, fmt] of PARAM_LABELS) {
    const v = r[k];
    if (v == null || v === '') continue;
    kv.append(h('div', {}, h('span', {}, label), h('b', {}, fmt ? fmt(v, r) : String(v))));
  }
  const featureNames = [['elevator', 'výťah'], ['balcony', 'balkón'], ['loggia', 'lodžia'], ['terrace', 'terasa'], ['cellar', 'pivnica'], ['garage', 'garáž'], ['parking', 'parkovanie'], ['garden', 'záhrada']]
    .filter(([k]) => r[k]).map(([, l]) => l);
  if (featureNames.length) kv.append(h('div', { style: { gridColumn: '1/-1' } }, h('span', {}, 'Vybavenie'), h('b', {}, featureNames.join(', '))));

  const attrs = (r.data?.attributes || []).filter((a) => a.label && a.value);
  const attrTable = attrs.length ? h('div', { class: 'section' }, h('h3', {}, 'Všetky parametre'),
    h('div', { class: 'kv' }, attrs.map((a) => h('div', {}, h('span', {}, a.label), h('b', {}, a.value))))) : null;

  const desc = h('div', { class: 'd-desc clamp' }, r.description || 'Bez popisu.');
  const more = h('button', { class: 'link', onclick: (e) => { desc.classList.toggle('clamp'); e.target.textContent = desc.classList.contains('clamp') ? 'Zobraziť celý popis' : 'Skryť'; } }, 'Zobraziť celý popis');

  const favBtn = h('button', { class: 'btn' + (favs.has(r.id) ? ' on' : ''), onclick: (e) => { const on = favs.toggle(r.id); e.target.classList.toggle('on', on); e.target.textContent = on ? '♥ V obľúbených' : '♡ Obľúbiť'; hooks.onFav?.(r.id); } }, favs.has(r.id) ? '♥ V obľúbených' : '♡ Obľúbiť');
  const cmpBtn = h('button', { class: 'btn' + (compare.has(r.id) ? ' on' : ''), onclick: (e) => { if (!compare.has(r.id) && compare.size >= 4) return toast('Porovnať môžete max. 4 ponuky'); e.target.classList.toggle('on', compare.toggle(r.id)); } }, '⇄ Porovnať');
  const hideBtn = h('button', { class: 'btn', onclick: () => { hidden.toggle(r.id); toast(hidden.has(r.id) ? 'Inzerát skrytý z výsledkov' : 'Inzerát znova zobrazený'); hooks.onHide?.(); closeModal(); } }, hidden.has(r.id) ? 'Zobraziť znova' : '🚫 Skryť');
  const mapBtn = r.lat != null ? h('button', { class: 'btn', onclick: () => { closeModal(); hooks.onShowOnMap?.(r.id); } }, '📍 Na mape') : null;
  const shareBtn = h('button', { class: 'btn', onclick: () => { navigator.clipboard?.writeText(location.href); toast('Odkaz skopírovaný'); } }, '🔗 Zdieľať');

  const noteBox = h('textarea', { class: 'note', placeholder: 'Vaša súkromná poznámka (uložená iba v tomto prehliadači)…', oninput: (e) => { notes.set(r.id, e.target.value); hooks.onNote?.(r.id); } });
  noteBox.value = notes.get(r.id);

  const facts = [r.area ? `${fmtNum(r.area, 1)} m²` : null, roomsLabel(r.rooms), r.price_m2 && r.price > 1 ? `${fmtNum(r.price_m2)} €/m²${tx === 'prenajom' ? '/mes.' : ''}` : null].filter(Boolean).join(' · ');

  const main = h('div', {},
    gallery,
    h('div', { class: 'd-main' },
      h('div', { class: 'd-price' }, fmtPrice(r.price, tx)),
      h('div', { class: 'muted' }, facts, r.data?.energyCosts ? ` · energie ${r.data.energyCosts}${r.data.energyIncluded ? ' (v cene)' : ''}` : ''),
      h('h2', { class: 'd-title' }, r.title),
      h('div', { class: 'd-addr' }, '📍 ', r.address || [r.street, r.city, r.district].filter(Boolean).join(', '), r.geo_approx ? h('span', { class: 'muted' }, ' (poloha na mape je približná)') : null),
      h('div', { class: 'd-actions' }, favBtn, cmpBtn, mapBtn, shareBtn, hideBtn,
        h('a', { class: 'btn primary', href: r.sourceUrl, target: '_blank', rel: 'noopener' }, 'Otvoriť originál ↗')),
      !r.active ? h('div', { class: 'tag', style: { background: '#b91c1c', display: 'inline-block', marginBottom: '8px' } }, 'Inzerát už nie je aktívny') : null,
      kv,
      h('div', { class: 'section' }, h('h3', {}, 'Popis'), desc, more),
      attrTable,
      h('div', { class: 'section' }, h('h3', {}, 'Moja poznámka'), noteBox),
      h('div', { class: 'section muted', style: { fontSize: '12px' } },
        `Pridané ${fmtDate(r.published_at || r.created_at)} · aktualizované ${fmtDate(r.updated_at)} · prvýkrát videné ${fmtDate(r.first_seen)} · ID ${r.id}`)));

  const side = h('div', { class: 'd-side' });
  if (r.lat != null) side.append(h('div', {}, h('div', { class: 'minimap', id: 'minimap' })));
  side.append(comparison(r));
  if (r.history?.length) side.append(history(r));
  side.append(advertiser(r));
  if (r.nearby?.length) {
    side.append(h('div', { class: 'section' }, h('h3', { style: { marginTop: 0 } }, 'Podobné v okolí'),
      h('div', { class: 'nearby' }, r.nearby.map((n) => h('div', { class: 'n', onclick: () => openDetail(n.id) },
        h('div', { style: { backgroundImage: n.photo ? `url('${n.photo}')` : 'none' } }),
        h('div', {}, h('b', {}, fmtPrice(n.price, n.transaction_type)), h('br'), [n.area ? `${fmtNum(n.area)} m²` : '', roomsLabel(n.rooms)].filter(Boolean).join(' · ')))))));
  }

  openModal(h('div', { class: 'detail' }, main, side));
  if (r.lat != null) {
    minimap = L.map('minimap', { zoomControl: false, attributionControl: false }).setView([r.lat, r.lng], r.geo_approx ? 13 : 15);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(minimap);
    if (r.geo_approx) L.circle([r.lat, r.lng], { radius: r.geo_approx === 2 ? 250 : 900, color: '#0f766e', dashArray: '4 4' }).addTo(minimap);
    else L.circleMarker([r.lat, r.lng], { radius: 9, color: '#fff', weight: 2, fillColor: '#e11d48', fillOpacity: 1 }).addTo(minimap);
    for (const n of r.nearby || []) {
      if (n.lat == null) continue;
      L.circleMarker([n.lat, n.lng], { radius: 6, color: '#fff', weight: 1, fillColor: '#2563eb', fillOpacity: 0.9 })
        .bindTooltip(fmtPrice(n.price, n.transaction_type)).on('click', () => openDetail(n.id)).addTo(minimap);
    }
  }
}

function showPhoto(i) {
  const photos = current?.data?.photos || [];
  if (!photos.length) return;
  gIdx = (i + photos.length) % photos.length;
  $('#g-img').src = photos[gIdx].large;
  $('#g-idx').textContent = `${gIdx + 1} / ${photos.length}`;
  const th = $('#thumbs');
  if (th) {
    [...th.children].forEach((t, k) => t.classList.toggle('on', k === gIdx));
    th.children[gIdx]?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }
}

function comparison(r) {
  const c = r.comparable;
  const box = h('div', { class: 'section' }, h('h3', { style: { marginTop: 0 } }, 'Cena v porovnaní s okolím'));
  if (!c || !c.median || !r.price_m2 || r.price <= 1) {
    box.append(h('div', { class: 'muted' }, 'Na porovnanie nie je dosť údajov.'));
    return box;
  }
  const pct = c.percentile ?? 50;
  box.append(
    h('div', {}, h('b', { style: { color: dealHex(r.deal_score) } }, dealLabel(r.deal_score) || ''),
      h('div', { class: 'muted', style: { fontSize: '12.5px' } },
        `${fmtNum(r.price_m2)} €/m² vs. medián ${fmtNum(c.median)} €/m² (${c.n} podobných ponúk: ${CAT_LABEL[r.category] || ''}${r.category === 'byty' && r.rooms ? ', ' + roomsLabel(r.rooms) : ''}, ${r.district?.replace('okres ', 'okres ') || ''})`)),
    h('div', { class: 'cmpbar' }, h('i', { style: { left: `${pct}%` } })),
    h('div', { class: 'cmpbar-l' }, h('span', {}, 'najlacnejšie'), h('span', {}, `lacnejšie než ${100 - pct} % ponúk`), h('span', {}, 'najdrahšie')));
  return box;
}

function history(r) {
  const pts = r.history.filter((x) => x.price > 1);
  const box = h('div', { class: 'section hist' }, h('h3', { style: { marginTop: 0 } }, 'Vývoj ceny'));
  if (pts.length < 2) {
    box.append(h('div', { class: 'muted' }, pts.length ? `Cena sa nemenila od ${fmtDate(pts[0].ts)}.` : 'Bez histórie.'));
    return box;
  }
  const W = 400, H = 120, pad = 24;
  const t0 = Date.parse(pts[0].ts), t1 = Math.max(Date.now(), Date.parse(pts.at(-1).ts));
  const lo = Math.min(...pts.map((p) => p.price)), hi = Math.max(...pts.map((p) => p.price));
  const x = (t) => pad + ((t - t0) / (t1 - t0 || 1)) * (W - 2 * pad);
  const y = (v) => H - pad - ((v - lo) / (hi - lo || 1)) * (H - 2 * pad);
  let d = '';
  pts.forEach((p, i) => { const X = x(Date.parse(p.ts)); d += i ? ` H${X} V${y(p.price)}` : `M${X} ${y(p.price)}`; });
  d += ` H${x(t1)}`;
  const svg = `<svg viewBox="0 0 ${W} ${H}"><path d="${d}" fill="none" stroke="var(--accent)" stroke-width="2.5"/>
    ${pts.map((p) => `<circle cx="${x(Date.parse(p.ts))}" cy="${y(p.price)}" r="4" fill="var(--accent)"><title>${fmtDate(p.ts)}: ${fmtPrice(p.price, r.transaction_type)}</title></circle>`).join('')}
    <text x="${pad}" y="${H - 4}" font-size="11" fill="currentColor" opacity=".6">${fmtDate(pts[0].ts)}</text>
    <text x="${W - pad}" y="${H - 4}" font-size="11" text-anchor="end" fill="currentColor" opacity=".6">dnes</text></svg>`;
  const first = pts[0].price, last = pts.at(-1).price;
  const ch = Math.round(((last - first) / first) * 100);
  box.append(h('div', { html: svg }), h('div', { style: { fontWeight: 600, color: ch < 0 ? 'var(--good)' : 'var(--bad)' } }, `${ch > 0 ? '+' : ''}${ch} % od ${fmtDate(pts[0].ts)} (${fmtPrice(first, r.transaction_type)} → ${fmtPrice(last, r.transaction_type)})`));
  return box;
}

function advertiser(r) {
  const a = r.data?.advertiser || {};
  return h('div', { class: 'section' }, h('h3', { style: { marginTop: 0 } }, 'Inzerent'),
    h('div', { class: 'advert' },
      a.photo || a.agencyLogo ? h('img', { src: a.photo || a.agencyLogo, alt: '', referrerpolicy: 'no-referrer' }) : null,
      h('div', {}, h('b', {}, a.name || r.agency || '—'), h('br'),
        h('span', { class: 'muted' }, a.type === 'PRIVATE_PERSON' ? 'Súkromná osoba' : a.agency || 'Realitná kancelária'),
        a.agencyWeb ? h('div', {}, h('a', { href: a.agencyWeb, target: '_blank', rel: 'noopener' }, a.agencyWeb.replace(/^https?:\/\//, ''))) : null)),
    h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '6px' } }, 'Kontakt (telefón, e-mail) nájdete v ', h('a', { href: r.sourceUrl, target: '_blank', rel: 'noopener' }, 'pôvodnom inzeráte'), '.'));
}

// ---------- compare ----------
export async function openCompare() {
  const ids = compare.list();
  if (!ids.length) return toast('Pridajte ponuky na porovnanie (⇄ na karte)');
  const { items } = await api('/listings', { ids: ids.join(','), limit: 10, inactive: 'all' });
  const rows = [
    ['', (it) => h('div', {}, it.photo ? h('img', { src: it.photo, referrerpolicy: 'no-referrer' }) : null, h('a', { href: '#', onclick: (e) => { e.preventDefault(); openDetail(it.id); } }, it.title))],
    ['Cena', (it) => fmtPrice(it.price, it.transaction_type), 'price', 'min'],
    ['Cena za m²', (it) => (it.price_m2 ? `${fmtNum(it.price_m2)} €` : '–'), 'price_m2', 'min'],
    ['Vs. okolie', (it) => dealLabel(it.deal_score) || '–', 'deal_score', 'min'],
    ['Plocha', (it) => (it.area ? `${fmtNum(it.area, 1)} m²` : '–'), 'area', 'max'],
    ['Pozemok', (it) => (it.land_area ? `${fmtNum(it.land_area)} m²` : '–'), 'land_area', 'max'],
    ['Izby', (it) => roomsLabel(it.rooms) || '–', 'rooms', 'max'],
    ['Poschodie', (it) => (it.floor != null ? `${it.floor}${it.floors_total ? ' / ' + it.floors_total : ''}` : '–')],
    ['Stav', (it) => it.state || '–'],
    ['Rok výstavby', (it) => it.year_built || '–', 'year_built', 'max'],
    ['Energ. trieda', (it) => it.energy_class || '–'],
    ['Lokalita', (it) => it.address || it.city || '–'],
    ['Vybavenie', (it) => [['elevator', 'výťah'], ['balcony', 'balkón'], ['loggia', 'lodžia'], ['terrace', 'terasa'], ['cellar', 'pivnica'], ['garage', 'garáž'], ['parking', 'parkovanie'], ['garden', 'záhrada']].filter(([k]) => it[k]).map(([, l]) => l).join(', ') || '–'],
    ['', (it) => h('button', { class: 'btn sm', onclick: () => { compare.delete(it.id); openCompare(); } }, 'Odstrániť')],
  ];
  const table = h('table', { class: 'cmp-table' });
  for (const [label, fn, key, best] of rows) {
    let bestVal = null;
    if (key) {
      const vals = items.map((it) => it[key]).filter((v) => v != null && v > 1 - (key === 'deal_score' ? 1 : 0));
      if (vals.length > 1) bestVal = best === 'min' ? Math.min(...vals) : Math.max(...vals);
    }
    table.append(h('tr', {}, h('th', {}, label), items.map((it) => h('td', { class: bestVal != null && it[key] === bestVal ? 'best' : '' }, fn(it)))));
  }
  openModal(h('div', { style: { padding: '24px' } }, h('h2', { style: { marginTop: 0 } }, 'Porovnanie ponúk'),
    h('div', { style: { overflowX: 'auto' } }, table),
    h('button', { class: 'btn', style: { marginTop: '12px' }, onclick: () => { compare.clear(); closeModal(); } }, 'Vyprázdniť porovnanie')));
}

// ---------- drawers ----------
function openDrawer(title, content) {
  $('#drawer-title').textContent = title;
  const b = $('#drawer-body');
  b.innerHTML = '';
  b.className = 'drawer-body';
  b.append(...[content].flat());
  $('#drawer').hidden = false;
}
export function closeDrawer() { $('#drawer').hidden = true; }

export async function openSaved() {
  const list = store.get('saved', []);
  const items = [];
  for (const s of list) {
    const q = new URLSearchParams(s.q);
    q.set('since', s.lastVisit);
    q.set('limit', '1');
    let fresh = 0;
    try { fresh = (await api('/listings', q)).total; } catch { /* ignore */ }
    items.push(h('div', { class: 'saved-item' },
      h('div', { class: 'grow', onclick: () => { s.lastVisit = new Date().toISOString(); store.set('saved', list); hooks.updateBadges?.(); state.load(s.q); closeDrawer(); } },
        h('b', {}, s.name), h('div', { class: 'muted', style: { fontSize: '12px' } }, `uložené ${fmtDate(s.created)}, naposledy otvorené ${ago(s.lastVisit)}`)),
      fresh ? h('span', { class: 'new', title: 'Nové ponuky od poslednej návštevy' }, `+${fresh} nových`) : null,
      h('button', { class: 'icon-btn', title: 'Zmazať', onclick: () => { store.set('saved', list.filter((x) => x !== s)); openSaved(); hooks.updateBadges?.(); } }, '🗑')));
  }
  openDrawer('Uložené hľadania', items.length ? items : h('div', { class: 'muted' }, 'Zatiaľ nemáte uložené hľadania. Nastavte filtre a kliknite na „☆ Uložiť hľadanie“. Pri ďalšej návšteve uvidíte, koľko pribudlo nových ponúk.'));
}

export function saveSearch(summary) {
  const name = prompt('Názov hľadania:', summary);
  if (!name) return;
  const list = store.get('saved', []);
  const q = state.query();
  q.delete('bbox');
  if (state.get('bbox')) q.set('bbox', state.get('bbox'));
  list.unshift({ name, q: q.toString() + '&view=' + state.get('view'), created: new Date().toISOString(), lastVisit: new Date().toISOString() });
  store.set('saved', list);
  hooks.updateBadges?.();
  toast('Hľadanie uložené');
}

const PHASE_NAMES = { lists: 'Sťahujem zoznamy ponúk', details: 'Sťahujem detaily (GPS, parametre)', newest: 'Kontrolujem najnovšie ponuky', 'geocode-city': 'Dohľadávam polohy (obce)', 'geocode-street': 'Dohľadávam polohy (ulice)', done: 'Hotovo', failed: 'Chyba', idle: 'Nečinný' };
const MODE_NAMES = { full: 'úplná aktualizácia', newest: 'rýchla aktualizácia', details: 'sťahovanie detailov' };
const KIND_NAMES = { start: 'Štart', end: 'Koniec', error: 'Chyba' };

function logText(kind, message) {
  // messages are "text" or "text {json}" or plain JSON; turn them into one readable line
  const m = /^(.*?)\s*(\{.*\})?$/s.exec(message || '');
  let text = m[1], obj = null;
  try { obj = m[2] ? JSON.parse(m[2]) : null; } catch { text = message; }
  if (kind === 'start' && obj) {
    const sc = obj.scope || {};
    const parts = [...(sc.counties || []), ...(sc.categories || []), ...(sc.transactions || [])];
    return `Spustené: ${MODE_NAMES[obj.mode] || obj.mode}${parts.length ? ' – ' + parts.join(', ') : ''}`;
  }
  if (kind === 'end' && obj) {
    const f = [['pages', 'strán'], ['cards', 'ponúk'], ['newListings', 'nových'], ['priceChanges', 'zmien cien'], ['details', 'detailov'], ['errors', 'chýb']];
    return f.filter(([k]) => obj[k] != null).map(([k, l]) => `${fmtNum(obj[k])} ${l}`).join(' · ');
  }
  if (obj) text += ' · ' + Object.values(obj).filter((v) => typeof v !== 'object').join(' · ');
  return text.replace(/^page:\s*/, 'stránka: ').replace('The operation was aborted due to timeout', 'vypršal čas');
}

function logTime(ts) {
  const d = new Date(String(ts).slice(0, 24)); // error rows carry a uniqueness suffix after the Z
  const t = d.toLocaleTimeString('sk-SK', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? t : `${d.toLocaleDateString('sk-SK', { day: 'numeric', month: 'numeric' })} ${t}`;
}

let dataTimer = null;
export async function openData() {
  const el = {
    kv: h('div', { class: 'kv' }),
    status: h('div', {}),
    actions: h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }),
    log: h('div', { class: 'log' }),
    updated: h('span', { class: 'muted' }),
  };
  openDrawer('Dáta a aktualizácia', [
    el.kv, el.status, el.actions,
    h('div', { class: 'muted', style: { fontSize: '12px' } }, 'Rýchla aktualizácia stiahne najnovšie ponuky z každého kraja a kategórie (pár minút). Úplná prejde všetky ponuky, zaznamená zmeny cien a odstráni stiahnuté inzeráty (približne 2–4 hodiny).'),
    h('div', { class: 'log-head' }, h('b', {}, 'Záznam'), el.updated),
    el.log,
  ]);
  $('#drawer-body').classList.add('data-drawer');
  let lastLog = '';
  const refresh = async () => {
    const [m, log] = await Promise.all([api('/meta'), api('/crawl/log').catch(() => [])]);
    const c = m.counts || {};
    const cr = { ...(m.crawl || {}) };
    // during the detail phase show overall coverage (several workers may run at once)
    if (cr.phase === 'details' && c.active) { cr.done = c.detailed; cr.total = c.active; }
    const pct = cr.total ? Math.round(((cr.done || 0) / cr.total) * 100) : 0;
    const running = m.crawlRunning || (cr.phase && !['done', 'failed', 'idle'].includes(cr.phase) && Date.now() - Date.parse(cr.at) < 5 * 60e3);
    const kv = (label, value) => h('div', {}, h('span', {}, label), h('b', {}, value));
    el.kv.replaceChildren(
      kv('Aktívnych ponúk', fmtNum(c.active)), kv('S detailom', fmtNum(c.detailed)),
      kv('Na mape', fmtNum(c.mapped)), kv('Z toho približne', fmtNum(c.approx)),
      kv('Posledná aktualizácia', m.lastCrawl ? `${fmtDate(m.lastCrawl)} (${ago(m.lastCrawl)})` : '—'));
    el.status.replaceChildren(h('b', {}, running ? PHASE_NAMES[cr.phase] || cr.phase || 'Aktualizácia beží' : 'Žiadna aktualizácia práve nebeží'),
      running && cr.total ? h('div', {}, h('div', { class: 'progress' }, h('div', { style: { width: pct + '%' } })), h('div', { class: 'muted' }, `${fmtNum(cr.done)} / ${fmtNum(cr.total)} (${pct} %)`)) : null);
    el.actions.replaceChildren(
      h('button', { class: 'btn primary', disabled: running, onclick: () => startCrawl('newest') }, 'Rýchla aktualizácia (nové ponuky)'),
      h('button', { class: 'btn', disabled: running, onclick: () => startCrawl('full') }, 'Úplná aktualizácia'));
    const key = log.map((l) => l.ts + l.kind).join();
    if (key !== lastLog) {
      lastLog = key;
      el.log.replaceChildren(...(log.length ? log.map((l) => h('div', { class: 'log-row k-' + l.kind },
        h('time', {}, logTime(l.ts)), h('span', { class: 'log-kind' }, KIND_NAMES[l.kind] || l.kind), h('span', { class: 'log-msg', title: l.message }, logText(l.kind, l.message))))
        : [h('div', { class: 'muted' }, 'Zatiaľ žiadne záznamy')]));
    }
    el.updated.textContent = `aktualizované ${new Date().toLocaleTimeString('sk-SK')}`;
  };
  await refresh();
  clearInterval(dataTimer);
  dataTimer = setInterval(() => {
    if ($('#drawer').hidden || !el.kv.isConnected) { clearInterval(dataTimer); return; }
    if (!document.hidden) refresh().catch(() => {});
  }, 3000);
}

async function startCrawl(mode) {
  const r = await api('/crawl', null, { method: 'POST', body: { mode } });
  toast(r.started ? 'Aktualizácia spustená' : 'Aktualizácia už beží');
  setTimeout(openData, 800);
}
