import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import path from 'node:path';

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
