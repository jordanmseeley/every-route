// Generates synthetic demo data: invented routes on an invented street grid,
// so the public demo shows no real person's movements. Deterministic (seeded),
// so the demo only changes when this script changes.
import { writeFile, readFile } from 'node:fs/promises';
import { buildScenes } from '../src/build/scenes.js';
import { inlineData } from '../src/build/html.js';
import { packPoints } from '../src/build/geo.js';

let seed = 20261205;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const pick = arr => arr[Math.floor(rand() * arr.length)];

const M_LAT = 1 / 111320;
const block = 110; // metres between streets

/** A random walk on a street grid that starts and ends at home. */
function gridLoop(home, steps, blockM = block) {
  const mLng = 1 / (111320 * Math.cos(home[0] * Math.PI / 180));
  let x = 0, y = 0;
  const path = [[0, 0]];
  let dir = pick([[1, 0], [-1, 0], [0, 1], [0, -1]]);
  for (let i = 0; i < steps; i++) {
    if (rand() < 0.35) dir = pick([[1, 0], [-1, 0], [0, 1], [0, -1]].filter(d => d[0] !== -dir[0] || d[1] !== -dir[1]));
    x += dir[0]; y += dir[1];
    path.push([x, y]);
  }
  // walk home along the grid
  while (x !== 0) { x -= Math.sign(x); path.push([x, y]); }
  while (y !== 0) { y -= Math.sign(y); path.push([x, y]); }
  // interpolate so each block has a few points with a little GPS jitter
  const pts = [];
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1], [bx, by] = path[i];
    for (let f = 0; f < 1; f += 0.25) {
      const jx = (rand() - 0.5) * 4, jy = (rand() - 0.5) * 4;
      pts.push([home[0] + ((ay + (by - ay) * f) * blockM + jy) * M_LAT, home[1] + ((ax + (bx - ax) * f) * blockM + jx) * mLng]);
    }
  }
  pts.push(home);
  return pts;
}

/** An out-and-back along a winding "river trail" for rides. */
function trailRide(home, km) {
  const mLng = 1 / (111320 * Math.cos(home[0] * Math.PI / 180));
  const out = [];
  for (let d = 0; d <= km * 500; d += 40) {
    const wiggle = Math.sin(d / 900) * 600 + Math.sin(d / 230) * 60;
    out.push([home[0] + (d * 0.6 + wiggle) * M_LAT, home[1] + (d * 0.8 - wiggle * 0.5) * mLng]);
  }
  return out.concat(out.slice().reverse());
}

function activity(k, pts, year, minutes) {
  return { k, pts: packPoints(pts), t: Math.round(minutes * 60), start: `${year}-06-01T08:00:00Z` };
}

const home = [45.5231, -122.6765]; // a demo neighbourhood
const acts = [];
for (let i = 0; i < 260; i++) acts.push(activity(pick(['w', 'w', 'h']), gridLoop(home, 10 + Math.floor(rand() * 18)), 2021 + (i % 6), 25 + rand() * 30));
for (let i = 0; i < 70; i++) acts.push(activity('r', gridLoop(home, 30 + Math.floor(rand() * 30), block * 1.4), 2022 + (i % 5), 30 + rand() * 25));
for (let i = 0; i < 40; i++) acts.push(activity('b', trailRide(home, 15 + rand() * 25), 2021 + (i % 6), 60 + rand() * 60));
const trips = [[47.6062, -122.3321], [37.7749, -122.4194], [40.7128, -74.006], [38.7223, -9.1393]];
trips.forEach((c, j) => {
  for (let i = 0; i < 4 + j * 3; i++) acts.push(activity(pick(['w', 'r']), gridLoop(c, 12 + Math.floor(rand() * 20)), 2024, 30));
});

const names = ['Demo neighbourhood', 'Seattle, United States', 'San Francisco, United States', 'New York City, United States', 'Lisbon, Portugal'];
const anchors = [home, ...trips];
const nameOf = async ([lat, lng]) => {
  let best = 0;
  anchors.forEach((a, i) => { if (Math.hypot(a[0] - lat, a[1] - lng) < Math.hypot(anchors[best][0] - lat, anchors[best][1] - lng)) best = i; });
  return names[best];
};

// An invented street grid under each place, on the same 110 m blocks the walks follow. It uses no random
// numbers, so the routes above don't change. (Rides follow a made-up trail, so they leave the grid.)
const gridStreets = async boxes => {
  const lines = [];
  for (const b of boxes) {
    const mid = [(b.s + b.n) / 2, (b.w + b.e) / 2];
    const a = anchors.reduce((best, c) => Math.hypot(c[0] - mid[0], c[1] - mid[1]) < Math.hypot(best[0] - mid[0], best[1] - mid[1]) ? c : best);
    const dLat = block * M_LAT, dLng = block / (111320 * Math.cos(a[0] * Math.PI / 180));
    // every fifth street (about 550 m) is a main road, so zoomed-out views show a sparser map
    const add = (line, i) => { line.cls = i % 5 === 0 ? 'tertiary' : 'residential'; lines.push(line); };
    const i0 = Math.ceil((b.s - a[0]) / dLat), j0 = Math.ceil((b.w - a[1]) / dLng);
    for (let i = i0; a[0] + i * dLat <= b.n; i++) add([[a[0] + i * dLat, b.w], [a[0] + i * dLat, b.e]], i);
    for (let j = j0; a[1] + j * dLng <= b.e; j++) add([[b.s, a[1] + j * dLng], [b.n, a[1] + j * dLng]], j);
  }
  return lines;
};

const scenes = await buildScenes(acts, { nameOf, streets: gridStreets });
const template = await readFile(new URL('../src/player/player.html', import.meta.url), 'utf8');
await writeFile(new URL('../demo/index.html', import.meta.url), inlineData(template, scenes));
console.log(`demo/index.html: ${scenes.length} places, ${acts.length} synthetic activities`);
