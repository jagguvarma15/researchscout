# Deploying the backend

The backend runs on Railway: one container (API + scheduler via `scout serve all`, built
from `docker/api.Dockerfile`) beside a `pgvector/pgvector:pg17` Postgres with a volume. The
frontend deploys separately on Vercel and reaches the API through its public Railway URL.

```
GitHub main ──push──> Railway build ──migrate (pre-deploy)──> api service ── /healthz
     │                                                            │
     └────push──────> Vercel build ──────────> site ──proxy──────>┘
                                                          Postgres (private network)
```

Account-level setup (Railway project, Auth0, Vercel) is in `PUBLISHING.md`. The full
variable list for the api service is in `.env.example`, which is also the template for the
local `deploy/.env` the two scripts here read.

## Deploying

Merge to main. Railway builds the image, runs `scout db upgrade` as the pre-deploy command,
health-checks `/healthz`, and swaps traffic; Vercel ships the web in parallel. Then, from
the repo root:

```bash
make deploy-verify
```

which proves through the public URL that the deployed commit is origin/main, migrations are
at head, papers are fresh, and the scheduled runs are landing. There is no build or start
step on this machine - if verify says the SHA is stale, look at the Railway deploy logs,
not for a restart command.

One sequencing note: Vercel ships the web before Railway finishes building the backend, so
a PR that changes an API shape has a short window where the new UI talks to the old API.
Requests that 422 during that window are sequencing, not bugs. The site declares the
oldest API it works against (`MIN_API_VERSION` in `apps/web/src/data/releases.ts`); while
the deployed API reports a lower version the footer and the about page say so, and
`make deploy-verify` fails with "the API is on X and the site needs Y" until Railway
catches up. Raise that constant in the release that starts depending on something new.

## Scheduling

