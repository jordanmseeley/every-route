import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encode, decode } from '../src/build/polyline.js';
import { haversine, simplify, trackLength, packPoints, unpackPoints } from '../src/build/geo.js';
import { applyZones, parseZone, fuzzZone, findFrequentEndpoints } from '../src/build/privacy.js';
import { parseCsv, parseGpx, parseTcx, sportCode, loadExport } from '../src/build/parse.js';
import { buildScenes, clusterByStart } from '../src/build/scenes.js';
import { inlineData } from '../src/build/html.js';

const line = (from, to, n) => Array.from({ length: n }, (_, i) => [
  from[0] + (to[0] - from[0]) * i / (n - 1),
  from[1] + (to[1] - from[1]) * i / (n - 1),
]);

test('polyline round-trips at 1e-5 precision', () => {
  const pts = [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453], [-33.86785, 151.20732]];
  const back = decode(encode(pts));
  back.forEach((p, i) => {
    assert.ok(Math.abs(p[0] - pts[i][0]) < 1e-5);
    assert.ok(Math.abs(p[1] - pts[i][1]) < 1e-5);
  });
});

test('polyline matches the reference encoding', () => {
  // Example from Google's polyline algorithm documentation
  assert.equal(encode([[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]), '_p~iF~ps|U_ulLnnqC_mqNvxq`@');
});

test('haversine is about 111 km per degree of latitude', () => {
  const d = haversine([0, 0], [1, 0]);
  assert.ok(d > 110_000 && d < 112_000, `got ${d}`);
});

test('simplify drops collinear points but keeps corners', () => {
  const pts = [...line([45, -122], [45.01, -122], 50), ...line([45.01, -122], [45.01, -121.99], 50).slice(1)];
  const s = simplify(pts, 5);
  assert.equal(s.length, 3);
  assert.deepEqual(s[1], [45.01, -122]);
  assert.ok(Math.abs(trackLength(s) - trackLength(pts)) < 1);
});

test('privacy zone removes points inside the radius and splits the track', () => {
  const pts = line([45, -122.01], [45, -121.99], 101); // about 1.6 km, crosses the centre
  const zone = parseZone('45,-122,300');
  const segs = applyZones(pts, [zone]);
  assert.equal(segs.length, 2);
  for (const seg of segs) for (const p of seg) assert.ok(haversine(p, zone.center) > 300);
});

test('privacy zone hides a track that starts and ends at home', () => {
  const pts = line([45, -122], [45.003, -122], 20); // about 330 m, all inside a 500 m zone
  assert.deepEqual(applyZones(pts, [parseZone('45,-122')]), []);
});

test('parseZone rejects bad input', () => {
  assert.throws(() => parseZone('home'));
  assert.throws(() => parseZone('145,-122'), /Latitude is -90 to 90/); // out of range
  assert.throws(() => parseZone('45,-122,0'));
  assert.throws(() => parseZone('45,-122,-50'));
  assert.deepEqual(parseZone('1,2'), { center: [1, 2], radius: 500 });
  assert.deepEqual(parseZone('45.5, -122.6, 800'), { center: [45.5, -122.6], radius: 800 });
});

test('packPoints and unpackPoints round-trip exactly', () => {
  const pairs = [[45.123456789, -122.987654321], [-33.86785, 151.20732]];
  const flat = packPoints(pairs);
  assert.ok(flat instanceof Float64Array);
  assert.deepEqual([...flat], [45.123456789, -122.987654321, -33.86785, 151.20732]);
  assert.deepEqual(unpackPoints(flat), pairs);
  assert.throws(() => unpackPoints(pairs), /packed points/);
});

test('parseCsv handles quotes, commas and newlines in fields', () => {
  const rows = parseCsv('a,b,c\n1,"x, y","say ""hi"""\n2,"multi\nline",z\n');
  assert.deepEqual(rows, [['a', 'b', 'c'], ['1', 'x, y', 'say "hi"'], ['2', 'multi\nline', 'z']]);
});

test('parseGpx reads track points and the first and last times', () => {
  const gpx = `<gpx><trk><trkseg>
    <trkpt lat="45.1" lon="-122.1"><ele>10</ele><time>2026-01-01T00:00:00Z</time></trkpt>
    <trkpt lat="45.15" lon="-122.15"><time>2026-01-01T00:30:00Z</time></trkpt>
    <trkpt lat="45.2" lon="-122.2"/>
  </trkseg></trk></gpx>`;
  const tr = parseGpx(gpx);
  assert.deepEqual(unpackPoints(tr.pts), [[45.1, -122.1], [45.15, -122.15], [45.2, -122.2]]);
  assert.equal(tr.t0, Date.parse('2026-01-01T00:00:00Z'));
  assert.equal(tr.t1, Date.parse('2026-01-01T00:30:00Z')); // the last point with a time
  assert.deepEqual([parseGpx('<gpx/>').t0, parseGpx('<gpx/>').t1], [null, null]);
});

test('parseGpx keeps the point after a self-closing one, and reads single-quoted or reordered attributes', () => {
  const gpx = `<trkpt lat="45.1" lon="-122.1"/><trkpt lon='-122.2' lat='45.2'><time>2026-01-01T00:00:00Z</time></trkpt>`;
  const tr = parseGpx(gpx);
  assert.deepEqual(unpackPoints(tr.pts), [[45.1, -122.1], [45.2, -122.2]]);
  assert.equal(tr.t0, Date.parse('2026-01-01T00:00:00Z'));
});

test('parseTcx reads track points', () => {
  const tcx = `<Trackpoint><Time>2026-01-01T00:00:00Z</Time><Position><LatitudeDegrees>45.1</LatitudeDegrees><LongitudeDegrees>-122.1</LongitudeDegrees></Position></Trackpoint>`;
  const tr = parseTcx(tcx);
  assert.deepEqual(unpackPoints(tr.pts), [[45.1, -122.1]]);
  assert.equal(tr.t0, Date.parse('2026-01-01T00:00:00Z'));
});

test('loadExport explains a missing folder', async () => {
  await assert.rejects(loadExport('/definitely/not/here'), /Can't find the export folder/);
});

test('loadExport scans the folder when activities.csv has no Filename column, keeping file order', async () => {
  const { mkdtemp, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const dir = await mkdtemp(path.join(tmpdir(), 'every-route-'));
  await writeFile(path.join(dir, 'activities.csv'), 'Activity ID,Activity Type\n1,Run\n');
  for (const name of ['b', 'a', 'c']) {
    await writeFile(path.join(dir, `${name}.gpx`), `<trkpt lat="45" lon="-122"/><trkpt lat="45.001" lon="-122"/>`);
  }
  const acts = await loadExport(dir, { concurrency: 2 });
  assert.deepEqual(acts.map(a => a.name), ['a.gpx', 'b.gpx', 'c.gpx']);
  assert.ok(acts.every(a => a.k === 'w' && a.pts.length === 4));
});

test('sportCode maps Strava activity types and skips the rest', () => {
  assert.equal(sportCode('Run'), 'r');
  assert.equal(sportCode('Mountain Bike Ride'), 'b');
  assert.equal(sportCode('Hike'), 'h');
  assert.equal(sportCode('Weight Training'), null);
});

test('clusterByStart groups nearby starts and sorts places by size', () => {
  const act = (lat, lng) => ({ start: '2026-01-01', segments: [[[lat, lng], [lat + 0.001, lng]]] });
  const places = clusterByStart([act(45, -122), act(40.7, -74), act(45.01, -122.01), act(45.02, -122)]);
  assert.equal(places.length, 2);
  assert.equal(places[0].acts.length, 3);
});

test('buildScenes applies privacy zones before encoding', async () => {
  const home = [45, -122];
  const acts = Array.from({ length: 4 }, (_, i) => ({
    k: 'w', t: 600, start: `202${i}-01-01T00:00:00Z`,
    pts: packPoints(line(home, [45.02, -122 + i * 0.001], 60)),
  }));
  const scenes = await buildScenes(acts, { zones: [parseZone('45,-122,400')], nameOf: async () => 'Test' });
  assert.equal(scenes.length, 1);
  assert.equal(scenes[0].n, 4);
  for (const [, , pl] of scenes[0].acts) {
    for (const p of decode(Array.isArray(pl) ? pl[0] : pl)) assert.ok(haversine(p, home) > 390);
  }
});

test('inlineData escapes "<" so data cannot close the script tag', () => {
  const html = inlineData('<body><!--DATA--></body>', [{ title: '</script><b>x' }]);
  assert.ok(!html.includes('</script><b>'));
  assert.ok(html.includes('\\u003c/script'));
});

// small seeded generator so the fuzzing tests are repeatable
const seeded = (seed) => () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;

test('fuzzed zones still hide the whole original circle', () => {
  const rand = seeded(7);
  const orig = parseZone('45,-122,400');
  for (let t = 0; t < 50; t++) {
    const zone = fuzzZone(orig, rand);
    const angle = (t / 50) * 2 * Math.PI;
    const pts = line(orig.center, [45 + 0.02 * Math.cos(angle), -122 + 0.02 * Math.sin(angle)], 200);
    for (const seg of applyZones(pts, [zone], rand)) {
      for (const p of seg) assert.ok(haversine(p, orig.center) > orig.radius);
    }
  }
});

test('cut ends spread over distance instead of tracing a ring', () => {
  const rand = seeded(11);
  const orig = parseZone('45,-122,400');
  const dists = [];
  for (let t = 0; t < 50; t++) {
    const zone = fuzzZone(orig, rand);
    const angle = (t / 50) * 2 * Math.PI;
    const pts = line(orig.center, [45 + 0.02 * Math.cos(angle), -122 + 0.03 * Math.sin(angle)], 400);
    const [seg] = applyZones(pts, [zone], rand);
    dists.push(haversine(seg[0], orig.center));
  }
  assert.ok(Math.max(...dists) - Math.min(...dists) >= 150, `spread ${Math.max(...dists) - Math.min(...dists)}`);
});

test('findFrequentEndpoints finds a clustered start but not scattered ones', () => {
  const act = (a, b) => ({ pts: packPoints([a, b]) });
  const home = [45, -122];
  const clustered = Array.from({ length: 6 }, (_, i) => act([home[0] + i * 0.0002, home[1]], [45.1 + i * 0.02, -121.5 + i * 0.03]));
  const found = findFrequentEndpoints(clustered);
  assert.equal(found.length, 1);
  assert.ok(haversine(found[0].center, home) < 300);

  const scattered = Array.from({ length: 12 }, (_, i) => act([40 + i * 0.1, -100 + i * 0.1], [41 + i * 0.1, -99 + i * 0.1]));
  assert.deepEqual(findFrequentEndpoints(scattered), []);
});

test('auto zone radius covers a group spread up to 300 m from its first point', () => {
  const m = 1 / 111320; // degrees of latitude per metre
  const home = [45, -122];
  // The first point is the anchor; the rest are 300 m north or south of it. The
  // median lands 300 m north, so the south points are 600 m from the centre.
  const offsets = [0, 300, 300, 300, -300, -300];
  const pts = offsets.map(o => [home[0] + o * m, home[1]]);
  // Far-away other ends, spaced out so they never form a group.
  const acts = pts.map((p, i) => ({ pts: packPoints([p, [30 + i, -100 + i]]) }));
  const found = findFrequentEndpoints(acts);
  assert.equal(found.length, 1);
  assert.ok(found[0].radius > 500, `radius ${found[0].radius}`);
  const radius = Math.max(500, found[0].radius); // what the CLI uses
  for (const p of pts) assert.ok(haversine(p, found[0].center) <= radius, 'endpoint outside zone');
  // After the CLI's fuzz, every endpoint is still cut (zero jitter, the least cautious case).
  const zone = fuzzZone({ center: found[0].center, radius });
  for (const p of pts) assert.deepEqual(applyZones([p, p, p], [zone], () => 0), []);
});

test('player makes no network requests', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../src/player/player.html', import.meta.url), 'utf8');
  assert.ok(!/<link[^>]*https?:\/\//i.test(html));
  assert.ok(!/<script[^>]*src=["']?https?:/i.test(html));
  assert.ok(!/@import[^;]*https?:/i.test(html));
  assert.ok(!/url\(\s*["']?https?:/i.test(html));
});
