import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readStreets, clipStreets, placeBox, isMajor, HIGHWAYS } from '../src/build/streets.js';
import { buildScenes } from '../src/build/scenes.js';
import { decode } from '../src/build/polyline.js';
import { haversine, packPoints } from '../src/build/geo.js';
import { makePbf, street } from './osm-fixture.js';

// Invented streets around 45.00, -122.00.
const nodes = [
  ...street(1, [45.0, -122.01], [45.0, -121.99], 21),        // way 100, residential, east-west
  ...street(101, [45.01, -122.01], [45.01, -121.99], 21),    // way 101, primary
  ...street(201, [44.995, -122.0], [45.005, -122.0], 21),    // way 102, footway: not drawn
  ...street(301, [44.99, -122.005], [44.99, -121.995], 11),  // way 103, service: not drawn
  ...street(401, [46.5, -120.0], [46.5, -119.99], 11),       // way 104, residential, far away
];
const ways = [
  { id: 100, highway: 'residential', refs: nodes.slice(0, 21).map(n => n.id) },
  { id: 101, highway: 'primary', refs: nodes.slice(21, 42).map(n => n.id) },
  { id: 102, highway: 'footway', refs: nodes.slice(42, 63).map(n => n.id) },
  { id: 103, highway: 'service', refs: nodes.slice(63, 74).map(n => n.id) },
  { id: 104, highway: 'residential', refs: nodes.slice(74).map(n => n.id) },
];
const box = { s: 44.98, n: 45.02, w: -122.02, e: -121.98 };

async function fixtureFile(opts) {
  const dir = await mkdtemp(path.join(tmpdir(), 'every-route-osm-'));
  const file = path.join(dir, 'fixture.osm.pbf');
  await writeFile(file, makePbf(nodes, ways, opts));
  return file;
}

test('reader keeps residential-and-up roads inside the box and nothing else', async () => {
  for (const compress of [true, false]) {
    const lines = await readStreets(await fixtureFile({ compress }), [box]);
    assert.equal(lines.length, 2);
    const lats = lines.map(l => l[0][0]).sort();
    assert.ok(Math.abs(lats[0] - 45.0) < 1e-6 && Math.abs(lats[1] - 45.01) < 1e-6);
    assert.equal(lines[0].length, 21);
  }
});

test('reader holds coordinates only for nodes that street ways use', async () => {
  // 21 nodes of building-like clutter inside the box, referenced by no way, plus the footway and service nodes
  const clutter = street(9001, [45.002, -122.008], [45.002, -121.992], 21);
  const file = path.join(await mkdtemp(path.join(tmpdir(), 'every-route-osm-')), 'clutter.osm.pbf');
  const sorted = [...nodes, ...clutter].sort((a, b) => a.id - b.id);
  await writeFile(file, makePbf(sorted, ways));
  const stats = {};
  const lines = await readStreets(file, [box], stats);
  assert.equal(lines.length, 2);
  assert.equal(stats.wayNodes, 21 + 21 + 11, 'only residential, primary and the far street are collected');
  assert.equal(stats.held, 42, 'only street nodes inside the box are kept, not the 21 clutter, footway or service nodes');
});

test('buildScenes splits streets into major roads and minor ones', async () => {
  const acts = [0, 1, 2, 3].map(i => act(45.001 + i * 0.0005, -122.002, i));
  const major = Object.assign([[45.005, -122.01], [45.005, -121.99]], { cls: 'tertiary' });
  const minor = Object.assign([[45.006, -122.01], [45.006, -121.99]], { cls: 'residential' });
  const [scene] = await buildScenes(acts, { rand: () => 0.5, streets: async () => [major, minor] });
  assert.equal(scene.streets.length, 1);
  assert.equal(scene.streetsMinor.length, 1);
  assert.ok(isMajor('secondary_link') && isMajor('tertiary') && !isMajor('residential') && !isMajor('unclassified'));
});

test('highway filter lists residential up and excludes footways and service roads', () => {
  for (const h of ['motorway', 'primary_link', 'residential', 'unclassified']) assert.ok(HIGHWAYS.has(h));
  for (const h of ['footway', 'path', 'service', 'track', 'cycleway']) assert.ok(!HIGHWAYS.has(h));
});

