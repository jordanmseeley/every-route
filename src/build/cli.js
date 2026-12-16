#!/usr/bin/env node
// every-route: turn a Strava bulk export (or a folder of GPX/TCX/FIT files)
// into one self-contained HTML screensaver.
import { readFile, writeFile, access } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { loadExport } from './parse.js';
import { buildScenes } from './scenes.js';
import { haversine } from './geo.js';
import { parseZone, fuzzZone, findFrequentEndpoints } from './privacy.js';
import { inlineData } from './html.js';
import { loadCities, placeName } from './names.js';
import { readStreets } from './streets.js';

const HELP = `Usage: every-route <export-folder> [options]

Options:
  -o, --out <file>             Output HTML file (default: every-route.html)
  -p, --privacy-zone <spec>    Hide everything within a radius: "lat,lng" or "lat,lng,metres"
                               (default radius 500 m). Repeat for several zones.
      --no-auto-zones          Don't auto-hide frequent start/end points (home, work)
      --min-per-place <n>      Skip places with fewer activities (default 3)
      --tolerance <metres>     Track simplification tolerance (default 6)
      --streets <file>         Draw faint streets under the routes, from an OpenStreetMap
                               .osm.pbf extract you downloaded (e.g. from Geofabrik). Press S
                               to toggle. Adds 1-5 MB per city, and a street grid makes a city
                               easy to recognise if you share the HTML.
  -v, --version                Show the version
  -h, --help                   Show this help
`;

/** A numeric option as a number, or a clear error naming the flag (Number('abc') would quietly be NaN). */
function numberOption(name, value, { min = 0, integer = false } = {}) {
  const n = Number(value);
  if (value === '' || !Number.isFinite(n) || n < min || (integer && !Number.isInteger(n))) {
    throw new Error(`--${name} must be ${integer ? 'a whole number' : 'a number'} of at least ${min}, got "${value}"`);
  }
  return n;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string', short: 'o', default: 'every-route.html' },
      'privacy-zone': { type: 'string', short: 'p', multiple: true, default: [] },
      'no-auto-zones': { type: 'boolean', default: false },
      'min-per-place': { type: 'string', default: '3' },
      tolerance: { type: 'string', default: '6' },
      streets: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  if (values.version) {
    process.stdout.write(`${createRequire(import.meta.url)('../../package.json').version}\n`);
    return;
  }
  if (values.help || !positionals[0]) {
    process.stdout.write(HELP);
    process.exit(values.help ? 0 : 1);
  }

  if (values.streets) {
    await access(values.streets).catch(() => { throw new Error(`Can't read the streets file ${values.streets}`); });
  }
  const userZones = values['privacy-zone'].map(parseZone);
  const tolerance = numberOption('tolerance', values.tolerance);
  const minPerPlace = numberOption('min-per-place', values['min-per-place'], { min: 1, integer: true });

  const activities = await loadExport(positionals[0], {
    onProgress: (i, n) => process.stderr.write(`\rReading activities ${i}/${n}`),
  });
  process.stderr.write(`\nFound ${activities.length} activities with GPS tracks.\n`);

  const cities = loadCities();
  const nameOf = async point => placeName(point, cities);

  // Frequent start/end points are almost always home or work: hide them unless told not to.
  // Skip any already covered by a zone the user gave.
  const auto = values['no-auto-zones'] ? [] : findFrequentEndpoints(activities)
    .filter(c => !userZones.some(z => haversine(c.center, z.center) <= z.radius))
    .map(c => ({ center: c.center, radius: Math.max(500, c.radius) }));
  const zones = [...userZones, ...auto].map(z => fuzzZone(z));
  if (auto.length) {
    process.stderr.write(`Auto-hid ${auto.length} frequent start/end points (near ${await nameOf(auto[0].center)}). Use --no-auto-zones to turn this off.\n`);
  } else if (!userZones.length) {
    process.stderr.write('Note: no --privacy-zone set. Your home and other frequent start points will be visible.\n');
  }

  const scenes = await buildScenes(activities, {
    zones,
    tolerance,
    minPerPlace,
    nameOf,
    streets: values.streets && (boxes => {
      process.stderr.write(`Reading streets from ${values.streets} (this can take a minute for a big file)\n`);
      return readStreets(values.streets, boxes);
    }),
  });
  if (!scenes.length) {
    throw new Error(activities.length
      ? `No place has ${minPerPlace} or more activities left after privacy zones. Try --min-per-place 1.`
      : 'No runs, rides, walks or hikes with GPS tracks were found in that folder.');
  }

  if (values.streets) {
    const size = s => [...(s.streets ?? []), ...(s.streetsMinor ?? [])].reduce((m, l) => m + l.length, 0);
    const bytes = scenes.reduce((n, s) => n + size(s), 0);
    process.stderr.write(`Streets added to ${scenes.filter(s => size(s)).length} of ${scenes.length} places, ${(bytes / 1e6).toFixed(1)} MB.\n`);
  }

  const template = await readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), '../player/player.html'), 'utf8');
  await writeFile(values.out, inlineData(template, scenes));
  process.stderr.write(`Wrote ${values.out}: ${scenes.length} places, ${scenes.reduce((n, s) => n + s.n, 0)} activities.\n`);
}

main().catch(err => {
  process.stderr.write(`\nError: ${err.message}\n`);
  process.exit(1);
});
