# Product brief: every-route

This file is the contract between the product owner and the agents that work on
this repo (interviewer, builder, reviewer). Keep it short and current.

## What it is
A command-line tool that turns a Strava bulk export (or any folder of GPX, TCX or
FIT files) into one self-contained HTML file. The page replays every run, ride and
walk at once and builds a glowing heatmap of where you go. It is meant to run as
a screensaver.

## Who it's for
People who record their activities and want something beautiful from years of
data, without uploading it anywhere. The product owner is the primary user.

## What good looks like
- Calm enough to leave running in a room; it should never look busy or glitchy.
- Your own places are recognisable at a glance.
- Setup takes under five minutes: export, one command, open the file.
- Nothing ever leaves the user's machine.

## Non-goals
- No accounts, servers, tracking or analytics.
- No Strava API dependency for the core flow (the bulk export is the input).
- Not a training-analysis tool; no stats beyond the caption.

## How to run and test
- `npm ci`, then `npm test` (unit tests plus a CLI test on a generated export).
- `npm run demo` rebuilds `demo/index.html` from synthetic data; commit the result.
- Visual changes: open `demo/index.html` in a browser and include a screenshot in the PR.

## Rules for agents
- Work only from an issue with an approved plan (the `approved` label).
- One issue per PR; stay inside the plan. Put anything extra in the PR under "Not done".
- Never commit real location data. The demo is synthetic and must stay that way.
- Privacy zones are applied before any track is encoded. Don't change that order.
- Don't add runtime dependencies without saying why in the plan.
- Never push to `main`, publish to npm, or change workflows or secrets.

## Interviews
- Cadence: after the owner has used the product, at most once a day.
- Research notes live in `research/` as `YYYY-MM-DD.md`.
- Findings become issues using the "Interview finding" template, linked to their note.

## Autonomy
- Every plan needs owner approval (`approved` label).
- Every PR is merged by the owner.
- Revisit after four weeks: candidates for auto-merge are `docs` and `copy` changes.
