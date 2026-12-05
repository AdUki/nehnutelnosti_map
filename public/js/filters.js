import { $, $$, h, fmtNum, CAT_LABEL, debounce } from './util.js';
import { state } from './state.js';

const STATE_ORDER = ['Novostavba', 'Vo výstavbe', 'Developerský projekt', 'Kompletná rekonštrukcia', 'Čiastočná rekonštrukcia', 'Pôvodný stav', 'Určený k demolácii'];
const FEATURES = [
  ['balcony', 'Balkón'], ['loggia', 'Lodžia'], ['terrace', 'Terasa'], ['elevator', 'Výťah'],
  ['cellar', 'Pivnica'], ['garage', 'Garáž'], ['parking', 'Parkovanie'], ['garden', 'Záhrada'],
  ['furnished', 'Zariadený'], ['pets', 'Zvieratá OK'],
];
const ADV = { AGENT: 'Realitná kancelária', PRIVATE_PERSON: 'Súkromná osoba' };
const ROOMS = [[1, '1'], [2, '2'], [3, '3'], [4, '4'], [5, '5+']];

const PRICE_PRESETS = {
  predaj: [[null, 100000, 'do 100 k'], [null, 150000, 'do 150 k'], [null, 200000, 'do 200 k'], [null, 300000, 'do 300 k'], [null, 500000, 'do 500 k'], [500000, null, '500 k+']],
  prenajom: [[null, 500, 'do 500'], [null, 700, 'do 700'], [null, 900, 'do 900'], [null, 1200, 'do 1 200'], [1200, null, '1 200+']],
};

let facets = {};
let meta = { districts: [] };

function rangeGroup(title, minKey, maxKey, { unit = '', presets, step } = {}) {
  const mk = (key, ph) => h('input', {
    type: 'number', inputmode: 'numeric', min: 0, step: step || 'any', placeholder: ph, 'data-key': key, value: state.get(key),
    oninput: debounce((e) => state.set({ [key]: e.target.value }), 500),
  });
  const g = h('div', { class: 'fgroup', 'data-group': minKey },
    h('h4', {}, title, unit ? h('span', {}, unit) : null),
    h('div', { class: 'range' }, mk(minKey, 'od'), h('span', {}, '–'), mk(maxKey, 'do')));
  if (presets) {
    const pr = h('div', { class: 'presets', 'data-presets': minKey });
    g.append(pr);
  }
  return g;
}

function pillsGroup(title, key, { collapsible = false, open = true } = {}) {
  const pills = h('div', { class: 'pills', 'data-pills': key });
  if (!collapsible) return h('div', { class: 'fgroup', 'data-group': key }, h('h4', {}, title), pills);
  return h('div', { class: 'fgroup', 'data-group': key }, h('details', { open }, h('summary', {}, title), h('div', {}, pills)));
}

function checksGroup(title, items, { open = true } = {}) {
  return h('div', { class: 'fgroup' }, h('details', { open }, h('summary', {}, title),
    h('div', { class: 'checks' }, items.map(([k, l]) => h('label', {},
      h('input', { type: 'checkbox', 'data-key': k, checked: state.get(k) === '1', onchange: (e) => state.set({ [k]: e.target.checked }) }), l)))));
}