test('reader breaks a street where it leaves the box', async () => {
  const narrow = { s: 44.98, n: 45.02, w: -122.004, e: -121.996 };
  const lines = await readStreets(await fixtureFile(), [narrow]);
  assert.equal(lines.length, 2);
  for (const l of lines) for (const p of l) assert.ok(p[1] >= narrow.w && p[1] <= narrow.e);
});

test('reader rejects a file that is not a PBF', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'every-route-osm-'));
  const file = path.join(dir, 'bad.osm.pbf');
  await writeFile(file, Buffer.from('this is not an osm file at all'));
  await assert.rejects(readStreets(file, [box]), /valid \.osm\.pbf|unsupported/);
});

test('clipStreets keeps only what is inside the frame box', () => {
  const lines = [[[45.0, -122.05], [45.0, -121.95]]]; // runs far past the box on both sides
  const [pl] = clipStreets(lines, box, [], 12);
  const pts = decode(pl);
  for (const p of pts) assert.ok(p[1] >= box.w - 1e-5 && p[1] <= box.e + 1e-5);
  assert.ok(Math.abs(pts[0][1] - box.w) < 0.001 && Math.abs(pts.at(-1)[1] - box.e) < 0.001);
});

test('clipStreets ignores streets that never reach the box, and still clips ones that cross it', () => {
  const far = [[46.0, -122.01], [46.0, -121.99]]; // another place's street, 110 km north
  const across = [[44.9, -122.0], [45.1, -122.0]]; // its two nodes are both outside the box, but it crosses it
  assert.deepEqual(clipStreets([far], box, [], 12), []);
  const [pl] = clipStreets([across], box, [], 12);
  for (const p of decode(pl)) assert.ok(p[0] >= box.s - 1e-5 && p[0] <= box.n + 1e-5);
});

test('clipStreets drops streets inside a privacy zone, even long straight ones', () => {
  const center = [45.0, -122.0];
  const zone = { center, radius: 300 };
  // two nodes 2 km apart, so only densifying lets the zone cut the middle
  const polylines = clipStreets([[[45.0, -122.01], [45.0, -121.99]]], box, [zone], 12);
  assert.equal(polylines.length, 2);
  for (const pl of polylines) for (const p of decode(pl)) assert.ok(haversine(p, center) > 300 + 250 - 1);
});

test('placeBox covers the tracks, is at least 16:9 wide and keeps a margin', () => {
  const seg = Array.from({ length: 100 }, (_, i) => [45 + i * 0.0002, -122 + i * 0.00005]);
  const b = placeBox([seg]);
  assert.ok(b.s < 45 && b.n > 45.0198 && b.w < -122 && b.e > -121.995);
  const w = haversine([b.s, b.w], [b.s, b.e]), h = haversine([b.s, b.w], [b.n, b.w]);
  assert.ok(w / h >= 1.7, `aspect ${w / h}`);
});

const act = (lat, lng, i) => ({
  k: 'r', t: 1800, start: `2025-05-0${1 + (i % 2)}T08:00:00Z`,
  pts: packPoints(Array.from({ length: 30 }, (_, j) => [lat + j * 0.0004, lng + (j % 2) * 0.0002])),
});

test('buildScenes adds streets only when asked, and leaves the rest unchanged', async () => {
  const acts = [0, 1, 2, 3].map(i => act(45.001 + i * 0.0005, -122.002, i));
  const rand = () => 0.5;
  const plain = await buildScenes(acts, { rand });
  const calls = [];
  const withStreets = await buildScenes(acts, {
    rand,
    streets: async boxes => { calls.push(boxes); return [[[45.005, -122.01], [45.005, -121.99]]]; },
  });
  assert.equal(plain[0].streets, undefined);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].length, 1);
  assert.ok(withStreets[0].streets.length >= 1);
  const { streets, ...rest } = withStreets[0];
  assert.deepEqual(rest, plain[0]);
});

test('buildScenes cuts streets out of privacy zones', async () => {
  const acts = [0, 1, 2, 3].map(i => act(45.01 + i * 0.0005, -122.002, i));
  const zone = { center: [45.018, -122.0], radius: 200 };
  const scenes = await buildScenes(acts, {
    zones: [zone], rand: () => 0.5,
    streets: async () => [[[45.018, -122.02], [45.018, -121.98]]],
  });
  assert.ok(scenes[0].streets.length >= 2);
  for (const pl of scenes[0].streets) for (const p of decode(pl)) assert.ok(haversine(p, zone.center) > 200);
});
