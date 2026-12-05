// Parse the Next.js React Server Components "flight" payload embedded in
// nehnutelnosti.sk pages (self.__next_f.push([1,"..."]) script chunks).

const PUSH_RE = /self\.__next_f\.push\((\[[\s\S]*?\])\)<\/script>/g;

export function extractFlight(html) {
  let out = '';
  for (const m of html.matchAll(PUSH_RE)) {
    try {
      const a = JSON.parse(m[1]);
      if (a.length > 1 && typeof a[1] === 'string') out += a[1];
    } catch { /* ignore non-JSON pushes */ }
  }
  return out;
}

// Split the flight stream into rows. Rows are `<hexid>:<json>\n` or
// `<hexid>:T<hexByteLen>,<text>` (text rows carry long strings such as descriptions).
export function parseRows(flight) {
  const buf = Buffer.from(flight, 'utf8');
  const rows = new Map();
  let i = 0;
  while (i < buf.length) {
    const colon = buf.indexOf(0x3a, i); // ':'
    if (colon < 0) break;
    const id = buf.toString('utf8', i, colon);
    if (!/^[0-9a-f]+$/i.test(id)) {
      // resync to next newline
      const nl = buf.indexOf(0x0a, i);
      if (nl < 0) break;
      i = nl + 1;
      continue;
    }
    if (buf[colon + 1] === 0x54) { // 'T'
      const comma = buf.indexOf(0x2c, colon); // ','
      const len = parseInt(buf.toString('utf8', colon + 2, comma), 16);
      rows.set(id, buf.toString('utf8', comma + 1, comma + 1 + len));
      i = comma + 1 + len;
      continue;
    }
    const nl = buf.indexOf(0x0a, colon);
    const end = nl < 0 ? buf.length : nl;
    const raw = buf.toString('utf8', colon + 1, end);
    try { rows.set(id, JSON.parse(raw)); } catch { rows.set(id, raw); }
    i = end + 1;
  }
  return rows;
}

// Resolve "$<hex>" references to text rows (only plain row refs, not paths).
export function resolveText(value, rows) {
  if (typeof value === 'string' && /^\$[0-9a-f]+$/i.test(value)) {
    const r = rows.get(value.slice(1));
    if (typeof r === 'string') return r;
  }
  if (value === '$undefined') return undefined;
  return value;
}

// Depth-first walk yielding every plain object.
export function* walk(node, seen = new Set()) {
  if (!node || typeof node !== 'object' || seen.has(node)) return;
  seen.add(node);
  if (!Array.isArray(node)) yield node;
  for (const v of Array.isArray(node) ? node : Object.values(node)) yield* walk(v, seen);
}

// Accepts either a full HTML page or a raw RSC flight response (fetched with `RSC: 1`).
export function parsePage(text) {
  const flight = /^\s*</.test(text) ? extractFlight(text) : text;
  const rows = parseRows(flight);
  return { rows, all: [...rows.values()] };
}
