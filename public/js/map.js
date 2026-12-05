/* global L */
import { $, h, api, shortPrice, fmtPrice, fmtNum, esc, dealHex, CAT_COLOR, CAT_LABEL, favs, toast, roomsLabel } from './util.js';
import { state } from './state.js';

let map, cluster, gridLayer, areaLayer, ringLayer, baseOsm, baseSat;
let markers = new Map();
let pins = [];
let colorMode = 'deal';
let onOpen = () => {};
let drawing = null;
let suppressMove = false;

const SK_BOUNDS = [[47.7, 16.8], [49.65, 22.6]];

export function initMap({ open }) {
  onOpen = open;
  map = L.map('map', { zoomControl: true, preferCanvas: true, minZoom: 6, maxBounds: [[46.5, 14.5], [50.8, 24.5]] });
  baseOsm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  baseSat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 19, attribution: 'Tiles &copy; Esri',
  });
  const saved = state.get('bbox');
  if (saved) {
    const [w, s, e, n] = saved.split(',').map(Number);
    map.fitBounds([[s, w], [n, e]]);
  } else map.fitBounds(SK_BOUNDS);

  cluster = L.markerClusterGroup({
    chunkedLoading: true, showCoverageOnHover: false, spiderfyOnMaxZoom: true, maxClusterRadius: (z) => (z >= 15 ? 40 : 60),
    disableClusteringAtZoom: 18,
    iconCreateFunction: (c) => {
      const n = c.getChildCount();
      const size = n < 10 ? 30 : n < 100 ? 36 : n < 1000 ? 44 : 52;
      let color = 'var(--accent)';
      if (colorMode === 'deal') {
        const scores = c.getAllChildMarkers().map((m) => m.options.p[7]).filter((x) => x != null).sort((a, b) => a - b);
        if (scores.length) color = dealHex(scores[scores.length >> 1]);
      }
      return L.divIcon({ html: `<div class="clu" style="width:${size}px;height:${size}px;background:${color}">${n >= 1000 ? (n / 1000).toFixed(1).replace('.0', '') + 'k' : n}</div>`, className: '', iconSize: [size, size] });
    },
  });
  map.addLayer(cluster);
  areaLayer = L.layerGroup().addTo(map);
  ringLayer = L.layerGroup().addTo(map);
  gridLayer = L.layerGroup();

  map.on('moveend', () => {
    if (gridLayer && map.hasLayer(gridLayer)) drawGrid();
    if (suppressMove) { suppressMove = false; return; }
    if ($('#map-sync').checked) state.set({ bbox: boundsStr() }, { push: false });
  });

  // controls
  $('#map-sync').checked = state.has('bbox');
  $('#map-sync').addEventListener('change', (e) => state.set({ bbox: e.target.checked ? boundsStr() : null }));
  $('#btn-draw').addEventListener('click', startDraw);
  $('#btn-radius').addEventListener('click', startRadius);
  $('#btn-clear-area').addEventListener('click', () => { state.set({ poly: null, near: null }); });
  for (const r of document.querySelectorAll('input[name=color]')) r.addEventListener('change', (e) => { colorMode = e.target.value; renderPins(); legend(); });
  $('#heat').addEventListener('change', (e) => { if (e.target.checked) { gridLayer.addTo(map); drawGrid(); } else map.removeLayer(gridLayer); legend(); });
  $('#sat').addEventListener('change', (e) => { if (e.target.checked) { map.removeLayer(baseOsm); baseSat.addTo(map); } else { map.removeLayer(baseSat); baseOsm.addTo(map); } });
  legend();
  drawArea();
  return map;
}

const boundsStr = () => {
  const b = map.getBounds();
  return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((x) => x.toFixed(5)).join(',');
};

export function invalidate() { setTimeout(() => map && map.invalidateSize(), 50); }

function pinIcon(p) {
  const [id, , , price, approx, cat, , deal] = p;
  const color = colorMode === 'deal' ? dealHex(deal) : CAT_COLOR[cat] || '#555';
  const tx = state.get('tx');
  const cls = 'price-pin' + (approx ? ' approx' : '') + (favs.has(id) ? ' fav' : '');
  return L.divIcon({ className: '', html: `<span class="${cls}" style="border-color:${color}">${favs.has(id) ? '♥ ' : ''}${shortPrice(price, tx)}</span>`, iconSize: [0, 0] });
}

export function setPins(data) {
  pins = data;
  renderPins();
  if (map.hasLayer(gridLayer)) drawGrid();
}