export function renderFilters() {
  const body = $('#filters-body');
  body.innerHTML = '';
  body.append(
    pillsGroup('Kategória', 'cat'),
    pillsGroup('Typ nehnuteľnosti', 'sub'),
    rangeGroup('Cena', 'price_min', 'price_max', { unit: '€', presets: true }),
    pillsGroup('Počet izieb', 'rooms'),
    rangeGroup('Úžitková plocha', 'area_min', 'area_max', { unit: 'm²' }),
    rangeGroup('Cena za m²', 'pm2_min', 'pm2_max', { unit: '€/m²' }),
    h('div', { class: 'fgroup', 'data-group': 'loc' },
      h('h4', {}, 'Lokalita'),
      h('div', { class: 'pills', 'data-pills': 'county', style: { marginBottom: '8px' } }),
      h('input', { class: 'fsearch', placeholder: 'Hľadať okres…', oninput: (e) => filterDistricts(e.target.value) }),
      h('div', { class: 'list-select', id: 'district-list' })),
    pillsGroup('Stav', 'state', { collapsible: true }),
    checksGroup('Vybavenie', FEATURES),
    h('div', { class: 'fgroup' }, h('details', { open: state.has('floor_min') || state.has('floor_max') || state.has('not_ground') },
      h('summary', {}, 'Poschodie'),
      h('div', {},
        h('div', { class: 'range' },
          h('input', { type: 'number', placeholder: 'od', 'data-key': 'floor_min', value: state.get('floor_min'), oninput: debounce((e) => state.set({ floor_min: e.target.value }), 500) }),
          h('span', {}, '–'),
          h('input', { type: 'number', placeholder: 'do', 'data-key': 'floor_max', value: state.get('floor_max'), oninput: debounce((e) => state.set({ floor_max: e.target.value }), 500) })),
        h('div', { class: 'checks', style: { marginTop: '6px' } },
          h('label', {}, h('input', { type: 'checkbox', 'data-key': 'not_ground', checked: state.get('not_ground') === '1', onchange: (e) => state.set({ not_ground: e.target.checked }) }), 'Nie prízemie'),
          h('label', {}, h('input', { type: 'checkbox', 'data-key': 'not_top', checked: state.get('not_top') === '1', onchange: (e) => state.set({ not_top: e.target.checked }) }), 'Nie posledné'))))),
    h('div', { class: 'fgroup' }, h('details', { open: state.has('year_min') || state.has('year_max') }, h('summary', {}, 'Rok výstavby'),
      h('div', { class: 'range' },
        h('input', { type: 'number', placeholder: 'od', 'data-key': 'year_min', value: state.get('year_min'), oninput: debounce((e) => state.set({ year_min: e.target.value }), 500) }),
        h('span', {}, '–'),
        h('input', { type: 'number', placeholder: 'do', 'data-key': 'year_max', value: state.get('year_max'), oninput: debounce((e) => state.set({ year_max: e.target.value }), 500) })))),
    h('div', { class: 'fgroup' }, h('details', { open: state.has('land_min') || state.has('land_max') }, h('summary', {}, 'Plocha pozemku (m²)'),
      h('div', { class: 'range' },
        h('input', { type: 'number', placeholder: 'od', 'data-key': 'land_min', value: state.get('land_min'), oninput: debounce((e) => state.set({ land_min: e.target.value }), 500) }),
        h('span', {}, '–'),
        h('input', { type: 'number', placeholder: 'do', 'data-key': 'land_max', value: state.get('land_max'), oninput: debounce((e) => state.set({ land_max: e.target.value }), 500) })))),
    pillsGroup('Konštrukcia', 'construction', { collapsible: true, open: state.has('construction') }),
    pillsGroup('Energetická trieda', 'energy', { collapsible: true, open: state.has('energy') }),
    pillsGroup('Inzerent', 'adv', { collapsible: true, open: state.has('adv') }),
    h('div', { class: 'fgroup' }, h('h4', {}, 'Pridané'),
      h('select', { class: 'full', 'data-key': 'days', onchange: (e) => state.set({ days: e.target.value }) },
        [['', 'kedykoľvek'], ['1', 'za posledných 24 h'], ['3', 'za posledné 3 dni'], ['7', 'za posledný týždeň'], ['14', 'za posledné 2 týždne'], ['30', 'za posledný mesiac']]
          .map(([v, l]) => h('option', { value: v, selected: state.get('days') === v }, l)))),
    checksGroup('Ďalšie', [
      ['price_drop', 'Znížená cena'], ['has_price', 'Iba s uvedenou cenou'], ['is_new', 'Novostavba'], ['photos', 'Iba s fotkami'],
      ['has_video', 'S videom'], ['has_tour', 'S 3D prehliadkou'], ['has_floorplan', 'S pôdorysom'], ['exact_geo', 'Iba presná poloha'],
    ], { open: true }),
  );
  renderPresets();
}

function renderPresets() {
  const box = $('[data-presets="price_min"]');
  if (!box) return;
  box.innerHTML = '';
  for (const [lo, hi, label] of PRICE_PRESETS[state.get('tx')] || PRICE_PRESETS.predaj) {
    box.append(h('button', { onclick: () => { state.set({ price_min: lo, price_max: hi }); syncInputs(); } }, label));
  }
}

