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

/** Decode one PrimitiveBlock into its string table, dense nodes and ways. */
function decodeBlock(buf) {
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
    if (tag === 2) {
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

/**
 * Read road lines from an .osm.pbf file, keeping only roads from HIGHWAYS and
 * only the parts that fall inside one of `boxes` ({ s, w, n, e } in degrees).
 * Memory stays small: only nodes inside a box are held. Needs a file sorted
 * nodes-first, as Geofabrik's are. Returns lines of [lat, lng] points.
 */
export async function readStreets(file, boxes) {
  if (!boxes.length) return [];
  const all = {
    s: Math.min(...boxes.map(b => b.s)), n: Math.max(...boxes.map(b => b.n)),
    w: Math.min(...boxes.map(b => b.w)), e: Math.max(...boxes.map(b => b.e)),
  };
  const coords = new Map(); // node id -> [lat, lng], for nodes inside a box
  const lines = [];
  let seenWay = false;
  for await (const buf of dataBlobs(file)) {
    const b = decodeBlock(buf);
    if (b.nodes.id.length) {
      if (seenWay) throw new Error('This .osm.pbf is not sorted (nodes must come before ways). Use a file from Geofabrik.');
      let id = 0, la = 0, lo = 0;
      for (let i = 0; i < b.nodes.id.length; i++) {
        id += b.nodes.id[i]; la += b.nodes.lat[i]; lo += b.nodes.lon[i];
        const lat = (b.latOff + b.gran * la) * 1e-9, lng = (b.lonOff + b.gran * lo) * 1e-9;
        if (lat >= all.s && lat <= all.n && lng >= all.w && lng <= all.e && inAny(boxes, lat, lng)) coords.set(id, [lat, lng]);
      }
    }
    if (!b.ways.length) continue;
    seenWay = true;
    const hw = b.strings.indexOf('highway');
    if (hw < 0) continue;
    for (const w of b.ways) {
      const k = w.keys.indexOf(hw);
      if (k < 0 || !HIGHWAYS.has(b.strings[w.vals[k]])) continue;
      let ref = 0, cur = [];
      for (const d of w.refs) {
        ref += d;
        const pt = coords.get(ref);
        if (pt) cur.push(pt);
        else { if (cur.length > 1) lines.push(cur); cur = []; } // node outside every box: break the line
      }
      if (cur.length > 1) lines.push(cur);
    }
  }
  return lines;
}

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