function renderPins() {
  cluster.clearLayers();
  markers = new Map();
  const list = [];
  for (const p of pins) {
    const m = L.marker([p[1], p[2]], { icon: pinIcon(p), p, riseOnHover: true, keyboard: false });
    m.on('click', () => popup(m));
    markers.set(p[0], m);
    list.push(m);
  }
  cluster.addLayers(list);
}

export function refreshPin(id) {
  const m = markers.get(id);
  if (m) m.setIcon(pinIcon(m.options.p));
}

async function popup(m) {
  const id = m.options.p[0];
  m.bindPopup('<div class="popup"><div class="b">Načítavam…</div></div>', { maxWidth: 280, minWidth: 260, autoPanPaddingTopLeft: [10, 60] }).openPopup();
  try {
    const { items: [it] } = await api('/listings', { ids: id, limit: 1, inactive: 'all' });
    if (!it) return;
    const facts = [it.area ? `${fmtNum(it.area)} m²` : null, roomsLabel(it.rooms), it.price_m2 && it.price > 1 ? `${fmtNum(it.price_m2)} €/m²` : null].filter(Boolean).join(' · ');
    const html = `<div class="popup">${it.photo ? `<div class="ph" style="background-image:url('${esc(it.photo)}')"></div>` : ''}
      <div class="b" data-open="${esc(it.id)}"><div class="p">${esc(fmtPrice(it.price, it.transaction_type))}</div>
      <div class="t">${esc(it.title)}</div><div class="m">${esc(facts)}</div><div class="m">${esc(it.address || '')}${it.geo_approx ? ' · približná poloha' : ''}</div></div></div>`;
    m.setPopupContent(html);
    m.getPopup().getElement()?.querySelector('[data-open]')?.addEventListener('click', () => onOpen(it.id));
  } catch { /* ignore */ }
}

// Highlight a listing's pin while hovering its card.
export function highlight(id) {
  ringLayer.clearLayers();
  if (!id) return;
  const m = markers.get(id);
  if (!m) return;
  L.circleMarker(m.getLatLng(), { radius: 18, color: '#e11d48', weight: 3, fill: false, className: 'hl-ring', interactive: false }).addTo(ringLayer);
}

export function focusListing(id, zoom = 16) {
  const m = markers.get(id);
  if (!m) return false;
  suppressMove = true;
  cluster.zoomToShowLayer(m, () => { map.setView(m.getLatLng(), Math.max(map.getZoom(), zoom)); popup(m); });
  return true;
}

export function fitToPins() {
  if (!pins.length) return;
  const b = L.latLngBounds(pins.map((p) => [p[1], p[2]]));
  suppressMove = true;
  map.fitBounds(b.pad(0.05), { maxZoom: 15 });
}

// ------- drawn area / radius -------
function drawArea() {
  areaLayer.clearLayers();
  const poly = state.get('poly');
  const near = state.get('near');
  $('#btn-clear-area').hidden = !poly && !near;
  if (poly) {
    const pts = poly.split(';').map((s) => s.split(',').map(Number));
    L.polygon(pts, { color: '#0f766e', weight: 2, fillOpacity: 0.06, interactive: false }).addTo(areaLayer);
  }
  if (near) {
    const [la, ln, km] = near.split(',').map(Number);
    const c = L.circle([la, ln], { radius: km * 1000, color: '#0f766e', weight: 2, fillOpacity: 0.06 }).addTo(areaLayer);
    const ctl = h('div', { class: 'radius-ctl' });
    c.bindTooltip(`${km} km`, { permanent: true, direction: 'top' });
    void ctl;
  }
}
export function syncArea() {
  drawArea();
  if ($('#map-sync')) $('#map-sync').checked = state.has('bbox');
}

function startDraw() {
  if (drawing) return stopDraw();
  document.body.classList.add('drawing');
  $('#btn-draw').classList.add('on');
  toast('Klikaním pridávajte body oblasti. Dvojklik alebo klik na prvý bod dokončí, Esc zruší.', 4000);
  map.doubleClickZoom.disable();
  const pts = [];
  const line = L.polyline([], { color: '#e11d48', weight: 2, dashArray: '4 4' }).addTo(map);
  const finish = () => {
    if (pts.length >= 3) state.set({ poly: pts.map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join(';'), near: null });
    stopDraw();
  };
  const onClick = (e) => {
    if (pts.length >= 3 && map.latLngToContainerPoint(pts[0]).distanceTo(e.containerPoint) < 12) return finish();
    pts.push(e.latlng);
    line.setLatLngs(pts);
  };
  const onKey = (e) => { if (e.key === 'Escape') stopDraw(); };
  map.on('click', onClick);
  map.on('dblclick', finish);
  document.addEventListener('keydown', onKey);
  drawing = () => {
    map.off('click', onClick); map.off('dblclick', finish); document.removeEventListener('keydown', onKey);
    map.removeLayer(line); map.doubleClickZoom.enable();
  };
}
function stopDraw() {
  drawing?.();
  drawing = null;
  document.body.classList.remove('drawing');
  $('#btn-draw').classList.remove('on');
  $('#btn-radius').classList.remove('on');
}

