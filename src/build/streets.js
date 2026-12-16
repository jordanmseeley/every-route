// Street layer: read roads from an OpenStreetMap extract the user downloaded
// (.osm.pbf, e.g. from Geofabrik), then clip them to each place. Nothing here
// touches the network.
import { open } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import Pbf from 'pbf';
import { haversine, simplify } from './geo.js';
import { applyZones } from './privacy.js';
import { encode } from './polyline.js';

/** Road classes worth drawing: residential and up. Footways, paths and service roads are left out. */
export const HIGHWAYS = new Set([
  'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential',
  'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link',
]);

const MAX_BLOB = 64 * 1024 * 1024; // the PBF spec caps blobs at 32 MB; this guards against a bad file

/** Yield the decompressed payload of every OSMData blob, reading the file piece by piece. */
async function* dataBlobs(file) {
  const fh = await open(file, 'r');
  try {
    let pos = 0;
    const head = Buffer.alloc(4);
    while (true) {
      const { bytesRead } = await fh.read(head, 0, 4, pos);
      if (bytesRead === 0) return;
      if (bytesRead < 4) throw new Error(`${file} is not a valid .osm.pbf file (cut off)`);
      const headerLen = head.readUInt32BE(0);
      if (headerLen > 64 * 1024) throw new Error(`${file} is not a valid .osm.pbf file`);
      const header = await readExact(fh, file, pos + 4, headerLen);
      let type = '', size = 0;
      new Pbf(header).readFields((tag, _, p) => { if (tag === 1) type = p.readString(); else if (tag === 3) size = p.readVarint(); }, null);
      if (size > MAX_BLOB) throw new Error(`${file} is not a valid .osm.pbf file`);
      const blob = await readExact(fh, file, pos + 4 + headerLen, size);
      pos += 4 + headerLen + size;
      if (type !== 'OSMData') continue;
      let raw = null, zlib = null;
      new Pbf(blob).readFields((tag, _, p) => { if (tag === 1) raw = p.readBytes(); else if (tag === 3) zlib = p.readBytes(); }, null);
      if (zlib) yield inflateSync(zlib);
      else if (raw) yield Buffer.from(raw);
      else throw new Error('This .osm.pbf uses an unsupported compression. Download the standard file from Geofabrik.');
    }
  } finally {
    await fh.close();
  }
}

async function readExact(fh, file, pos, len) {
  const buf = Buffer.alloc(len);
  const { bytesRead } = await fh.read(buf, 0, len, pos);
  if (bytesRead < len) throw new Error(`${file} is not a valid .osm.pbf file (cut off)`);
  return buf;
}

/** Decode one PrimitiveBlock into its string table, ways and (unless `withNodes` is false) dense nodes. */
function decodeBlock(buf, withNodes = true) {
  const strings = [], ways = [];
  const nodes = { id: [], lat: [], lon: [] };
  let gran = 100, latOff = 0, lonOff = 0;
  new Pbf(buf).readFields((tag, _, p) => {
    if (tag === 1) p.readMessage((t, __, q) => { if (t === 1) strings.push(q.readString()); else q.skip(t & 7); }, null);
    else if (tag === 2) p.readMessage(readGroup, null);
    else if (tag === 17) gran = p.readVarint();
    else if (tag === 19) latOff = p.readSVarint();
    else if (tag === 20) lonOff = p.readSVarint();
  }, null);
  function readGroup(tag, _, p) {
    if (tag === 2 && withNodes) {
      p.readMessage((t, __, q) => {
        if (t === 1) q.readPackedSVarint(nodes.id);
        else if (t === 8) q.readPackedSVarint(nodes.lat);
        else if (t === 9) q.readPackedSVarint(nodes.lon);
      }, null);
    } else if (tag === 3) {
      const w = { keys: [], vals: [], refs: [] };
      p.readMessage((t, __, q) => {
        if (t === 2) q.readPackedVarint(w.keys);
        else if (t === 3) q.readPackedVarint(w.vals);
        else if (t === 8) q.readPackedSVarint(w.refs);
      }, null);
      ways.push(w);
    }
  }
  return { strings, ways, nodes, gran, latOff, lonOff };
}

