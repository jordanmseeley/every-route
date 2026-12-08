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
   Press → to skip to the next place, H to keep the text on screen (it otherwise fades after 10 seconds), S to toggle streets if you built with `--streets`.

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
every-route <export-folder> [options]
  -o, --out <file>             Output file (default: every-route.html)
  -p, --privacy-zone <spec>    lat,lng or lat,lng,metres (repeatable)
      --no-auto-zones          Don't auto-hide frequent start/end points
      --min-per-place <n>      Skip places with fewer activities (default 3)
      --tolerance <metres>     Track simplification tolerance (default 6)
      --streets <file>         Faint streets under the routes, from an OpenStreetMap .osm.pbf
```

## How this project is built

This repo is run as a small product loop: the owner uses it, an AI agent
interviews them about it, findings are logged in [`research/`](research/) and filed
as issues, the owner approves a plan, and Claude (via GitHub Actions) builds the
change and opens a PR that a separate reviewer agent checks before the owner merges.
See [`PRODUCT.md`](PRODUCT.md) for the rules the agents follow and
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for how the pieces fit together.

Code in this repo is largely written by Claude, under the owner's direction and review.

## Development

Requires Node.js 20 or newer.

```sh
npm ci
npm test          # unit + CLI tests
npm run demo      # rebuild demo/index.html from synthetic data
```

## License

MIT
