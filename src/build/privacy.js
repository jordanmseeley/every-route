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
  return { center: [lat, lng], radius };
}

/**
 * Remove every point inside any zone. A track that passes through a zone is
 * split into separate segments, so no line is ever drawn across the zone.
 * Returns an array of segments (each an array of points); segments shorter
 * than 2 points are dropped.
 */
export function applyZones(pts, zones) {
  if (!zones.length) return [pts];
  const segments = [];
  let current = [];
  for (const p of pts) {
    const hidden = zones.some(z => haversine(p, z.center) <= z.radius);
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
