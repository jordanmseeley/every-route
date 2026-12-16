import { haversine } from './geo.js';

/**
 * Parse a privacy zone from "lat,lng" or "lat,lng,radiusMetres".
 * The default radius is 500 m.
 */
export function parseZone(spec) {
  const parts = String(spec).split(',').map(Number);
  if (parts.length < 2 || parts.some(Number.isNaN)) {
    throw new Error(`Invalid privacy zone "${spec}". Use lat,lng or lat,lng,radiusMetres`);
  }
  const [lat, lng, radius = 500] = parts;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180 || !(radius > 0)) {
    throw new Error(`Invalid privacy zone "${spec}". Latitude is -90 to 90, longitude -180 to 180 (in that order), radius above 0`);
  }
  return { center: [lat, lng], radius };
}

/** Extra random radius (metres) added per activity, so cut ends don't trace a ring. */
const EDGE_JITTER = 250;

/**
 * Blur a zone once per build: move its centre by up to 25% of the radius and
 * grow the radius by the same distance, so the original circle stays fully hidden
 * but the zone's centre is no longer the centre of the cut ends.
 */
export function fuzzZone(zone, rand = Math.random) {
  const d = rand() * 0.25 * zone.radius;
  const angle = rand() * 2 * Math.PI;
  const [lat, lng] = zone.center;
  const dLat = (d * Math.cos(angle)) / 111320;
  const dLng = (d * Math.sin(angle)) / (111320 * Math.max(0.01, Math.cos(lat * Math.PI / 180)));
  return { center: [lat + dLat, lng + dLng], radius: zone.radius + d };
}

/**
 * Find places where many activities start or end (home, work). Each activity's
 * `pts` is packed (see geo.js packPoints). Start and end
 * points within `radius` metres are grouped greedily; groups with at least
 * `minCount` points and `minShare` of all endpoints are returned as zone
 * centres (median point), biggest first, at most `max`. Each result is
 * `{ center, radius }`, where `radius` reaches 50 m past the group's farthest
 * point from the median, so a zone that size hides the whole group.
 */
export function findFrequentEndpoints(activities, { radius = 300, minCount = 5, minShare = 0.1, max = 3 } = {}) {
  const groups = [];
  let total = 0;
  for (const a of activities) {
    const n = a.pts?.length ?? 0; // packed: [lat, lng, lat, lng, ...]
    if (n < 2) continue;
    for (const p of [[a.pts[0], a.pts[1]], [a.pts[n - 2], a.pts[n - 1]]]) {
      total++;
      const g = groups.find(g => haversine(g.anchor, p) <= radius);
      if (g) g.pts.push(p); else groups.push({ anchor: p, pts: [p] });
    }
  }
  const median = (arr) => arr.slice().sort((x, y) => x - y)[Math.floor(arr.length / 2)];
  return groups
    .filter(g => g.pts.length >= minCount && g.pts.length / total >= minShare)
    .sort((a, b) => b.pts.length - a.pts.length)
    .slice(0, max)
    .map(g => {
      const center = [median(g.pts.map(p => p[0])), median(g.pts.map(p => p[1]))];
      const far = Math.max(...g.pts.map(p => haversine(center, p)));
      return { center, radius: far + 50 };
    });
}

/**
 * Remove every point inside any zone. A track that passes through a zone is
 * split into separate segments, so no line is ever drawn across the zone.
 * Each call (one activity) widens every zone by a random 0-250 m, so cut ends
 * land at different distances. Returns an array of segments; segments shorter
 * than 2 points are dropped.
 */
export function applyZones(pts, zones, rand = Math.random) {
  if (!zones.length) return [pts];
  const effective = zones.map(z => ({ center: z.center, radius: z.radius + rand() * EDGE_JITTER }));
  const segments = [];
  let current = [];
  for (const p of pts) {
    const hidden = effective.some(z => haversine(p, z.center) <= z.radius);
    if (hidden) {
      if (current.length > 1) segments.push(current);
      current = [];
    } else {
      current.push(p);
    }
  }
  if (current.length > 1) segments.push(current);
  return segments;
}
