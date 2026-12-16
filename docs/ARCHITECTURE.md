# Architecture

every-route has two halves that never talk over a network:

- **The build (`src/build/`).** A Node CLI that reads an activity export from disk and writes one HTML file.
- **The player (`src/player/player.html`).** The screen saver. It is that HTML file, with the route data inlined.

Around them sits the delivery loop that changes the code: interviews, issues, a builder agent, a reviewer agent, and the owner merging.

## How your data flows

```mermaid
flowchart LR
  subgraph External["Outside the user's machine"]
    Strava["Strava<br/>(bulk export download)"]
    Garmin["Garmin Connect or other apps<br/>(GPX / TCX / FIT files)"]
  end

  subgraph Machine["User's machine: nothing below leaves it"]
    Osm[("Optional: region.osm.pbf<br/>(user downloads from Geofabrik)")]
    Export[("Export folder<br/>activities.csv + activities/*.gpx|tcx|fit[.gz]")]

    subgraph CLI["every-route CLI (src/build/, Node 20+)"]
      direction TB
      cli["cli.js<br/>parses options, runs the steps"]
      parse["parse.js<br/>CSV + GPX/TCX/FIT readers"]
      privacy["privacy.js<br/>auto zones, fuzzZone, applyZones"]
      scenes["scenes.js<br/>simplify, cluster into places"]
      names["names.js<br/>placeName: 'Portland, OR'"]
      streets["streets.js<br/>read roads, clip, cut zones"]
      geo["geo.js<br/>haversine, simplify"]
      poly["polyline.js<br/>encode tracks"]
      html["html.js<br/>inline JSON into the player"]
    end

    fitlib(["fit-file-parser<br/>(npm, MIT)"])
    pbflib(["pbf<br/>(npm, BSD-3)"])
    cities(["all-the-cities<br/>(npm, MIT; GeoNames data)"])
    template["src/player/player.html<br/>(template with &lt;!--DATA--&gt;)"]
    Out[["every-route.html<br/>one self-contained file"]]
    Browser["Browser tab"]
    Saver["WebViewScreenSaver<br/>(macOS screen saver)"]
  end

  Strava -->|"user downloads the archive"| Export
  Garmin -->|"user copies files"| Export
  Export --> parse
  Osm -.->|"--streets"| streets
  cli --> parse --> privacy --> scenes --> names --> html
  parse -.-> fitlib
  names -.-> cities
  streets -.-> pbflib
  scenes -.-> streets
  privacy -.-> geo
  scenes -.-> geo
  scenes -.-> poly
  template --> html --> Out
  Out --> Browser
  Out --> Saver
```

Solid arrows show data moving. Dotted arrows show "uses". The only network step is the user downloading their own export from Strava; every-route has no Strava API dependency and makes no requests.

### The build, step by step

