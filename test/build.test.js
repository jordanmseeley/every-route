import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encode, decode } from '../src/build/polyline.js';
import { haversine, simplify, trackLength } from '../src/build/geo.js';
import { applyZones, parseZone } from '../src/build/privacy.js';
import { parseCsv, parseGpx, parseTcx, sportCode } from '../src/build/parse.js';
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
  assert.deepEqual(parseZone('1,2'), { center: [1, 2], radius: 500 });
});

test('parseCsv handles quotes, commas and newlines in fields', () => {
  const rows = parseCsv('a,b,c\n1,"x, y","say ""hi"""\n2,"multi\nline",z\n');
  assert.deepEqual(rows, [['a', 'b', 'c'], ['1', 'x, y', 'say "hi"'], ['2', 'multi\nline', 'z']]);
});

test('parseGpx reads track points and times', () => {
  const gpx = `<gpx><trk><trkseg>
    <trkpt lat="45.1" lon="-122.1"><ele>10</ele><time>2026-01-01T00:00:00Z</time></trkpt>
    <trkpt lat="45.2" lon="-122.2"/>
  </trkseg></trk></gpx>`;
  const pts = parseGpx(gpx);
  assert.equal(pts.length, 2);
  assert.deepEqual([pts[0].lat, pts[0].lng, pts[0].t], [45.1, -122.1, Date.parse('2026-01-01T00:00:00Z')]);
  assert.equal(pts[1].t, null);
});

test('parseTcx reads track points', () => {
  const tcx = `<Trackpoint><Time>2026-01-01T00:00:00Z</Time><Position><LatitudeDegrees>45.1</LatitudeDegrees><LongitudeDegrees>-122.1</LongitudeDegrees></Position></Trackpoint>`;
  assert.deepEqual(parseTcx(tcx).map(p => [p.lat, p.lng]), [[45.1, -122.1]]);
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
    pts: line(home, [45.02, -122 + i * 0.001], 60),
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