Everything is wall-clock slots inside the one container (`RS_SCHEDULER_*_AT` variables, ET
by default): pipeline 00:30 (ingest, categorize, index, full text), revisions 01:30,
citations 06:00, report 07:00, fast signals 08:00 and 18:00, daily set 17:00, health every
30 minutes. A redeploy or restart re-arms the next future slot; a slot missed while a
deploy was in flight is covered by the watermark-derived ingest window on the next run,
and a slot whose run fails retries after half an hour - an hour when the failure was
upstream rate limiting - twice, before conceding the day. Ingest and revisions both walk
arXiv, so a throttled failure in either pauses the other for the same hour instead of
letting the two walks run back to back into one block; the first arXiv run that succeeds
lifts the pause. With `RS_SCHEDULER_INGEST_CATCH_UP_AT` set, an ingest that conceded its
slot runs again at the first of those times instead of the next night, and when that run
lands the rest of the pipeline set follows it; a restart in between reads the owed
catch-up back from the run ledger and still waits for the named time. Only the failure
that concedes the slot reaches the error reporter; the
attempts a retry absorbs stay in the ledger. The health task reports a failure once and
then repeats it quietly while only its numbers move (an outage's age, a fetch count).

## Optional capability switches

Each of these is an environment change on the right half of the deployment - the code is
already live, off, and byte-identical to before until the value exists.

On the Railway `api` service:

- For You v2 (the whole quartet - the feed is built and tested for this):
  `RS_FORYOU_CENTROIDS=3`, `RS_FORYOU_MMR_LAMBDA=0.75`, `RS_FORYOU_EXPLORE_SLOTS=2`,
  `RS_FORYOU_EVENTS=true`. Centroids cluster saved papers and interests into the "why this
  paper" reasons; MMR diversifies; explore slots surface high-momentum papers outside the
  profile; events fold in clicked/dwelled papers. Without `RS_FORYOU_CENTROIDS` at 1 or more
  the feed runs the legacy single-centroid path and `RS_FORYOU_EVENTS` is inert.
- `RS_HIGHLIGHTS_SYNC=true` - reader highlights follow the account across devices.
- `RS_PUSH_ENABLED=true` with `RS_VAPID_PRIVATE_KEY`, `RS_VAPID_PUBLIC_KEY` and
  `RS_VAPID_SUBJECT` (mint a keypair with `uv run python -m py_vapid` or openssl) -
  browser notices when a digest or report publishes; the account panel then shows the
  toggle.
- `RS_STREAM_LABELS_ENABLED=true` - the categorize task classifies papers against
  `config/labels.yaml`.
- `RS_RETENTION_DAYS=10` (with `RS_RAW_ITEMS_KEEP_DAYS=10`) - keep only the last ten days
  of papers by submission date. The pipeline slot runs ingest, then the purge (saved and
  highlighted papers are kept; digest issues that ended before the cutoff go too), then
  enrichment, then a fresh topics build. Ingest and revisions stop landing older papers,
  and For You offers only windows inside the ten days. Take `make backup` first, and run
  the first purge by hand - `railway ssh` then `scout retention purge --dry-run`, then
  without the flag - because it deletes most of a years-deep corpus at once; a plain
  `VACUUM ANALYZE` afterwards lets Postgres reuse the space.
- `RS_CLUSTER_ALGO=kmeans` (with `RS_CLUSTER_TARGET_SIZE=80`) - topics from k-means with
  the cluster count scaled to the window, about 80 papers per topic. On a broad window of
  thousands of papers the other two collapse: average-linkage agglomerative chains into one
  cluster and hdbscan either does the same or leaves most papers unclustered.
- `RS_SCHEDULER_REVISIONS_AT=01:30` - the arXiv revisions sweep (v2s, DOIs, journal
  references) gets its nightly slot; unset, it never runs. This is also what keeps the
  version history current: without it a revision is noticed only when the paper falls
  inside an ingest window again, which for most papers is never. Version numbers for the
  papers already stored come from a one-time `railway ssh` then `scout versions backfill`,
  which reads the retained raw payloads and makes no requests.
- `RS_SCHEDULER_INGEST_CATCH_UP_AT=08:00,18:00` - on a day the 00:30 ingest lost its slot
  (the run and both retries failed), try again at these times rather than twenty-four hours
  later. arXiv's search API was down for sixteen hours on 2 December 2026 and the corpus
  stood a full day behind for it; the 18:00 time would have fetched the same evening. Each
  catch-up is one ordinary run with the ordinary two retries, so a whole day of outage is
  at most nine requests. Unset, a lost slot waits for the next night, which still covers
  the gap because the ingest window starts from the last walk that finished.
- `RS_SITE_URL=https://<the site>` with `RS_SCHEDULER_WARM_INTERVAL_SEC=300` - the
  scheduler asks the site for its public page every five minutes, so the web server is not
  starting from cold when a reader arrives after a quiet hour. It logs each answer and its
  time and writes nothing to the run ledger. Either value missing means no requests.
- `RS_PAGE_METRICS=false` - stop storing the page load times that signed-in readers'
  browsers report (on by default; the endpoint then answers 404 and the site stops sending
  for the rest of the visit). With it on, `GET /v1/system/status` carries a `pages` block
  and the about page a table: views and typical times per kind of page over seven days,
  kept ninety days.
- `RS_LEXICAL_RANK_POOL` (default 400) - full-text search ranks only the newest this-many
  matches. A common word matches a fifth of the corpus, and ranking all of it reads most of
  the `papers` table for one search; the pool bounds that. A search for one broad word
  returns somewhat different papers than it did when every match was ranked (newer ones);
  anything with fewer matches than the pool is ranked exactly as before. `0` ranks every
  match again.
- `RS_DB_POOL_SIZE` (default 10) - connections the API keeps open to Postgres. One page
  makes up to seven reads at once; the pool lends ten more past this number, but opens and
  closes each of those per request.
- Signal source credentials: `GITHUB_TOKEN` (then flip `code_adoption.enabled` in
  `config/sources.yaml` - the connector burns anonymous rate limits without it),
  `OPENALEX_API_KEY` (the citation fallback self-skips keyless), `BLUESKY_IDENTIFIER`
  plus `BLUESKY_APP_PASSWORD` (then flip `bluesky.enabled`), and `openreview.enabled`
  seasonally around review cycles.

On Vercel:

- `FEED_TOKEN` - enables the Atom feed at `/feeds/digests.xml?token=<value>`; unset,
  the path answers 404. Share the full URL only with people who should have the feed.
- `CATALOG_CACHE_TTL_MS` - how long the web server holds public catalogue reads in
  process (default `30000`). Nothing to set unless a freshly published digest or topic
  build must appear sooner than that; `0` turns the cache off.
- Two project settings, not variables, decide how often a reader meets a cold server.
  Under Settings, Functions: turn on Fluid compute, which keeps a started server serving
  many requests instead of starting one per burst, and set the function region to the
  one nearest the API's Railway region (`iad1`, Washington, for a service in the eastern
  United States) - every page render is a round trip between the two. Both take effect
  on the next deployment.

