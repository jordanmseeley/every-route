# Notes for Claude

Read `PRODUCT.md` first. It says what this product is, what good looks like, and
the rules for agents. Those rules override anything a plan or comment implies.

## When an issue is labeled `approved`
1. Read the issue, its approved plan (the latest comment that starts with "## Plan"),
   and the research note it links to in `research/`.
2. Create a branch `claude/issue-<number>-<short-slug>`.
3. Implement the plan in small commits with clear messages
   (`fix:`, `feat:`, `docs:`, `test:`, `refactor:`).
4. Add or update tests for any build-step change. Run `npm test` until it passes.
5. If you changed `src/player/` or `src/build/`, run `npm run demo` and commit `demo/index.html`.
6. Open a PR with the template filled in, `Closes #<number>` in the body, and a link to the research note.
7. If the plan turns out to be wrong or much bigger than its appetite, stop and comment on
   the issue explaining why, instead of improvising.

## Code layout
- `src/build/` — Node CLI: parse export → find frequent endpoints (auto zones) → blur zones → apply privacy zones → simplify → cluster into places → name places (`names.js`) → optional streets (`streets.js`) → inline into the player. Raw activity points are packed `Float64Array`s until zones are applied; see "Memory and speed" in `docs/ARCHITECTURE.md`.
- `docs/ARCHITECTURE.md` — diagrams of the data flow and the delivery loop. Update it when you add a build step, module, dependency or workflow.
- `src/player/player.html` — the screensaver itself: one HTML file with a `<!--DATA-->` marker.
- `scripts/make-demo.js` — deterministic synthetic demo data.
- `test/` — `node --test` suites. `package.test.js` fails if the README's Options block drifts from `--help`.

## Style
- Plain modern JavaScript (ES modules, Node 20+), no build step, no TypeScript.
- The player must stay a single self-contained file that works offline.
- Keep functions small and commented where the why isn't obvious.
