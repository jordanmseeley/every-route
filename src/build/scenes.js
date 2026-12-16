import { haversine, simplify, trackLength, unpackPoints } from './geo.js';
import { encode } from './polyline.js';
import { applyZones } from './privacy.js';
import { placeBox, clipStreets, isMajor } from './streets.js';

/**
 * Group activities into places by where they start. Greedy: each activity joins
 * the first place whose first start point is within radiusKm, else starts a new
 * place. Places are returned largest first.
 */
export function clusterByStart(activities, radiusKm = 45) {
  const places = [];
  const sorted = [...activities].sort((a, b) => a.start.localeCompare(b.start));
  for (const a of sorted) {
    const p0 = a.segments[0][0];
    let place = places.find(pl => haversine(pl.anchor, p0) / 1000 < radiusKm);
    if (!place) { place = { anchor: p0, acts: [] }; places.push(place); }
    place.acts.push(a);
  }
  return places.sort((a, b) => b.acts.length - a.acts.length);
}

/** Median start point of a place, used to name it. */
export function centerOf(place) {
  const lats = place.acts.map(a => a.segments[0][0][0]).sort((x, y) => x - y);
  const lngs = place.acts.map(a => a.segments[0][0][1]).sort((x, y) => x - y);
  const mid = Math.floor(lats.length / 2);
  return [lats[mid], lngs[mid]];
}

/**
 * Turn raw activities ({ k, t, start, pts }, with `pts` packed as in geo.js packPoints)
 * into the player's scene format (documented in docs/ARCHITECTURE.md, "Scene data"):
 *   [{ title, n, y0, y1, km, acts: [[sportCode, movingSeconds, polyline | polyline[]], ...], streets?: polyline[], streetsMinor?: polyline[] }]
 * `streets`, if given, is an async function: it gets one box per place and returns street lines
 * ([lat, lng] points). They are clipped and zone-cut here, after the tracks, with a looser tolerance.
 * Privacy zones are applied before anything else, so hidden points never reach the output.
 */
export async function buildScenes(activities, { zones = [], tolerance = 6, minPerPlace = 3, nameOf, streets, rand = Math.random } = {}) {
  const prepared = [];
  for (const { pts, ...a } of activities) {
    // unpack one activity at a time and keep only the simplified segments, so memory stays near the packed size
    const segments = applyZones(unpackPoints(pts), zones, rand).map(s => simplify(s, tolerance)).filter(s => s.length > 1);
    if (!segments.length) continue;
    prepared.push({ ...a, segments, km: segments.reduce((d, s) => d + trackLength(s), 0) / 1000 });
  }

  const places = clusterByStart(prepared).filter(p => p.acts.length >= minPerPlace);
  const scenes = [];
  for (const place of places) {
    const years = place.acts.map(a => a.start.slice(0, 4)).filter(Boolean).sort();
    scenes.push({
      title: nameOf ? await nameOf(centerOf(place)) : `Place ${scenes.length + 1}`,
      n: place.acts.length,
      y0: years[0] ?? '',
      y1: years[years.length - 1] ?? '',
      km: Math.round(place.acts.reduce((d, a) => d + a.km, 0)),
      acts: place.acts.map(a => [a.k, a.t, a.segments.length === 1 ? encode(a.segments[0]) : a.segments.map(encode)]),
    });
  }
  if (streets && scenes.length) {
    const boxes = places.map(p => placeBox(p.acts.flatMap(a => a.segments)));
    const lines = await streets(boxes);
    scenes.forEach((scene, i) => {
      // two tiers: major roads draw at every zoom, minor ones only on close views (the player decides)
      const major = clipStreets(lines.filter(l => isMajor(l.cls)), boxes[i], zones, tolerance * 2);
      const minor = clipStreets(lines.filter(l => !isMajor(l.cls)), boxes[i], zones, tolerance * 2);
      if (major.length) scene.streets = major;
      if (minor.length) scene.streetsMinor = minor;
    });
  }
  return scenes;
}