function renderPills(key, items, labelFn = (v) => v, { order } = {}) {
  const box = $(`[data-pills="${key}"]`);
  if (!box) return;
  const sel = state.list(key);
  let list = [...items];
  for (const v of sel) if (!list.find((x) => String(x.v) === v)) list.push({ v, n: 0 });
  if (order) list.sort((a, b) => (order.indexOf(a.v) + 1 || 99) - (order.indexOf(b.v) + 1 || 99));
  box.innerHTML = '';
  for (const { v, n } of list) {
    const on = sel.includes(String(v));
    box.append(h('button', { class: 'pill' + (on ? ' on' : ''), disabled: !on && !n, onclick: () => state.toggleIn(key, v) },
      labelFn(v), h('span', { class: 'n' }, fmtNum(n))));
  }
  const grp = box.closest('.fgroup');
  if (grp) grp.hidden = !list.length;
}

let districtFilter = '';
function filterDistricts(q) { districtFilter = q.toLowerCase(); renderDistricts(); }

function renderDistricts() {
  const box = $('#district-list');
  if (!box) return;
  const counts = new Map((facets.district || []).map((d) => [d.v, d.n]));
  const sel = state.list('district');
  const counties = state.list('county');
  const byCounty = new Map();
  for (const d of meta.districts) {
    if (counties.length && !counties.includes(d.county) && !sel.includes(d.district)) continue;
    if (districtFilter && !d.district.toLowerCase().includes(districtFilter)) continue;
    if (!byCounty.has(d.county)) byCounty.set(d.county, []);
    byCounty.get(d.county).push(d.district);
  }
  box.innerHTML = '';
  for (const [county, ds] of [...byCounty].sort()) {
    box.append(h('div', { class: 'county' }, county));
    for (const d of [...new Set(ds)].sort((a, b) => a.localeCompare(b, 'sk'))) {
      box.append(h('label', {},
        h('input', { type: 'checkbox', checked: sel.includes(d), onchange: () => state.toggleIn('district', d) }),
        d.replace(/^okres /, ''), h('span', { class: 'n' }, fmtNum(counts.get(d) || 0))));
    }
  }
}

export function updateFacets(f, m) {
  facets = f || facets;
  if (m) meta = m;
  const subLabels = facets.subLabels || {};
  renderPills('cat', facets.cat || [], (v) => CAT_LABEL[v] || v, { order: Object.keys(CAT_LABEL) });
  const subs = state.list('cat').length ? facets.sub || [] : [];
  renderPills('sub', subs, (v) => subLabels[v] || v);
  const showRooms = !state.list('cat').length || state.list('cat').some((c) => ['byty', 'domy', 'rekreacne-nehnutelnosti'].includes(c));
  renderPills('rooms', showRooms ? ROOMS.map(([v]) => ({ v, n: (facets.rooms || []).find((r) => r.v === v)?.n || 0 })) : [], (v) => ROOMS.find((r) => r[0] == v)?.[1] || v);
  renderPills('county', facets.county || [], (v) => v.replace(' kraj', ''));
  renderPills('state', facets.state || [], (v) => v, { order: STATE_ORDER });
  renderPills('construction', facets.construction || []);
  renderPills('energy', (facets.energy || []).filter((e) => /^[A-G]$/.test(e.v)).sort((a, b) => a.v.localeCompare(b.v)));
  renderPills('adv', facets.adv || [], (v) => ADV[v] || v);
  renderDistricts();
}

export function syncInputs() {
  for (const el of $$('#filters-body [data-key]')) {
    const k = el.dataset.key;
    if (el.type === 'checkbox') el.checked = state.get(k) === '1';
    else if (document.activeElement !== el) el.value = state.get(k);
  }
  renderPresets();
}

export const subLabel = (v) => (facets.subLabels || {})[v] || v;

export function activeFilterCount() {
  const q = state.query();
  let n = 0;
  for (const k of q.keys()) if (!['tx', 'sort'].includes(k)) n++;
  return n;
}
