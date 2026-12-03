# ResearchScout web

The public site: a server-rendered Astro app over the ResearchScout API — paper feed with
semantic search on `/`, paper detail at `/papers/{id}`.

```bash
pnpm install
pnpm dev          # http://localhost:4321, expects the API on http://localhost:8000
pnpm build        # SSR build via @astrojs/node (standalone)
node dist/server/entry.mjs
```

Env vars: `API_URL` (default `http://localhost:8000`) points at the API - in production the
Railway service's public URL; `API_SERVICE_TOKEN` rides every proxied request as
`x-rs-service-token` and must match the backend's `RS_SERVICE_TOKEN`; `SITE_URL` (default
`http://localhost:4321`) anchors the same-origin check on mutating `/api/*` requests; the
`AUTH0_*` variables and `SESSION_SECRET` drive sign-in (see `deploy/PUBLISHING.md`). Pages
degrade gracefully when the API is unreachable instead of failing the render.

Without an Auth0 configuration the app acts as the built-in local user, matching the API's
local no-auth mode.

`SITE_PRIVATE=true` plus an `ENTRY_CODE` (and a working Auth0 configuration) turn on the
members-only gate: anonymous visitors see only `/welcome`, `/terms`, and `/privacy`, the
`/api` proxy answers 401 without an approved session, and full access requires signing in
plus redeeming the entry code once - entered before or after sign-in, remembered in the
session cookie. Unset (the default, and always locally) the site is public exactly as
before.

## Server reads and caching

Every page asks the API for what it needs in one parallel round, and the account read for
the page shell starts in `src/middleware.ts` alongside it. Responses that are private to
the reader carry a `Server-Timing` header listing each API call, the number of rounds they
took and the total, so a page that slips back into serial reads shows up in the browser's
network panel. `node scripts/perf-smoke.mjs` measures the same thing for a set of pages
against a local build with an artificial delay on every API call (`PERF_API_DELAY_MS`,
default 80).

Reads that carry no account token and are not under `/v1/me` - topics, digests, models,
benchmarks, a paper and its neighborhood, searches - are held in process for
`CATALOG_CACHE_TTL_MS` (default `30000`; `0` turns the cache off). The feed is never held:
it leaves out the reader's dismissed papers. Signed-in catalogue, paper and digest pages
are sent with `private, max-age=15` so the client router's hover-prefetch is reused by the
click; the feed, search and everything else personal stay `no-store`
(`src/lib/cache-policy.ts`).

## Client weight

What a page loads before it is usable is held to a budget. `node scripts/perf-budget.mjs`
reads the HTML the built server sends and adds up the eager script, the render-blocking
CSS and the islands that hydrate on load, in gzip kB, and checks the latin text face is
preloaded; CI runs it after the build and fails a page that goes over. `--report` prints
the table without failing, `--verbose` lists each eager script. The budgets sit a little
above today's numbers, so raising one is a decision made in a commit.

Three rules keep the numbers where they are:

- **Save buttons are markup.** `src/components/SaveButton.astro` renders a plain
  `button[data-save]` with its state in `aria-pressed`; one delegated listener
  (`src/lib/save-controller.ts`, started from the layout's script) drives every button on
  the page. It also remembers toggles for thirty seconds and repaints buttons after each
  navigation, which is what makes the fifteen-second page cache above safe. Markup added
  to a page later calls `reconcileSaveButtons(root)`.
- **Panels hydrate when needed.** `client:ondemand` (`src/directives/ondemand.ts`) wakes
  an island when the browser is idle, or at once on a press inside it or on an element
  matching the directive's value (`client:ondemand="[data-open-filters]"`), and replays
  that press when the component is ready. Use it for anything closed on arrival; keep
  `client:load` for what is visible and interactive in the first paint.
- **Styles travel with what uses them.** The KaTeX stylesheet is imported by the files
  that render math, not by the layout, so a page without math does not block on it. The
  layout preloads the Inter latin face, and the Newsreader face on pages that pass
  `serif`.

`node scripts/hydration-smoke.mjs` (API up, after a build) presses each deferred panel
before its code has arrived and checks it still opens once, that the panels wake on their
own, and that a save toggles through the proxy and survives a reload. Error reporting
loads the same way: `src/lib/sentry-client.ts` imports the SDK on idle and replays the
errors it buffered meanwhile.

## Filters, math, and the reader

The feed is URL-driven: the filter sidebar's Extract button serializes its controls into query
params (`kind`, `group`, `category`, `days` or `year`/`month`, `author`, `venue`,
`min_citations`, `sort`) and navigates, so every filtered view is a shareable URL and applied
filters render as removable chips. `src/lib/taxonomy.ts` is a display-only mirror of the Python
taxonomy — the server is authoritative for filtering, so drift shows as an empty result, never
wrong data.

Titles and abstracts render inline LaTeX server-side (`src/lib/math.ts`, KaTeX): the raw string
is segmented first, text segments are HTML-escaped exactly like the digest body, math segments
render, and broken TeX falls back to escaped source. `src/lib/math-text.ts` has the client-safe
`stripMath` used by the command palette and document titles — no KaTeX ships to the browser.

`?read=1` on a paper page deep-links into the in-app PDF reader (pdf.js, loaded only when the
overlay opens; arXiv PDFs are fetched directly thanks to their wildcard CORS header — the
`/api/[...path]` proxy shape is the fallback if that ever changes).
