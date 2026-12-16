// Readers for a Strava bulk export (or any folder of GPX / TCX / FIT files).
import { readFile, readdir, stat } from 'node:fs/promises';
import { gunzip as gunzipCb } from 'node:zlib';
import { promisify } from 'node:util';
import path from 'node:path';
import FitParser from 'fit-file-parser';

const gunzip = promisify(gunzipCb);

/** Minimal RFC 4180 CSV parser: quoted fields, escaped quotes, newlines in quotes. */
export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.length > 1 || r[0]);
}

// Track readers return { pts, t0, t1 }: `pts` is a flat Float64Array of
// [lat, lng, lat, lng, ...] (see geo.js packPoints), and t0 / t1 are the first and
// last timestamps in ms, or null. A big export holds millions of points until the
// privacy zones are known, so they are packed, and only the two end timestamps are
// parsed (Date.parse on every point was the slowest part of the build).

/** Pack plain-number lat/lng pairs and the first/last time strings into a track. */
function track(flat, first, last) {
  const ms = s => (s ? Date.parse(s) : NaN);
  const t0 = ms(first), t1 = ms(last);
  return { pts: Float64Array.from(flat), t0: Number.isFinite(t0) ? t0 : null, t1: Number.isFinite(t1) ? t1 : null };
}

// one pattern for <trkpt .../> and <trkpt ...>...</trkpt>; the lazy attribute match stops before "/>",
// so a self-closing point never swallows the point after it
const GPX_POINT = /<(?:trkpt|rtept)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:trkpt|rtept)>)/g;
const GPX_LAT = /\blat=["']([^"']+)["']/, GPX_LON = /\blon=["']([^"']+)["']/, GPX_TIME = /<time>([^<]+)<\/time>/;