| Step | Module | What happens |
|---|---|---|
| 1. Read | `parse.js` | With `activities.csv` (a Strava export), takes names, types and dates from it. Otherwise (or if the CSV has no `Filename` column) scans the folder. Reads 8 files at a time, gunzipping `.gz` off the main thread, GPX and TCX as text and FIT through `fit-file-parser`. Points are kept packed and only the first and last timestamps are parsed (see [Memory and speed](#memory-and-speed)). |
| 2. Find home | `privacy.js` `findFrequentEndpoints` | Groups start and end points within 300 m. Up to 3 busy spots become automatic zones, unless `--no-auto-zones` is set. |
| 3. Blur zones | `privacy.js` `fuzzZone` | Shifts each zone's centre and grows its radius to match, so the original circle stays hidden but its centre isn't obvious. |
| 4. Hide | `privacy.js` `applyZones` | Removes points inside a zone (each activity gets an extra random 0–250 m) and splits tracks there. **This happens before anything is encoded.** |
| 5. Simplify | `geo.js` `simplify` | Drops points within `--tolerance` metres of the line. |
| 6. Group | `scenes.js` `clusterByStart` | Activities starting within 45 km form a place. Places with fewer than `--min-per-place` activities are skipped. |
| 7. Name | `names.js` `placeName` | The best-known city within 30 km (population / (km + 5)²), shown as "City, ST" in the US or "City, Country" elsewhere. Data comes from `all-the-cities`. |
| 8. Streets (optional) | `streets.js` | With `--streets <file.osm.pbf>`, reads the file piece by piece and keeps roads from residential up (not footways, paths or service roads) that fall inside a place's box. After tracks have had their zones applied, each place's streets are densified, cut at privacy zones (zone radius plus the full 250 m jitter), clipped to the place's box, simplified at twice the track tolerance and encoded. The box is the player's widest frame, stretched to 16:9, with a 10% margin. The reader makes two passes over the `.osm.pbf`: the first collects the node ids of kept roads, the second keeps coordinates only for those, so memory follows street nodes, not all nodes. Each place skips streets whose bounding box misses its own box before any of the work above. Without the flag this step does nothing. |
| 9. Encode and inline | `polyline.js`, `html.js` | Tracks become encoded polylines in a JSON `<script>` inside the player template, with `<` escaped. |

### Scene data: what the build hands the player

The build inlines one JSON array into `<script id="routes" type="application/json">`. It is the only contract between the two halves; change both sides together.

```js
[ // one scene per place, busiest first
  {
    title: "Portland, OR",   // from names.js
    n: 412,                  // activities in this place
    y0: "2019", y1: "2026",  // first and last year ("" if no dates)
    km: 3180,                // total distance after privacy zones, rounded
    acts: [                  // one per activity, in start order
      ["r", 1800, "polyline"],            // [sport, moving seconds, track]
      ["b", 5400, ["polyline", "..."]],   // a track split by a privacy zone is a list; never join its parts
    ],
    streets: ["polyline", "..."],       // optional (--streets): tertiary roads and up
    streetsMinor: ["polyline", "..."],  // optional (--streets): residential and unclassified
  },
]
```

- **Sport codes:** `r` run, `b` ride, `w` walk, `h` hike (`parse.js` `sportCode`). The player colours route heads by them.
- **Polylines** use Google's encoded polyline format at 1e-5 precision (`polyline.js`), the same as Strava. Every point in them has already been through the privacy zones.
- `<` is escaped as `\u003c` so no value can close the script tag.

### Memory and speed

The build has to hold every raw GPS point until it knows the automatic privacy zones, because those come from the start and end points of *all* activities, and zones must be applied before anything is simplified or encoded. Years of 1-second recordings run to tens of millions of points, so:

- **Raw tracks are packed.** An activity's `pts` is a flat `Float64Array` (`[lat, lng, lat, lng, ...]`, made by `geo.js` `packPoints`): 16 bytes a point instead of about 64 for an array of `[lat, lng]` pairs. `buildScenes` unpacks one activity at a time, applies zones, simplifies, and drops the raw points. Everything after that works on `[lat, lng]` pairs.
- **Only the end timestamps are parsed.** The build needs the start time and the duration, so the parsers keep the first and last time strings and call `Date.parse` twice per track, not once per point.
- **Files are read 8 at a time.** File reads and gunzip run on libuv's thread pool, overlapping with parsing on the main thread.

On a synthetic export of 1,500 activities with 3,000 points each (4.5 million points), these brought the build from 4.1 s to 2.8 s and live memory after loading from 331 MB to 81 MB. Keep these properties when changing `parse.js` or `scenes.js`.

### The player

- **One file, offline.** It uses no fonts or scripts from the network, and a test fails if one is added. It reads the inline `<script id="routes">`. If that's missing (only during development), it falls back to fetching `data.json`.
- **Views.** The busiest place gets a close view and a wide view. Places with 6 or more activities each get their own view, framed on their main start spot. Smaller places play one after another in an "Elsewhere" montage. The opening view is weighted towards mid-sized places.
- **Streets.** If a place has `streets`, they are drawn once per view onto their own canvas under the heat layers: thin gray lines at low opacity. **S** fades the layer in and out. The build writes two tiers (`streets`: tertiary and up; `streetsMinor`: residential and unclassified), and the player draws the minor tier only when a view is close (under 5 m per pixel).
- **Drawing.** Routes add light to a density canvas. Changed areas are recoloured through a log-scale heat ramp, blurred into a glow layer and drawn under the moving route heads, all on Canvas 2D.

### Demo

`scripts/make-demo.js` generates invented, seeded routes, plus an invented street grid, and runs them through `scenes.js` and `html.js` to write `demo/index.html`. GitHub Pages publishes that file. It never uses real data.

### Tests

`npm test` runs `node --test` over `test/`:

| File | Covers |
|---|---|
| `build.test.js` | Parsers, geometry, privacy zones, clustering, inlining, and that the player makes no network requests. |
| `cli.test.js` | The CLI end to end on generated exports: privacy zones, auto zones, streets, option errors, `--version`. |
| `streets.test.js`, `osm-fixture.js` | The `.osm.pbf` reader and street clipping, on a tiny PBF built in the test. |
| `names.test.js` | Place names. |
| `package.test.js` | What `npm pack` would publish, that the bin script runs, and that the README's Options block matches `--help`. |

## How changes ship

```mermaid
flowchart LR
  Owner(["Owner<br/>uses the screen saver"])
  Interview["product-interview<br/>(Claude Code skill)"]
  Notes[("research/YYYY-MM-DD.md")]
  Issue["GitHub issue<br/>+ '## Plan' comment"]
  Builder["Claude builder<br/>(.github/workflows/claude-build.yml)"]
  PR["Pull request<br/>branch claude/issue-N-*"]
  CI["CI: npm test + demo freshness<br/>(.github/workflows/ci.yml)"]
  Reviewer["Claude reviewer<br/>(.github/workflows/claude-review.yml)"]
  Main[("main<br/>protected: PR + 'test' check")]
  Pages["GitHub Pages demo<br/>(.github/workflows/pages.yml)"]

  Owner --> Interview --> Notes
  Interview --> Issue
  Owner -->|"adds 'approved' label"| Issue
  Issue -->|"label triggers"| Builder --> PR
  Owner -.->|"'@claude' comment for fixes"| Builder
  PR --> CI
  PR --> Reviewer
  CI --> Main
  Reviewer --> Main
  Owner -->|"merges"| Main
  Main -->|"demo/ changed"| Pages
```

- **Builder and reviewer** run `anthropics/claude-code-action` with the `CLAUDE_CODE_OAUTH_TOKEN` secret. They follow `PRODUCT.md` and `CLAUDE.md`. Agents never push to `main`, merge, or change workflows or secrets.
- **The reviewer comments rather than approves** on builder PRs, because GitHub doesn't let an account approve its own PR. `main` needs 0 approvals, so the owner's merge is the approval.
- **Workflow changes** are made by the owner. The action skips reviewing a PR that edits its own workflow file.

## Dependencies

| Package | Used by | Why |
|---|---|---|
| `fit-file-parser` | `parse.js` | Garmin FIT is binary. GPX and TCX are parsed by hand. |
| `all-the-cities` | `names.js` | Offline city list with population and US state codes, for readable place names. Used only during the build, so the player stays small. |
| `pbf` | `streets.js` | Reads the OpenStreetMap `.osm.pbf` format (Protocol Buffers) offline for `--streets`. Already installed through `all-the-cities`; now a direct dependency. Build only. |
| Node built-ins | everywhere | `fs`, `zlib` (gzip), `util.parseArgs`, `Intl.DisplayNames` (country names), `node:test`. |

The player has no dependencies.

Keep this file current. If a change adds a build step, a module, a dependency or a workflow, update the diagram and tables in the same PR.
