#!/usr/bin/env node
// every-route: turn a Strava bulk export (or a folder of GPX/TCX/FIT files)
// into one self-contained HTML screensaver.
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { loadExport } from './parse.js';
import { buildScenes } from './scenes.js';
import { parseZone } from './privacy.js';
import { inlineData } from './html.js';

const HELP = `Usage: every-route <export-folder> [options]

Options:
  -o, --out <file>             Output HTML file (default: every-route.html)
  -p, --privacy-zone <spec>    Hide everything within a radius: "lat,lng" or "lat,lng,metres"
                               (default radius 500 m). Repeat for several zones.
      --min-per-place <n>      Skip places with fewer activities (default 3)
      --tolerance <metres>     Track simplification tolerance (default 6)
  -h, --help                   Show this help
`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string', short: 'o', default: 'every-route.html' },
      'privacy-zone': { type: 'string', short: 'p', multiple: true, default: [] },
      'min-per-place': { type: 'string', default: '3' },
      tolerance: { type: 'string', default: '6' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help || !positionals[0]) {
    process.stdout.write(HELP);
    process.exit(values.help ? 0 : 1);
  }

  const zones = values['privacy-zone'].map(parseZone);
  if (!zones.length) {
    process.stderr.write('Note: no --privacy-zone set. Your home and other frequent start points will be visible.\n');
  }

  const activities = await loadExport(positionals[0], {
    onProgress: (i, n) => process.stderr.write(`\rReading activities ${i}/${n}`),
  });
  process.stderr.write(`\nFound ${activities.length} activities with GPS tracks.\n`);

  const { getNearestCity } = await import('offline-geocode-city');
  const nameOf = async ([lat, lng]) => {
    const c = await getNearestCity(lat, lng);
    return c ? `${c.cityName}, ${c.countryName}` : `${lat.toFixed(2)}, ${lng.toFixed(2)}`;
  };

  const scenes = await buildScenes(activities, {
    zones,
    tolerance: Number(values.tolerance),
    minPerPlace: Number(values['min-per-place']),
    nameOf,
  });
  if (!scenes.length) throw new Error('No places with enough GPS activities were found.');

  const template = await readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), '../player/player.html'), 'utf8');
  await writeFile(values.out, inlineData(template, scenes));
  process.stderr.write(`Wrote ${values.out}: ${scenes.length} places, ${scenes.reduce((n, s) => n + s.n, 0)} activities.\n`);
}

main().catch(err => {
  process.stderr.write(`\nError: ${err.message}\n`);
  process.exit(1);
});
