import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { decode } from '../src/build/polyline.js';
import { haversine } from '../src/build/geo.js';

const run = promisify(execFile);
const cli = path.resolve('src/build/cli.js');

function gpx(lat, lng) {
  const pts = Array.from({ length: 40 }, (_, i) =>
    `<trkpt lat="${lat + i * 0.0005}" lon="${lng + (i % 2) * 0.0003}"><time>2025-05-0${1 + (i % 2)}T08:${String(i).padStart(2, '0')}:00Z</time></trkpt>`);
  return `<?xml version="1.0"?><gpx><trk><trkseg>${pts.join('')}</trkseg></trk></gpx>`;
}

test('CLI turns a Strava-style export into one HTML file, honouring privacy zones', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'every-route-'));
  await mkdir(path.join(dir, 'activities'));
  const rows = ['Activity ID,Activity Date,Activity Name,Activity Type,Elapsed Time,Moving Time,Filename'];
  for (let i = 0; i < 4; i++) {
    const file = `activities/${i}.gpx${i % 2 ? '.gz' : ''}`;
    const body = gpx(45 + i * 0.001, -122);
    await writeFile(path.join(dir, file), i % 2 ? gzipSync(body) : body);
    rows.push(`${i},"May 1, 2025, 8:00:00 AM","Run ${i}",Run,1900,1800,${file}`);
  }
  rows.push('9,"May 2, 2025, 8:00:00 AM",Lifting,Weight Training,1800,1800,');
  await writeFile(path.join(dir, 'activities.csv'), rows.join('\n'));

  const out = path.join(dir, 'out.html');
  await run('node', [cli, dir, '-o', out, '-p', '45,-122,150']);
  const html = await readFile(out, 'utf8');
  const json = JSON.parse(/<script id="routes" type="application\/json">([\s\S]*?)<\/script>/.exec(html)[1]);
  assert.equal(json.length, 1);
  assert.equal(json[0].n, 4);
  assert.equal(json[0].y0, '2025');
});

test('CLI prints help and fails without an export folder', async () => {
  await assert.rejects(run('node', [cli]), err => err.stdout.includes('Usage: every-route'));
});

test('CLI auto-hides a frequent start point', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'every-route-'));
  await mkdir(path.join(dir, 'activities'));
  const rows = ['Activity ID,Activity Date,Activity Name,Activity Type,Elapsed Time,Moving Time,Filename'];
  for (let i = 0; i < 6; i++) {
    const file = `activities/${i}.gpx`;
    await writeFile(path.join(dir, file), gpx(45 + i * 0.0002, -122));
    rows.push(`${i},"May 1, 2025, 8:00:00 AM","Run ${i}",Run,1900,1800,${file}`);
  }
  await writeFile(path.join(dir, 'activities.csv'), rows.join('\n'));

  const out = path.join(dir, 'out.html');
  const { stderr } = await run('node', [cli, dir, '-o', out]);
  assert.match(stderr, /Auto-hid \d+ frequent start\/end points/);
  const json = JSON.parse(/<script id="routes" type="application\/json">([\s\S]*?)<\/script>/.exec(await readFile(out, 'utf8'))[1]);
  for (const [, , pl] of json[0].acts) {
    for (const seg of Array.isArray(pl) ? pl : [pl]) {
      for (const p of decode(seg)) assert.ok(haversine(p, [45, -122]) > 500);
    }
  }
});

test('CLI adds streets from an .osm.pbf with --streets, and not without it', async () => {
  const { makePbf, street } = await import('./osm-fixture.js');
  const dir = await mkdtemp(path.join(tmpdir(), 'every-route-'));
  await mkdir(path.join(dir, 'activities'));
  const rows = ['Activity ID,Activity Date,Activity Name,Activity Type,Elapsed Time,Moving Time,Filename'];
  for (let i = 0; i < 4; i++) {
    const file = `activities/${i}.gpx`;
    await writeFile(path.join(dir, file), gpx(45 + i * 0.001, -122));
    rows.push(`${i},"May 1, 2025, 8:00:00 AM","Run ${i}",Run,1900,1800,${file}`);
  }
  await writeFile(path.join(dir, 'activities.csv'), rows.join('\n'));

  // invented streets: an east-west road through the zone, and another clear of it
  const nodes = [...street(1, [45.0, -122.01], [45.0, -121.99], 21), ...street(101, [45.01, -122.01], [45.01, -121.99], 21)];
  const ways = [
    { id: 1, highway: 'residential', refs: nodes.slice(0, 21).map(n => n.id) },
    { id: 2, highway: 'tertiary', refs: nodes.slice(21).map(n => n.id) },
  ];
  const pbf = path.join(dir, 'city.osm.pbf');
  await writeFile(pbf, makePbf(nodes, ways));

  const read = async out => JSON.parse(/<script id="routes" type="application\/json">([\s\S]*?)<\/script>/.exec(await readFile(out, 'utf8'))[1]);

  const withOut = path.join(dir, 'with.html');
  const { stderr } = await run('node', [cli, dir, '-o', withOut, '-p', '45.01,-122,150', '--streets', pbf]);
  assert.match(stderr, /Streets added to 1 of 1 places/);
  const [scene] = await read(withOut);
  assert.ok(scene.streets.length >= 2);
  for (const pl of scene.streets) for (const p of decode(pl)) assert.ok(haversine(p, [45.01, -122]) > 150);

  const withoutOut = path.join(dir, 'without.html');
  await run('node', [cli, dir, '-o', withoutOut, '-p', '45.01,-122,150']);
  const [plain] = await read(withoutOut);
  assert.equal(plain.streets, undefined);

  await assert.rejects(run('node', [cli, dir, '-o', withoutOut, '--streets', path.join(dir, 'missing.osm.pbf')]), err => /Can't read the streets file/.test(err.stderr));
});

test('CLI prints its version', async () => {
  const { version } = JSON.parse(await readFile('package.json', 'utf8'));
  const { stdout } = await run('node', [cli, '--version']);
  assert.equal(stdout.trim(), version);
});

test('CLI rejects numeric options that are not numbers, before reading anything', async () => {
  // Number('abc') is NaN, and simplify(pts, NaN) would quietly turn every route into a straight line
  await assert.rejects(run('node', [cli, 'no-such-folder', '--tolerance', 'abc']), err => /--tolerance must be a number/.test(err.stderr));
  await assert.rejects(run('node', [cli, 'no-such-folder', '--min-per-place', '0']), err => /--min-per-place must be a whole number/.test(err.stderr));
});

test('CLI explains a missing export folder', async () => {
  await assert.rejects(run('node', [cli, path.join(tmpdir(), 'every-route-missing-folder')]), err => /Can't find the export folder/.test(err.stderr));
});
