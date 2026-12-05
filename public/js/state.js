// Filter state lives in the URL query string so searches are shareable and bookmarkable.
const DEFAULTS = { tx: 'predaj', sort: 'newest', view: 'split' };
const UI_ONLY = ['view', 'page', 'sel', 'mode'];

const listeners = [];
let params = new URLSearchParams(location.search);
for (const [k, v] of Object.entries(DEFAULTS)) if (!params.has(k)) params.set(k, v);

export const state = {
  get(k) { return params.get(k) || ''; },
  list(k) { return (params.get(k) || '').split(',').filter(Boolean); },
  has(k) { return params.has(k) && params.get(k) !== ''; },
  set(patch, { push = true, keepPage = false } = {}) {
    for (const [k, v] of Object.entries(patch)) {
      if (v == null || v === '' || (Array.isArray(v) && !v.length) || v === false) params.delete(k);
      else params.set(k, Array.isArray(v) ? v.join(',') : v === true ? '1' : String(v));
    }
    if (!keepPage && !('page' in patch)) params.delete('page');
    const url = '?' + params.toString();
    history[push ? 'pushState' : 'replaceState'](null, '', url);
    listeners.forEach((f) => f(patch));
  },
  toggleIn(k, v) {
    const l = this.list(k);
    const i = l.indexOf(String(v));
    i >= 0 ? l.splice(i, 1) : l.push(String(v));
    this.set({ [k]: l });
  },
  // Params sent to the API (UI-only keys stripped).
  query(extra = {}) {
    const q = new URLSearchParams(params);
    for (const k of UI_ONLY) q.delete(k);
    for (const [k, v] of Object.entries(extra)) v == null ? q.delete(k) : q.set(k, v);
    return q;
  },
  filterString() {
    const q = this.query();
    q.delete('sort');
    q.sort();
    return q.toString();
  },
  reset() {
    const keep = { tx: params.get('tx'), view: params.get('view'), sort: params.get('sort') };
    params = new URLSearchParams();
    for (const [k, v] of Object.entries(keep)) if (v) params.set(k, v);
    history.pushState(null, '', '?' + params.toString());
    listeners.forEach((f) => f({ reset: true }));
  },
  load(qs) {
    params = new URLSearchParams(qs);
    for (const [k, v] of Object.entries(DEFAULTS)) if (!params.has(k)) params.set(k, v);
    history.pushState(null, '', '?' + params.toString());
    listeners.forEach((f) => f({ reset: true }));
  },
  on(f) { listeners.push(f); },
};

window.addEventListener('popstate', () => {
  params = new URLSearchParams(location.search);
  for (const [k, v] of Object.entries(DEFAULTS)) if (!params.has(k)) params.set(k, v);
  listeners.forEach((f) => f({ popstate: true }));
});
