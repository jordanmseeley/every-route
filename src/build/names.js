// Name a place after the best-known city near it, with a state or country.
import { createRequire } from 'node:module';
import { haversine } from './geo.js';

const RADIUS_KM = 30;
const countries = new Intl.DisplayNames(['en'], { type: 'region' });

/** Load the offline city list (GeoNames, towns of 1,000+ people). */
export function loadCities() {
  return createRequire(import.meta.url)('all-the-cities');
}

const cityPoint = c => [c.loc.coordinates[1], c.loc.coordinates[0]];

/** "Portland, OR" in the US, "London, United Kingdom" elsewhere. */
function label(c) {
  if (c.country === 'US' && c.adminCode) return `${c.name}, ${c.adminCode}`;
  return `${c.name}, ${countries.of(c.country) ?? c.country}`;
}

/**
 * Pick the city to name [lat, lng] after. Within 30 km the score is
 * population / (km + 5)^2, so a big city a bit farther away beats a small town
 * next door. With nothing in range, use the nearest city overall.
 */
export function placeName(point, cities) {
  let best = null, bestScore = -1, nearest = null, nearestKm = Infinity;
  for (const c of cities) {
    const km = haversine(point, cityPoint(c)) / 1000;
    if (km < nearestKm) { nearestKm = km; nearest = c; }
    if (km > RADIUS_KM) continue;
    const score = c.population / (km + 5) ** 2;
    if (score > bestScore) { bestScore = score; best = c; }
  }
  const c = best ?? nearest;
  return c ? label(c) : `${point[0].toFixed(2)}, ${point[1].toFixed(2)}`;
}
