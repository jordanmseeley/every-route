// Readers for a Strava bulk export (or any folder of GPX / TCX / FIT files).
import { readFile, readdir } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import FitParser from 'fit-file-parser';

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

/** Points from GPX text: every <trkpt lat lon> (and <rtept>), in order, with times if present. */
export function parseGpx(text) {
  const pts = [];
  const re = /<(?:trkpt|rtept)\b([^>]*)>([\s\S]*?)<\/(?:trkpt|rtept)>|<(?:trkpt|rtept)\b([^>]*)\/>/g;
  let m;
  while ((m = re.exec(text))) {
    const attrs = m[1] ?? m[3];
    const lat = Number(/lat="([^"]+)"/.exec(attrs)?.[1]);
    const lng = Number(/lon="([^"]+)"/.exec(attrs)?.[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const time = m[2] && /<time>([^<]+)<\/time>/.exec(m[2])?.[1];
    pts.push({ lat, lng, t: time ? Date.parse(time) : null });
  }
  return pts;
}

/** Points from TCX text. */
export function parseTcx(text) {
  const pts = [];
  const re = /<Trackpoint>([\s\S]*?)<\/Trackpoint>/g;
  let m;
  while ((m = re.exec(text))) {
    const lat = Number(/<LatitudeDegrees>([^<]+)</.exec(m[1])?.[1]);
    const lng = Number(/<LongitudeDegrees>([^<]+)</.exec(m[1])?.[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const time = /<Time>([^<]+)<\/Time>/.exec(m[1])?.[1];
    pts.push({ lat, lng, t: time ? Date.parse(time) : null });
  }
  return pts;
}

/** Points from a FIT buffer. */
export async function parseFit(buffer) {
  const parser = new FitParser({ force: true, mode: 'list' });
  const data = await parser.parseAsync(buffer);
  return (data.records || [])
    .filter(r => Number.isFinite(r.position_lat) && Number.isFinite(r.position_long))
    .map(r => ({ lat: r.position_lat, lng: r.position_long, t: r.timestamp ? new Date(r.timestamp).getTime() : null }));
}

/** Read one track file (gpx, tcx, fit, optionally .gz). Returns points or [] if unreadable. */
export async function readTrack(file) {
  let buf = await readFile(file);
  let name = file.toLowerCase();
  if (name.endsWith('.gz')) { buf = gunzipSync(buf); name = name.slice(0, -3); }
  if (name.endsWith('.gpx')) return parseGpx(buf.toString('utf8'));
  if (name.endsWith('.tcx')) return parseTcx(buf.toString('utf8').trimStart());
  if (name.endsWith('.fit')) return parseFit(buf);
  return [];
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
 */
export async function loadExport(dir, { onProgress } = {}) {
  const csvPath = path.join(dir, 'activities.csv');
  let entries;
  try {
    const rows = parseCsv(await readFile(csvPath, 'utf8'));
    const head = rows[0];
    const col = name => head.indexOf(name);
    const c = {
      id: col('Activity ID'), date: col('Activity Date'), name: col('Activity Name'), type: col('Activity Type'),
      moving: col('Moving Time'), elapsed: col('Elapsed Time'), file: col('Filename'),
    };
    entries = rows.slice(1).map(r => ({
      id: r[c.id], name: r[c.name] || '', type: r[c.type] || '', date: r[c.date] || '',
      movingTime: Number(r[c.moving]) || Number(r[c.elapsed]) || 0,
      file: r[c.file] ? path.join(dir, r[c.file]) : null,
    })).filter(e => e.file);
  } catch {
    const files = await listTrackFiles(dir);
    entries = files.map((file, i) => ({ id: String(i), name: path.basename(file), type: 'Walk', date: '', movingTime: 0, file }));
  }

  const activities = [];
  let done = 0;
  for (const e of entries) {
    done++;
    const k = sportCode(e.type);
    if (!k) continue;
    let pts;
    try { pts = await readTrack(e.file); } catch { pts = []; }
    onProgress?.(done, entries.length);
    if (pts.length < 2) continue;
    const times = pts.map(p => p.t).filter(Number.isFinite);
    const start = times[0] ?? (Date.parse(e.date) || 0);
    const trackSeconds = times.length > 1 ? (times[times.length - 1] - times[0]) / 1000 : 0;
    activities.push({
      id: e.id, name: e.name, k,
      start: start ? new Date(start).toISOString() : '',
      t: Math.round(e.movingTime || trackSeconds || 1200),
      pts: pts.map(p => [p.lat, p.lng]),
    });
  }
  return activities;
}

async function listTrackFiles(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    if (/\.(gpx|tcx|fit)(\.gz)?$/i.test(entry.name)) out.push(path.join(entry.parentPath ?? entry.path, entry.name));
  }
  return out.sort();
}