function startRadius() {
  if (drawing) return stopDraw();
  document.body.classList.add('drawing');
  $('#btn-radius').classList.add('on');
  toast('Kliknite na stred hľadania v mape.', 3000);
  const onClick = (e) => {
    const km = Number(prompt('Polomer v km:', '2'));
    if (km > 0) state.set({ near: `${e.latlng.lat.toFixed(5)},${e.latlng.lng.toFixed(5)},${km}`, poly: null });
    stopDraw();
  };
  map.once('click', onClick);
  drawing = () => map.off('click', onClick);
}

// ------- price per m² grid -------
function drawGrid() {
  gridLayer.clearLayers();
  const z = map.getZoom();
  const cell = 0.5 / Math.pow(2, Math.max(0, z - 7)); // degrees latitude
  const cellLng = cell * 1.5;
  const b = map.getBounds().pad(0.1);
  const cells = new Map();
  for (const p of pins) {
    const pm2 = p[6];
    if (!pm2 || p[3] <= 1 || p[4] === 1) continue;
    if (!b.contains([p[1], p[2]])) continue;
    const key = `${Math.floor(p[1] / cell)}|${Math.floor(p[2] / cellLng)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(pm2);
  }
  const meds = [];
  for (const [k, arr] of cells) {
    if (arr.length < 3) continue;
    arr.sort((a, b) => a - b);
    meds.push([k, arr[arr.length >> 1], arr.length]);
  }
  if (!meds.length) return;
  const sorted = meds.map((m) => m[1]).sort((a, b) => a - b);
  const q = (f) => sorted[Math.min(sorted.length - 1, Math.floor(f * sorted.length))];
  const lo = q(0.05), hi = q(0.95);
  gridLegend = [lo, hi];
  const renderer = L.canvas({ padding: 0.2 });
  for (const [k, med, n] of meds) {
    const [i, j] = k.split('|').map(Number);
    const t = Math.max(0, Math.min(1, (med - lo) / (hi - lo || 1)));
    const color = `hsl(${(1 - t) * 130}, 75%, 45%)`;
    L.rectangle([[i * cell, j * cellLng], [(i + 1) * cell, (j + 1) * cellLng]], { renderer, stroke: false, fillColor: color, fillOpacity: 0.42, interactive: true })
      .bindTooltip(`${fmtNum(med)} €/m² (medián, ${n} ponúk)`, { sticky: true })
      .addTo(gridLayer);
  }
  legend();
}
let gridLegend = null;

function legend() {
  const el = $('#map-legend');
  if (!el) return;
  let html = '';
  if (colorMode === 'deal') {
    html = `<b>Cena/m² vs. okolie</b>
      <span><i style="background:#15803d"></i>výrazne nižšia (&lt; −20 %)</span>
      <span><i style="background:#65a30d"></i>nižšia (−7 až −20 %)</span>
      <span><i style="background:#2563eb"></i>bežná</span>
      <span><i style="background:#ea580c"></i>vyššia (&gt; +10 %)</span>
      <span><i style="background:#8a94a0"></i>bez údaja</span>`;
  } else {
    html = '<b>Typ</b>' + Object.entries(CAT_LABEL).map(([k, l]) => `<span><i style="background:${CAT_COLOR[k]}"></i>${l}</span>`).join('');
  }
  html += '<span class="muted" style="margin-top:4px">čiarkovaný okraj = približná poloha</span>';
  if (map && gridLayer && map.hasLayer(gridLayer) && gridLegend) {
    html += `<b style="margin-top:6px">Mriežka €/m²</b><span><i style="background:hsl(130,75%,45%)"></i>${fmtNum(gridLegend[0])}</span><span><i style="background:hsl(0,75%,45%)"></i>${fmtNum(gridLegend[1])}+</span>`;
  }
  el.innerHTML = html;
}

export function setStatus(text) { $('#map-status').textContent = text || ''; }
export function getMap() { return map; }
