# every-route

Replay every run, ride and walk you've ever recorded, all at once, as a glowing
heatmap. Streets you've covered once glow faint blue; the ones you repeat burn
orange and then white. It's one HTML file, so it works offline and makes a good
screensaver.

**[Live demo](https://jordanmseeley.github.io/every-route/)** (synthetic routes, not a real person's data)

<!-- Add demo.gif here once recorded -->

## Requirements

[Node.js](https://nodejs.org) 20 or newer. Check yours with `node --version`.

## Quick start

1. **Export your data.** On strava.com: Settings → My Account → Download or Delete Your
   Account → Request your archive. Unzip it when the email arrives.
   (Any folder of GPX, TCX or FIT files works too, e.g. from Garmin Connect.)
2. **Build your screensaver.**
   ```sh
   npx github:jordanmseeley/every-route ./export_12345678 --privacy-zone 45.52,-122.68
   ```
3. **Open `every-route.html`** in a browser and click for full screen.

The first `npx` run downloads the tool and its offline city list (about 8 MB). After that it
works without a network connection.

### Other ways to install

```sh
# install once, then run `every-route` from anywhere
npm install -g github:jordanmseeley/every-route
every-route ./export_12345678

# or from a clone
git clone https://github.com/jordanmseeley/every-route.git
cd every-route && npm ci
node src/build/cli.js ./export_12345678
```

## Controls

| Key | What it does |
|---|---|
| Click | Full screen on or off |
| → or Space | Skip to the next place |
| H | Keep the caption and key on screen (otherwise they fade after 10 seconds) |
| S | Show or hide streets (only in files built with `--streets`) |

The page opens on a different place each time and cycles through all of them. Your busiest
place gets a close view and a wide view; places with a handful of activities play together
as "Elsewhere".

## Privacy

Your data never leaves your computer: the tool reads files locally and writes one
HTML file, and the page makes no network requests. Places you start or end often
(up to three, usually home and work) are hidden automatically with a 500 m zone;
pass `--no-auto-zones` to turn that off. Zone edges are blurred a little so the cut
ends don't reveal the zone's centre. To choose zones yourself:

```sh
--privacy-zone lat,lng          # hide everything within 500 m
--privacy-zone lat,lng,800      # or choose the radius in metres
```

Repeat the flag for home, work, a parent's house and so on. Points inside a zone are
removed before anything is written, and routes are split there, so no line crosses it.

## Optional: faint streets under the routes

Add a gray street map under the glow. Maps never come from the network: you download
an OpenStreetMap extract for your region yourself, the same way as your Strava export.

1. Download the `.osm.pbf` for your region from [Geofabrik](https://download.geofabrik.de/),
   for example `oregon-latest.osm.pbf` for Portland, OR.
2. Build with it: `every-route ./export_12345678 --streets oregon-latest.osm.pbf`
3. Press **S** in the player to hide or show the streets. In a screensaver, where you
   can't press keys, they show whenever the file has them.

Only roads from residential up are drawn (no footways, paths or service roads). Zoomed
out (about 5 m or more per screen pixel, such as the wide view of your busiest place) only
tertiary roads and up are drawn, so a big city doesn't turn into a gray fill; residential
streets appear on closer views. Only one extract is read per build, so places outside it
get no streets. The
streets are cut out of your privacy zones. Expect roughly 1–5 MB more per city. A
street grid makes a city easy to identify, so think about that before sharing the HTML
file. It stays on your machine unless you send it. Without `--streets` nothing changes.

## Use it as a screensaver

- **macOS:** install [WebViewScreenSaver](https://github.com/liquidx/webviewscreensaver),
  then set its URL to `file:///path/to/every-route.html`.
- **Windows:** use any web-page screensaver that accepts a local file.

## Options

```
Usage: every-route <export-folder> [options]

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
```

## Troubleshooting

- **"Found 0 activities with GPS tracks."** Pass the unzipped folder that holds
  `activities.csv` and the `activities/` folder, not the `.zip` or a folder above it. Only
  runs, rides (including mountain, gravel and e-bike), walks and hikes are drawn; indoor and
  virtual activities have no real GPS track and are skipped.
- **A folder of GPX, TCX or FIT files without `activities.csv`** works, but every file is
  treated as a walk and named after its file, because there's no CSV to say otherwise.
- **"No place has 3 or more activities…"** Places with fewer activities than
  `--min-per-place` are left out. Try `--min-per-place 1`.
- **My home still shows.** Automatic zones need at least 5 starts or ends within 300 m,
  and at least a tenth of all of them. Add `--privacy-zone` for anywhere you want hidden.
- **The HTML file is big.** Most of it is tracks. `--tolerance 10` keeps fewer points
  (routes look a little straighter); `--streets` adds 1–5 MB per city.
- **The build runs out of memory.** Raw GPS points take about 16 bytes each while the
  build runs (1,500 hour-long activities need about 80 MB). If a huge export still runs
  out, give Node more memory:
  `node --max-old-space-size=8192 "$(which every-route)" ./export_12345678`.
- **Errors mentioning syntax or unknown options right at the start** usually mean an old
  Node.js. Check that `node --version` says 20 or newer.

## How this project is built

This repo is run as a small product loop: the owner uses it, an AI agent
interviews them about it, findings are logged in [`research/`](research/) and filed
as issues, the owner approves a plan, and Claude (via GitHub Actions) builds the
change and opens a PR that a separate reviewer agent checks before the owner merges.
See [`PRODUCT.md`](PRODUCT.md) for the rules the agents follow and
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for how the pieces fit together.

Code in this repo is largely written by Claude, under the owner's direction and review.

## Development

Requires Node.js 20 or newer. No build step and no TypeScript: the code in `src/` is what runs.

```sh
npm ci
npm test          # unit, CLI and packaging tests (node --test)
npm run demo      # rebuild demo/index.html from synthetic data; commit the result
npm run build -- ./export_12345678   # same as running the CLI
```

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): how data flows through the build, the
  scene format the player reads, and why the build uses memory the way it does.
- [`PRODUCT.md`](PRODUCT.md): what the product is for and the rules every change follows.
- CI checks that `demo/index.html` is up to date and that this README's Options block
  matches `--help`, so change both together.

## License

MIT