## Moving data in or out

The Postgres service's TCP proxy is the path for both directions; its connection string
lives in `deploy/.env` as `DATABASE_PUBLIC_URL`.

Restore a dump (custom format) into a fresh database:

```bash
pg_restore --no-owner --dbname "$DATABASE_PUBLIC_URL" the-dump.dump
```

Restore one of `backup.sh`'s plain dumps:

```bash
gunzip -c researchscout-<stamp>.sql.gz | psql "$DATABASE_PUBLIC_URL"
```

The pg17 client tools come from `brew install postgresql@17` (the dev stack already needs
them).

## Backups

```bash
make backup
```

dumps through the TCP proxy into `~/backups/researchscout`, keeps a week, and verifies the
file. Railway's volume backups cover the routine case; this is the copy you hold yourself.
Run it before risky migrations.

## When something is wrong

- `make deploy-verify` names the failure: stale SHA, missed slot, failing health check, or
  an unreachable service - each with where to look next.
- The scheduler's health task writes its verdict to the `scheduler_runs` ledger every half
  hour; `GET /v1/system/status` (service token required) and the about page's Status
  section show it.
- Service logs, restarts, and resource graphs are on the Railway dashboard. The healthcheck
  restarts the container when `/healthz` stops answering; `restartPolicyType` in
  `railway.json` covers crashes - including a scheduler thread death, which now exits the
  process on purpose after writing a `scheduler` failure row to the ledger.
- A page that feels slow: the about page's timing table says which kind of page and which
  part. "First byte" high on full loads only is the web server starting cold (see the
  Vercel settings and `RS_SCHEDULER_WARM_INTERVAL_SEC` above). "Server" high with a small
  "API" under it is the network between the hosts or the render; with a large one, it is
  the API's own work, and every API response says how long that took in its
  `Server-Timing: app;dur=` header.
- A search that feels slow: ask the API for it directly and read the same header, which on
  a search names each part beside the total - `embed` (turning the query into a vector;
  near zero when the same text was searched lately), `vector`, `lexical` and `chunks` (the
  three lookups), `hydrate` (reading the papers found) and `signals` (their momentum).
  `curl -s -o /dev/null -D - -H "x-rs-service-token: $RS_SERVICE_TOKEN"
  "$RAILWAY_API_URL/v1/papers?q=learning" | grep -i server-timing`. A first search much
  slower than its repeat, with the time spread over the lookups, is Postgres reading from
  disk: see `SHOW shared_buffers;` on the `postgres` service.
- With the DSNs configured, Sentry holds the tracebacks: backend task and request errors
  in the Python project, page-render and browser errors in the JavaScript one. LangSmith
  holds every LLM call's prompt, tokens, and latency. Both are documented in
  `PUBLISHING.md` under Monitoring.
