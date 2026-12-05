export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const nf = new Intl.NumberFormat('sk-SK', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('sk-SK', { maximumFractionDigits: 1 });
export const fmtNum = (n, dec = 0) => (n == null ? '–' : (dec ? nf1 : nf).format(n));
export function fmtPrice(n, tx) {
  if (n == null || n <= 1) return 'Cena dohodou';
  return nf.format(n) + ' €' + (tx === 'prenajom' ? '/mes.' : '');
}
export function shortPrice(n, tx) {
  if (n == null || n <= 1) return 'dohoda';
  if (tx === 'prenajom' || n < 10000) return nf.format(n) + ' €';
  if (n < 1e6) return Math.round(n / 1000) + ' k€';
  return (n / 1e6).toFixed(n < 1e7 ? 2 : 1).replace('.', ',') + ' M€';
}
export function fmtDate(iso) {
  if (!iso) return '–';
  return new Date(iso).toLocaleDateString('sk-SK', { day: 'numeric', month: 'numeric', year: 'numeric' });
}
export function ago(iso) {
  if (!iso) return '';
  const d = (Date.now() - Date.parse(iso)) / 864e5;
  if (d < 1) return 'dnes';
  if (d < 2) return 'včera';
  if (d < 30) return `pred ${Math.floor(d)} dňami`;
  if (d < 365) return `pred ${Math.floor(d / 30)} mes.`;
  return `pred ${Math.floor(d / 365)} r.`;
}

export const debounce = (fn, ms) => {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
};

let ctrls = {};
export async function api(path, params, { key, method = 'GET', body } = {}) {
  if (key) { ctrls[key]?.abort(); ctrls[key] = new AbortController(); }
  const qs = params ? '?' + (params instanceof URLSearchParams ? params : new URLSearchParams(params)).toString() : '';
  const r = await fetch('/api' + path + qs, {
    method, signal: key ? ctrls[key].signal : undefined,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error(`${r.status} ${path}`);
  return r.json();
}

// persistent local store
const LS = 'dommapa:';
export const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(LS + k)) ?? d; } catch { return d; } },
  set(k, v) { localStorage.setItem(LS + k, JSON.stringify(v)); },
};

class IdSet {
  constructor(key) { this.key = key; this.s = new Set(store.get(key, [])); this.subs = []; }
  has(id) { return this.s.has(id); }
  toggle(id) { this.s.has(id) ? this.s.delete(id) : this.s.add(id); this.save(); return this.s.has(id); }
  add(id) { if (!this.s.has(id)) { this.s.add(id); this.save(); } }
  delete(id) { this.s.delete(id); this.save(); }
  clear() { this.s.clear(); this.save(); }
  get size() { return this.s.size; }
  list() { return [...this.s]; }
  save() { store.set(this.key, [...this.s]); this.subs.forEach((f) => f()); }
  on(f) { this.subs.push(f); }
}
export const favs = new IdSet('favs');
export const hidden = new IdSet('hidden');
export const seen = new IdSet('seen');
export const compare = new IdSet('compare');
export const notes = {
  all: store.get('notes', {}),
  get(id) { return this.all[id] || ''; },
  set(id, t) { if (t) this.all[id] = t; else delete this.all[id]; store.set('notes', this.all); },
};

export function toast(msg, ms = 2200) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), ms);
}

export const CAT_LABEL = { byty: 'Byty', domy: 'Domy', pozemky: 'Pozemky', 'rekreacne-nehnutelnosti': 'Rekreačné', 'priestory-a-objekty': 'Priestory a objekty' };
export const CAT_COLOR = { byty: '#2563eb', domy: '#16a34a', pozemky: '#a16207', 'rekreacne-nehnutelnosti': '#9333ea', 'priestory-a-objekty': '#db2777' };

export function dealColor(score) {
  if (score == null) return 'var(--deal-na)';
  if (score < 0.8) return 'var(--deal-great)';
  if (score < 0.93) return 'var(--deal-good)';
  if (score <= 1.1) return 'var(--deal-avg)';
  return 'var(--deal-high)';
}
export function dealHex(score) {
  if (score == null) return '#8a94a0';
  if (score < 0.8) return '#15803d';
  if (score < 0.93) return '#65a30d';
  if (score <= 1.1) return '#2563eb';
  return '#ea580c';
}
export function dealLabel(score) {
  if (score == null) return null;
  const pct = Math.round((score - 1) * 100);
  if (Math.abs(pct) < 3) return 'cena/m² ako v okolí';
  return pct < 0 ? `${-pct} % pod mediánom okolia` : `${pct} % nad mediánom okolia`;
}

export function roomsLabel(r) {
  if (r == null) return null;
  if (r >= 5) return '5+ izb.';
  return `${r} izb.`;
}