const inAny = (boxes, lat, lng) => boxes.some(b => lat >= b.s && lat <= b.n && lng >= b.w && lng <= b.e);
const NONE = 2147483647; // "no coordinates yet" in the Int32 coordinate arrays

/** The highway class of a way ('residential', ...) if it is one we draw, else null. */
function wayClass(b, hw, w) {
  const k = w.keys.indexOf(hw);
  if (k < 0) return null;
  const cls = b.strings[w.vals[k]];
  return HIGHWAYS.has(cls) ? cls : null;
}

/** Absolute node ids of a way (refs are stored as differences). */
function absRefs(w) {
  let ref = 0;
  return w.refs.map(d => (ref += d));
}

/** Sorted, de-duplicated ids in a Float64Array (node ids don't fit in 32 bits). */
function sortedUnique(chunks, total) {
  const all = new Float64Array(total);
  let o = 0;
  for (const c of chunks) { all.set(c, o); o += c.length; }
  all.sort();
  let n = 0;
  for (let i = 0; i < all.length; i++) if (i === 0 || all[i] !== all[i - 1]) all[n++] = all[i];
  return all.subarray(0, n);
}

/** Index of `id` in the sorted array `ids`, or -1. */
function find(ids, id) {
  let lo = 0, hi = ids.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1, v = ids[mid];
    if (v === id) return mid;
    if (v < id) lo = mid + 1; else hi = mid - 1;
  }
  return -1;
}

/**
 * Read road lines from an .osm.pbf file, keeping only roads from HIGHWAYS and
 * only the parts that fall inside one of `boxes` ({ s, w, n, e } in degrees).
 * Two passes keep memory proportional to the street nodes, not to every node
 * (a metro area has tens of millions of buildings, trails and so on):
 *   1. read the ways only and collect the ids of the nodes that kept roads use, sorted;
 *   2. read the nodes and keep the coordinates of those ids that fall inside a box
 *      (two Int32 each, found by binary search), then build the lines from the ways.
 * Needs a file sorted nodes-first, as Geofabrik's are. Returns lines of [lat, lng]
 * points; each line has a `cls` property with its highway class.
 * `stats`, if given, is filled in: { wayNodes, held } = street node ids, coordinates kept.
 */
export async function readStreets(file, boxes, stats = {}) {
  if (!boxes.length) return [];
  const all = {
    s: Math.min(...boxes.map(b => b.s)), n: Math.max(...boxes.map(b => b.n)),
    w: Math.min(...boxes.map(b => b.w)), e: Math.max(...boxes.map(b => b.e)),
  };

  // Pass 1: which nodes do the roads we keep refer to?
  const chunks = [];
  let total = 0;
  for await (const buf of dataBlobs(file)) {
    const b = decodeBlock(buf, false);
    const hw = b.strings.indexOf('highway');
    if (hw < 0) continue;
    const found = [];
    for (const w of b.ways) if (wayClass(b, hw, w)) for (const id of absRefs(w)) found.push(id);
    if (found.length) { chunks.push(Float64Array.from(found)); total += found.length; }
  }
  const ids = sortedUnique(chunks, total);
  chunks.length = 0;
  stats.wayNodes = ids.length;

  // Pass 2: coordinates for those nodes only, then the lines.
  const lat = new Int32Array(ids.length).fill(NONE), lng = new Int32Array(ids.length).fill(NONE);
  let held = 0, seenWay = false;
  const lines = [];
  for await (const buf of dataBlobs(file)) {
    const b = decodeBlock(buf);
    if (b.nodes.id.length) {
      if (seenWay) throw new Error('This .osm.pbf is not sorted (nodes must come before ways). Use a file from Geofabrik.');
      let id = 0, la = 0, lo = 0;
      for (let i = 0; i < b.nodes.id.length; i++) {
        id += b.nodes.id[i]; la += b.nodes.lat[i]; lo += b.nodes.lon[i];
        const y = (b.latOff + b.gran * la) * 1e-9, x = (b.lonOff + b.gran * lo) * 1e-9;
        // box test first: most nodes never reach the binary search
        if (!(y >= all.s && y <= all.n && x >= all.w && x <= all.e && inAny(boxes, y, x))) continue;
        const k = find(ids, id);
        if (k < 0) continue; // not part of a street we keep
        lat[k] = Math.round(y * 1e7); lng[k] = Math.round(x * 1e7); held++;
      }
    }
    if (!b.ways.length) continue;
    seenWay = true;
    const hw = b.strings.indexOf('highway');
    if (hw < 0) continue;
    for (const w of b.ways) {
      const cls = wayClass(b, hw, w);
      if (!cls) continue;
      let cur = [];
      const flush = () => { if (cur.length > 1) { cur.cls = cls; lines.push(cur); } cur = []; };
      for (const ref of absRefs(w)) {
        const k = find(ids, ref);
        if (k >= 0 && lat[k] !== NONE) cur.push([lat[k] * 1e-7, lng[k] * 1e-7]);
        else flush(); // node outside every box: break the line
      }
      flush();
    }
  }
  stats.held = held;
  return lines;
}