/** Track from GPX text: every <trkpt lat lon> (and <rtept>), in order. */
export function parseGpx(text) {
  const flat = [];
  let first = null, last = null, m;
  GPX_POINT.lastIndex = 0;
  while ((m = GPX_POINT.exec(text))) {
    const attrs = m[1];
    const lat = Number(GPX_LAT.exec(attrs)?.[1]);
    const lng = Number(GPX_LON.exec(attrs)?.[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    flat.push(lat, lng);
    const time = m[2] && GPX_TIME.exec(m[2])?.[1];
    if (time) { first ??= time; last = time; }
  }
  return track(flat, first, last);
}

const TCX_POINT = /<Trackpoint>([\s\S]*?)<\/Trackpoint>/g;

/** Track from TCX text. */
export function parseTcx(text) {
  const flat = [];
  let first = null, last = null, m;
  TCX_POINT.lastIndex = 0;
  while ((m = TCX_POINT.exec(text))) {
    const lat = Number(/<LatitudeDegrees>([^<]+)</.exec(m[1])?.[1]);
    const lng = Number(/<LongitudeDegrees>([^<]+)</.exec(m[1])?.[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    flat.push(lat, lng);
    const time = /<Time>([^<]+)<\/Time>/.exec(m[1])?.[1];
    if (time) { first ??= time; last = time; }
  }
  return track(flat, first, last);
}

/** Track from a FIT buffer. */
export async function parseFit(buffer) {
  const parser = new FitParser({ force: true, mode: 'list' });
  const data = await parser.parseAsync(buffer);
  const flat = [];
  let first = null, last = null;
  for (const r of data.records || []) {
    if (!Number.isFinite(r.position_lat) || !Number.isFinite(r.position_long)) continue;
    flat.push(r.position_lat, r.position_long);
    if (r.timestamp) { first ??= r.timestamp; last = r.timestamp; }
  }
  const iso = t => (t ? new Date(t).toISOString() : null);
  return track(flat, iso(first), iso(last));
}

const EMPTY = Object.freeze({ pts: new Float64Array(0), t0: null, t1: null });

/** Read one track file (gpx, tcx, fit, optionally .gz). Returns an empty track if the type is unknown. */
export async function readTrack(file) {
  let buf = await readFile(file);
  let name = file.toLowerCase();
  // async gunzip runs on libuv's thread pool, so several files decompress at once
  if (name.endsWith('.gz')) { buf = await gunzip(buf); name = name.slice(0, -3); }
  if (name.endsWith('.gpx')) return parseGpx(buf.toString('utf8'));
  if (name.endsWith('.tcx')) return parseTcx(buf.toString('utf8').trimStart());
  if (name.endsWith('.fit')) return parseFit(buf);
  return EMPTY;
}

const SPORT = {
  run: 'r', 'trail run': 'r', trailrun: 'r',
  ride: 'b', 'mountain bike ride': 'b', 'gravel ride': 'b', 'e-bike ride': 'b', mountainbikeride: 'b', gravelride: 'b', ebikeride: 'b',
  walk: 'w', hike: 'h',
};

/** Map an activity type label to the player's sport code, or null to skip it. */
export function sportCode(type) {
  return SPORT[String(type).trim().toLowerCase()] ?? null;
}

/**
 * Load every activity in an export folder.
 * With activities.csv (a Strava export), names, types and dates come from it.
 * Without it, every GPX/TCX/FIT file found is loaded as a walk.
 * Files are read `concurrency` at a time; the result keeps the export's order.
 * Each activity is { id, name, k, start, t, pts } with `pts` packed as in readTrack.
 */
export async function loadExport(dir, { onProgress, concurrency = 8 } = {}) {
  const entries = await listEntries(dir);
  const out = new Array(entries.length);
  let next = 0, done = 0;
  const worker = async () => {
    while (next < entries.length) {
      const i = next++;
      out[i] = await loadEntry(entries[i]);
      onProgress?.(++done, entries.length);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, entries.length)) }, worker));
  return out.filter(Boolean);
}

/** One export entry to an activity, or null if it isn't a sport we draw or has no usable track. */
async function loadEntry(e) {
  const k = sportCode(e.type);
  if (!k) return null;
  let tr;
  try { tr = await readTrack(e.file); } catch { return null; }
  if (tr.pts.length < 4) return null; // fewer than two points
  const start = tr.t0 ?? (Date.parse(e.date) || 0);
  const trackSeconds = tr.t0 != null && tr.t1 != null ? (tr.t1 - tr.t0) / 1000 : 0;
  return {
    id: e.id, name: e.name, k,
    start: start ? new Date(start).toISOString() : '',
    t: Math.round(e.movingTime || trackSeconds || 1200),
    pts: tr.pts,
  };
}

/** The activities to load: rows of activities.csv if there is one, else every track file in the folder. */
async function listEntries(dir) {
  const info = await stat(dir).catch(() => null);
  if (!info?.isDirectory()) throw new Error(`Can't find the export folder ${dir}. Unzip your Strava archive and pass the folder it made.`);
  const text = await readFile(path.join(dir, 'activities.csv'), 'utf8').catch(() => null);
  if (text !== null) {
    const rows = parseCsv(text);
    const head = rows[0] ?? [];
    const col = name => head.indexOf(name);
    const c = {
      id: col('Activity ID'), date: col('Activity Date'), name: col('Activity Name'), type: col('Activity Type'),
      moving: col('Moving Time'), elapsed: col('Elapsed Time'), file: col('Filename'),
    };
    // a CSV without a Filename column can't point at the tracks: scan the folder instead
    if (c.file >= 0) {
      return rows.slice(1).map(r => ({
        id: r[c.id], name: r[c.name] || '', type: r[c.type] || '', date: r[c.date] || '',
        movingTime: Number(r[c.moving]) || Number(r[c.elapsed]) || 0,
        file: r[c.file] ? path.join(dir, r[c.file]) : null,
      })).filter(e => e.file);
    }
  }
  const files = await listTrackFiles(dir);
  return files.map((file, i) => ({ id: String(i), name: path.basename(file), type: 'Walk', date: '', movingTime: 0, file }));
}

async function listTrackFiles(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    if (/\.(gpx|tcx|fit)(\.gz)?$/i.test(entry.name)) out.push(path.join(entry.parentPath ?? entry.path, entry.name));
  }
  return out.sort();
}
