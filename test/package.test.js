// Checks on what gets published and on docs that must match the code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const pkg = JSON.parse(await readFile('package.json', 'utf8'));

test('the npm package holds the CLI, the player and the docs, and nothing else', async () => {
  const { stdout } = await run('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { shell: process.platform === 'win32' });
  const files = JSON.parse(stdout)[0].files.map(f => f.path.replaceAll('\\', '/')).sort();
  for (const f of ['src/build/cli.js', 'src/player/player.html', 'README.md', 'LICENSE', 'package.json']) {
    assert.ok(files.includes(f), `${f} missing from the package`);
  }
  // no tests, demo, research notes, agent docs or workflows
  for (const f of files) assert.match(f, /^(src\/|README\.md$|LICENSE$|package\.json$)/, `unexpected file ${f} in the package`);
  // a player template the CLI can't find would only fail at build time
  assert.ok((await readFile('src/player/player.html', 'utf8')).includes('<!--DATA-->'));
});

test('the bin script is a runnable node script', async () => {
  const bin = pkg.bin['every-route'];
  assert.match(await readFile(bin, 'utf8'), /^#!\/usr\/bin\/env node\n/);
  if (process.platform !== 'win32') assert.ok((await stat(bin)).mode & 0o111, `${bin} is not executable`);
});

test('README lists the same options as --help', async () => {
  const { stdout } = await run('node', [pkg.bin['every-route'], '--help']);
  const readme = await readFile('README.md', 'utf8');
  assert.ok(readme.includes(stdout.trim()), 'Paste the output of `every-route --help` into the Options block in README.md');
});