/** Roads that stay on the map when zoomed out: tertiary and up, with their links. The rest only show close up. */
export const isMajor = cls => cls !== 'unclassified' && cls !== 'residential';

/**
 * The area of a place worth drawing streets for. The build doesn't know the screen,
 * so take the box the player frames at its widest (1st to 99th percentile of the
 * track points), stretch it to 16:9, add a 10% margin, and keep at least 4.5 km by 2.6 km (the player never zooms in tighter than about 4 km).
 */
export function placeBox(segments) {
  const lats = [], lngs = [];
  for (const s of segments) for (const p of s) { lats.push(p[0]); lngs.push(p[1]); }
  lats.sort((a, b) => a - b); lngs.sort((a, b) => a - b);
  const q = (a, f) => a[Math.min(a.length - 1, Math.floor(f * (a.length - 1)))];
  const cLat = (q(lats, .01) + q(lats, .99)) / 2, cLng = (q(lngs, .01) + q(lngs, .99)) / 2;
  const mLat = 111320, mLng = 111320 * Math.max(0.01, Math.cos(cLat * Math.PI / 180));
  const hy = (q(lats, .99) - q(lats, .01)) / 2 * mLat, hx = (q(lngs, .99) - q(lngs, .01)) / 2 * mLng;
  const X = Math.max(4500, Math.max(hx, hy * 16 / 9) * 1.1), Y = Math.max(2600, Math.max(hy, hx * 9 / 16) * 1.1);
  return { s: cLat - Y / mLat, n: cLat + Y / mLat, w: cLng - X / mLng, e: cLng + X / mLng };
}

/** The { s, w, n, e } box around a line. */
function bounds(line) {
  const b = { s: Infinity, w: Infinity, n: -Infinity, e: -Infinity };
  for (const [lat, lng] of line) {
    if (lat < b.s) b.s = lat; if (lat > b.n) b.n = lat;
    if (lng < b.w) b.w = lng; if (lng > b.e) b.e = lng;
  }
  return b;
}

/** Insert points so no two are more than `step` metres apart. Zones can then cut a line cleanly. */
function densify(line, step) {
  const out = [line[0]];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], n = Math.ceil(haversine(a, b) / step);
    for (let k = 1; k <= n; k++) out.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
  }
  return out;
}

/**
 * Turn street lines into encoded polylines for one place: keep what is inside
 * `box`, drop everything within a privacy zone (at its widest, zone radius plus the
 * 250 m that each activity may add, so the streets don't hint at where the gap is),
 * then simplify.
 */
export function clipStreets(lines, box, zones, tolerance) {
  const out = [];
  for (const line of lines) {
    // `lines` holds the streets of every place; skip the ones that can't reach this box before densifying
    const b = line.bounds ?? (line.bounds = bounds(line));
    if (b.n < box.s || b.s > box.n || b.e < box.w || b.w > box.e) continue;
    for (const seg of applyZones(densify(line, 25), zones, () => 1)) {
      let cur = [];
      const flush = () => {
        if (cur.length > 1) {
          const s = simplify(cur, tolerance);
          if (s.length > 1) out.push(encode(s));
        }
        cur = [];
      };
      for (const p of seg) {
        if (p[0] >= box.s && p[0] <= box.n && p[1] >= box.w && p[1] <= box.e) cur.push(p); else flush();
      }
      flush();
    }
  }
  return out;
}
