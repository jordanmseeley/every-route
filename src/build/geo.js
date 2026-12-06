// Geometry helpers. Points are [lat, lng] in degrees throughout the build step.

const R = 6371000;
const rad = Math.PI / 180;

/** Great-circle distance in metres. */
export function haversine(a, b) {
  const dLat = (b[0] - a[0]) * rad;
  const dLng = (b[1] - a[1]) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

/** Total length of a track in metres. */
export function trackLength(pts) {
  let d = 0;
  for (let i = 1; i < pts.length; i++) d += haversine(pts[i - 1], pts[i]);
  return d;
}

/**
 * Douglas-Peucker simplification with a tolerance in metres.
 * Iterative, so very long tracks don't overflow the stack.
 */
export function simplify(pts, toleranceM = 6) {
  if (pts.length < 3) return pts.slice();
  const lat0 = pts[0][0] * rad;
  const kx = R * rad * Math.cos(lat0);
  const ky = R * rad;
  const xy = pts.map(([lat, lng]) => [lng * kx, lat * ky]);
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    const [ax, ay] = xy[s];
    const [bx, by] = xy[e];
    const dx = bx - ax, dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    let best = -1, bi = -1;
    for (let i = s + 1; i < e; i++) {
      const d = Math.abs(dy * (xy[i][0] - ax) - dx * (xy[i][1] - ay)) / len;
      if (d > best) { best = d; bi = i; }
    }
    if (best > toleranceM) {
      keep[bi] = 1;
      stack.push([s, bi], [bi, e]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}
