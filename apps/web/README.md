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

The API says on every response how long it spent itself (`Server-Timing: app;dur=`), and
the page's header passes that on as one `app` entry: the slowest call of each round, added
up. The total less that is the network between the two hosts plus the render.

`src/lib/vitals.ts` is the same question asked from the reader's side. For a signed-in
reader it records each page view - the route's template, never the address; a full load, a
move inside the site, or back and forward; first byte, first and largest paint, and the
server numbers above - and posts them to `/v1/metrics/pages`. The About page's Status
section shows the result per route. The module is fetched when the browser is idle, so it
is in no page's startup, and a 4xx from the API (an older API, the log switched off,
a signed-out session) stops it for the rest of the visit.

`node scripts/timing-smoke.mjs` (API up, after a build) makes a full load, moves inside
the site and a step back, and reads what the module sent: the right template for each, no
id or filter anywhere in it, a record still delivered from a page on its way out, and
silence after a refusal. It keeps the posts in a proxy of its own, so it writes nothing to
the database and runs against an API that does not have the route yet.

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

It also counts the files that eager script arrives as, and the longest chain of one file
naming the next: a browser cannot ask for a file it has not been told about, so each step
is a round trip that waits for the one before. Both have budgets too (9 files in 3 steps
today, down from 22 in 4).

Four rules keep the numbers where they are:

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
  `serif`. Panels that are fetched later bring their rules with them: as text adopted by
  the document (`lib/lazy-styles.ts`) or compiled into the component (see the Scout
  section).

- **Shared code travels together.** Left alone, the bundler gives every module that two
  islands share a chunk of its own, and the layout's islands share many small ones.
  `astro.config.mjs` gathers them into two: `runtime` (Svelte, which changes with the
  dependency and so stays cached across releases) and `shell` (the site's own shared
  code, listed by file in `SHELL_MODULES`). A module in that list is fetched by every
  page, so only what every page already loads belongs there. `RS_CHUNK_REPORT=<file> pnpm
  build` writes which module landed in which chunk.

Hashed files under `/_astro/` are served `immutable` for a year. The Vercel adapter
writes that rule itself, but after the step of its route list that serves static files,
where it never applies; `astro.config.mjs` moves it ahead once the adapter has written
`.vercel/output/config.json` (`src/lib/vercel-routes.js`, pinned by a test). The icons
and the manifest get a day, and `sw.js` is still checked on every visit. A new release
changes the hashed names, so nothing is ever stale.

**The server's own start** is held down the same way, because on Vercel the first visitor
after an idle spell waits for it. Only the icons the source names are bundled
(`src/lib/icon-names.js` scans `src/` for `lucide:` names; the whole set is 700 kB), and
`src/lib/sentry-server.ts` imports its SDK on the first error instead of at start.
`node scripts/cold-start.mjs` (after a build) times process start to first byte over
several runs; compare two builds with it, since this machine is faster than a serverless
instance.

`node scripts/hydration-smoke.mjs` (API up, after a build) presses each deferred panel
before its code has arrived and checks it still opens once, that the panels wake on their
own, and that a save toggles through the proxy and survives a reload. Error reporting
loads the same way: `src/lib/sentry-client.ts` imports the SDK on idle and replays the
errors it buffered meanwhile.

## Layout and preferences

Display choices live in one envelope in `localStorage` (`rs-prefs`), written only by
`src/lib/prefs.ts` and applied before the first paint by the inline script in
`src/lib/theme-script.js`, which sets one attribute on `<html>` per choice. The two files
hold the same whitelists on purpose - the inline script cannot import - and
`theme-twin.test.ts` runs the script against what `prefs.ts` writes to keep them in step.

The envelope is version 2: `{ v: 2, accent, fontSize, density, motion, view, width, rail,
split, at }`. A missing key is the default, so an empty envelope is the site as a new
reader gets it. A version 1 envelope is read as it stands and rewritten as version 2 on
the next change; nothing a reader chose is dropped. `at` is the time of the last change.

- **View** (`data-view`: `cards` or `table`) re-arranges any list that opts in with
  `ul[data-views]` - the feed, search, For You and the reading list. It is CSS over the one `PaperRow`
  markup (the "View modes" block in `src/components/PaperRow.astro`), so nothing is
  rendered twice. The table needs room and falls back to the list below 48rem;
  `PaperTableHead.astro` is its column legend. `ViewSwitch.astro` is the toolbar control.
- **Width** (`data-width='focused'`) holds the page column to `--focus-width`.
- **Rail** (`data-rail='collapsed'`) shrinks the side rail to icons above 64rem; the
  button at its foot and the `[` key toggle it.
- **Split** puts a preview pane beside the list at 80rem and up; see the next section. It
  is the one choice that is on by default: the stored value is `split: 'off'` and nothing
  else, and `data-split='on'` is set on `<html>` whenever that value is absent, so every
  stylesheet keeps reading the one attribute. An envelope written before 0.23.0 may still
  carry `split: 'on'`; it is read as the default and dropped on the next write. The API
  accepts both words and keeps only `off` (migration 0040 removed the stored `on`s).
- **Presets** (`src/lib/presets.ts`) set view, width, rail and split together from the
  settings panel. A preset is not stored: the active one is worked out from the four
  values, so changing one by hand reads as Custom.

Controls outside the settings panel are plain markup - `button[data-set-view]`,
`button[data-toggle-rail]` - driven by one listener (`src/lib/layout-controller.ts`),
the same pattern as the save buttons.

For a signed-in reader the envelope follows the account. The layout puts the account's
copy on `<html data-account-prefs>`, and the pre-paint script adopts it when its `at` is
newer than the browser's, so a second device paints the right layout on its first frame.
`src/lib/prefs-sync.ts` sends a change to `PATCH /v1/me` after a short pause, and the API
keeps whichever envelope has the newer `at`. The theme and the feed defaults are not in
the envelope and stay with the device.

`node scripts/layout-smoke.mjs` (API up, after a build) presses the controls, applies a
preset, checks a second browser with nothing stored paints the synced layout first, and
walks the preview pane: on with nothing stored, a row press selecting and a name press
opening the page, the pane's bar, the keyboard (`j` `k` `s` `e` `o`), a hovered row
needing no request when pressed, the address, saving from the pane, turning it off and it
staying off, and the panel a row press raises where there is no pane.
A harness that seeds `rs-prefs` must leave `at` out: a stamped seed is sent to the local
account and then adopted by every later run.

## The preview pane and the paper page

Unless it was turned off, and with the window at least 80rem wide, a list wrapped in
`src/components/SplitView.astro` narrows to a column and a pane beside it holds the
selected paper. The wrapper is plain markup and its grid is reserved by CSS from the html
attribute, so nothing shifts when the script arrives. Below 80rem, or with the preference
off, the pane is `display: none` and a preview opens in a sheet over the list instead (see
"Paper sheet" below).

One rule decides what a press on a row means, in every list built on `ul[data-views]` and
at every width: **the paper's name is a link and opens its page; a press anywhere else on
the row or card previews it.** `src/lib/row-press.ts` is that rule - `rowPress(event)`
answers with the row to preview, or nothing for a control inside the row (the name, Save,
a chip, Read, Dismiss, the reading list's buttons), a modified or middle click, or the
click that ends a text selection - and `paneShowing()` says which of the two previews the
press belongs to. The pane's controller and the sheet both import it, so neither pulls in
the other.

Two rules at the end of `PaperRow.astro` are what make that work under a finger, and
neither is decoration. Rows take `cursor: pointer` because Safari on a phone only delivers
a press on plain text to a listener further up the page when the element takes the
pointer. And the byline and the abstract carry an `:active` rule that changes nothing,
because Chrome on a touch screen gives a tap to the nearest element that reacts to one,
judged over the whole patch the finger covered, and stops counting a row once something
inside it reacts: without the rule a thumb on the byline lands on the name above it or a
chip below. `phone-smoke` taps with a thumb-sized touch to hold that.

- **What the pane shows** is `src/components/PaperPreview.astro`, rendered on the server
  by the partial route `src/pages/partials/paper/[...id].astro` - so the math is typeset
  there and KaTeX stays out of client bundles. The fragment is the same for every reader
  (the save state is copied from the row) and is cached like a catalogue page.
- **The behaviour** is `src/lib/preview-controller.ts`: a row press selects the row
  (`aria-current`) and loads its fragment, `j` and `k` move, `o` or Enter opens the full
  page (a real press on the row's name, so the title morph and the click log follow),
  `s` and `e` press the row's own Save and Dismiss buttons, Esc closes, and `?p=` in the
  address brings a reload back to the same paper. Dismissing the selected paper - by key
  or by button - moves the pane on to the next row, or the previous one at the end of the
  list. It is imported only when the pane is on screen (`loadPreviewWhenNeeded` in
  `layout-controller.ts`), together with `src/styles/preview.css`, which styles the
  fragment - a partial response carries no stylesheet of its own.
- **The pane's bar** (`[data-preview-bar]` in `SplitView.astro`, hidden until a paper is
  selected) says where the selection is in the list ("3 of 20") and has previous, next
  and close buttons, which do what `k`, `j` and Esc do. The count is kept true when rows
  leave or return: `Telemetry.svelte` announces `rs:rows-changed` after a dismissal and
  after its undo. The bar's rules live in `preview.css` with the rest of the pane's, so
  they stay out of the feed's blocking stylesheet. The preview's own title is a link to
  the paper's page; it carries no transition name, since a second name for the same
  paper on one page would cancel the row's morph.
- **Loading ahead.** `prefetchFragment` in `src/lib/paper-fragment.ts` fetches a fragment
  into the cache before it is asked for: after a mouse rests on a row for 120ms, and for
  the row beyond the one `j` or `k` just moved to. One request at a time, none when the
  browser reports data saving, and a press on a row whose fragment is already on its way
  waits for that request instead of starting a second.
- **Rows give way to the pane**: a list row keeps its title, one line of authors and
  venue and one unwrapped line of keywords - the abstract and the row's own Read link go,
  since the pane has both - and the table drops to title, field, citations and save. Those
  rules are the "Split view" block at the end of `PaperRow.astro`.
- **Before the first paper arrives** the pane shows loading lines (`[data-preview-skeleton]`
  in `SplitView.astro`, CSS only). The controller replaces the pane's contents when the
  fragment lands; the resting text ("Pick a paper...") is what Esc leaves behind.

The paper page (`src/pages/papers/[...id].astro`) is two columns when its own column is at
least 56rem wide - a container query, so it holds with the rail open or collapsed and with
the focused width: the reading column (title, abstract, related work) and a details column
(save, ask, cite, signal, facts, categories, keywords) that stays pinned while the window
is tall enough to show all of it. Narrower, the document order - head, details, body - is
the single column. The way back to the feed is a link above the title.

- **The reading-list card.** For a reader whose list could be read, the details column
  carries a card under the actions: the paper's status (`LibraryStatus.astro`), its tags,
  its note and the edit button - the reading list's own pieces, driven by the same
  `src/lib/library-controller.ts` and `LibraryEditor.svelte`. The card comes from
  `GET /v1/me/saved/paper/{id}` (`fetchSavedEntry`), which answers for an unsaved paper
  too, so the card is always in the page and `hidden` while the paper is not saved. The
  save controller announces every toggle (`SAVE_CHANGED` in `src/lib/list-events.ts`) and
  the library controller shows or hides the card on it; removing a paper deletes what was
  kept with it, so a card that comes back is empty. Against an API from before that route
  (a 404) the page falls back to `GET /v1/me/saved/ids` for the save button and renders no
  card.
- **Related work** is `PaperRow` rows (compact, no abstract), with save buttons lit from
  the saved ids. Two or three lists share a tab strip (`src/lib/related-tabs.ts`); one
  list is just a list. Every list is in the page and the first is marked `data-active`:
  which one shows is CSS, applied only once the pre-paint script has run
  (`html[data-theme]`), so without script the lists stack under their own headings. A
  list longer than six rows shows six and a "Show all" button.

## The reading list

`src/pages/saved.astro` (the route is `/saved`; the page, the rail and the home page all say
"Reading list") is a paper list like the feed - the same `PaperRow`, the view switch and the
preview pane - with what a reader keeps with a paper added to each row's chip strip.

- **Shelves.** The All tab groups the list as Reading, To read and Done
  (`groupByStatus` in `src/lib/library.ts`); Done is a closed `<details>`. A status tab is
  one list. Every shelf is in the document even when empty, hidden, so a paper has
  somewhere to move to. The tabs and shelves carry counts from `counts` on
  `GET /v1/me/saved`, which honour the tag and the search; an API without the field
  renders no numbers.
- **Status** is `src/components/LibraryStatus.astro`: three buttons
  (`[data-set-status]`) and, on the same element, the row's record - `data-status`,
  `data-tags`, `data-note`, `data-title`. Plain markup, no island per row.
  `src/lib/library-controller.ts` hears every press, sends the PATCH, repaints, moves the
  counts, and places the row: to the top of its new shelf on the All tab, collapsed out
  (hidden, not removed) on a status tab. `[data-library-message]` is the page's
  `role="status"` line and Undo puts the row back where it was.
- **Tags and note** are edited in one dialog, `src/components/LibraryEditor.svelte`,
  hydrated at the first press on any `[data-edit-library]`. After a save it hands the
  result to `applyLibraryEdit`, which rewrites the row's chips and note mark.
- **In the preview pane** the controller adds the same status control, the tags and the
  whole note under the paper's actions. `preview-controller.ts` announces what it shows
  (`rs:preview-shown`) and is told when rows move or hide (`rs:rows-changed`); the two
  event names live in `src/lib/list-events.ts` so neither controller imports the other.
  The pane skips rows a reader cannot see - hidden ones, and those in a closed shelf.
- **The table** gets a Status column and an edit cell only where rows have them
  (`--table-status-col`, set on `<main>` by a `:has()` rule in `PaperRow.astro`); beside
  the pane the status takes the citations' place.
- **Styles** for all of it are `src/styles/library.css`, a plain stylesheet: half of what
  it styles is built in the browser and would carry no component scope.

`node scripts/library-smoke.mjs` (API up, after a build) saves three papers under a tag of
its own, drives the status buttons from a row and from the pane, Undo, the editor, the
counts, the keyboard past the closed shelf, the table column and the phone layout, and
removes the papers again.

## The profile and the avatars

`src/pages/profile.astro` is an identity band over four tabs: Overview, Interests,
Appearance, Account.

- **Tabs are links.** The tab is in the address (`/profile?tab=appearance`) and the server
  renders that panel shown and the others `hidden`, so a tab works as a plain navigation.
  The page's script makes the switch instant and keeps the address in step with
  `history.replaceState`; the keys are `tabAfterKey` in `src/lib/tabs.ts`. The underline is
  its own element so it can carry a `view-transition-name` and glide between tabs.
- **Five independent reads** in one `Promise.all`: the account, `GET /v1/me/summary`
  (`fetchSummary`), `GET /v1/me/recent` (`fetchRecentViews`, with `viewed_at` by paper id),
  `GET /v1/me/history` and the interests. Each block says so on its own when its read
  failed. The summary has one more case: a 404 is an API one release behind the page, and
  then the numbers and the reading-list card are left out rather than reported as broken.
- **Highlights** are counted by the server only when it syncs them (`RS_HIGHLIGHTS_SYNC`).
  Otherwise the summary sends null and the page's script fills the tile from this
  browser's own store (`localHighlightCounts` in `src/lib/highlights.ts`) and says
  "in this browser".
- **The avatars** are ten owls. `src/lib/avatars.ts` is the list of names - the server
  stores a bare slug and checks only its shape - and `src/lib/avatar-art.ts` is the
  drawings, as SVG markup built from constants with every colour an attribute on its
  shape. `AvatarArt.svelte` places one with `{@html}` and brings a single rule to the
  stylesheet every page loads first; a per-role palette in CSS would be paid for by every
  page. A stored name the list no longer has falls back to initials.
- **A save shows at once.** `src/lib/account-live.ts` carries what was just saved - a
  picture, a name, the number of interests - to the parts of the page rendered before it:
  the header menu (`AvatarMenu.svelte`), the band (`LiveAvatar.svelte`) and the overview's
  tiles. It keeps the latest as well as dispatching it, because the header menu hydrates
  when the browser is idle and may not have been listening; it forgets at the next
  navigation, which renders from the account again.
- **The picker** (`AvatarPicker.svelte`) saves on choice and puts the previous picture
  back, everywhere, when the save fails. It is one tab stop: arrows walk the grid by the
  columns the layout produced, Home and End jump, Enter or Space chooses.
- **Appearance** is `AppearanceControls.svelte`, the one implementation of theme, accent,
  text size, density and motion over `src/lib/prefs.ts`. The settings drawer and the
  profile both mount it; each instance re-reads the stored choices on `rs:prefschange` and
  `rs:themechange`, so the two agree while both are on screen. The `scope` prop keeps
  their view-transition names apart.

`node scripts/profile-smoke.mjs` (API up, after a build) walks the tabs by pointer and
keyboard, checks the numbers against the reading list's own, picks an avatar and reloads,
fails a save, renames, and sets the appearance from both places. It runs a second copy of
the site against a stand-in API for the two states that cannot be clicked into - no
summary route, and every read failing - and writes the page at four widths and both
themes to `.smoke/profile-*.png`. The local account's avatar is put back at the end; the
name and the appearance never reach the API.

## New since the last visit, opened papers, first run

Three things the feed knows about the reader. None needs a migration and each degrades to
nothing against an API that does not have its half yet.

- **New since the last visit.** `src/middleware.ts` keeps a device cookie, `rs-visit`
  (`{prev, last}`, httpOnly, a year), for signed-in renders of the shell only: `last` is
  the latest request, rewritten at most every five minutes, and a gap of more than thirty
  minutes starts a new visit, moving the old `last` to `prev`. `prev` is what "since"
  means and it holds still for a whole visit (`advanceVisit` in `src/lib/visit.ts`). The
  page reads it as `Astro.locals.visit.since`. The front page asks for the count in the
  same `Promise.all` as the list (`arrived_since` on `GET /v1/papers`, `limit=1`, same
  filters) and shows it as a pill beside the heading, linking to `?new=1`, which adds the
  facet to the list itself and a chip to remove it. Rows whose `arrived_at` is later carry
  a dot and a hidden phrase for screen readers (`fresh` on `PaperRow`). The day in the
  label ("yesterday", "Tuesday") is in the reader's zone: the layout's script writes the
  zone name to `rs-tz` (`rememberZone`), and until that cookie exists the label says
  "your last visit" rather than guess. An API that sends no `arrived_at` would ignore the
  facet and count everything, so the page checks for the field before it shows a number.
- **Opened papers.** `GET /v1/me/seen/ids` lists what the account clicked, dwelt on or
  opened the PDF of in the last thirty days, read beside the list on the feed, search and
  For You. `PaperRow` takes `opened`: `undefined` means the page does not track opens and
  no mark is rendered at all; a boolean renders the mark (a check and the word, at the
  head of the byline, never colour alone) hidden until the row has the `opened` class.
  That is how a press marks a row at once without a reload - `markOpened` in
  `src/lib/opened.ts`, called by `Telemetry.svelte` for a title or quick-link press and by
  `preview-controller.ts` when the keyboard moves the pane to a row, which is also logged
  as a click with surface `preview` (the row the pane selects on its own is neither). The
  table has no room for the word and draws a tick before the title. "Dim opened papers"
  in settings stores `opened: 'off'` (`html[data-opened='off']`), which hides all of it;
  like `split`, only the non-default value is kept.
- **First run.** `src/components/SetupCard.astro` is rendered above the feed when the
  account has no interests and nothing saved, or when the address asks for it
  (`/?setup=1`, where For You's "0 interests" line points). Plain markup with
  `src/lib/setup-controller.ts` behind it: fields are toggle buttons, topics are chips
  cloned from a `<template>`, a layout preset applies at once to the page behind, and
  saving writes the lot through `PUT /api/me/interests` and opens For You. "Not now" only
  removes the card. Either way the browser gets `rs-setup=done`, and so does any browser
  the server sees an established account from, so the front page stops asking the API
  for interests on every render. The topic form's submit listener is registered in the
  capture phase: the client router listens for unprevented GET forms and would otherwise
  navigate before the controller ran. The card has no scoped style block: its rules are
  `src/styles/setup.css`, imported by address (`?url`) and linked through the layout's
  `head` slot only on the renders that show the card, so they stay out of the feed's
  blocking sheet for everyone else. `verify-styles` fails the build if that sheet goes
  missing.

`node scripts/feed-smoke.mjs` (API up, after a build) plays a returning reader, a first
visit and a browser with no zone; opens rows by press and by keyboard and checks what is
logged; switches the treatment off; and drives the card through choosing, saving and
"Not now". Beacons and the save are answered by the probe and never reach the API.

## The phone: bottom bar, short rows, paper sheet

At 40rem and narrower the site is arranged for one hand. Nothing here has a server half.

- **Bottom bar.** `src/components/BottomNav.astro`, plain markup in the layout and
  `display: none` above 40rem: Feed, For you and Reading list are links, Scout raises
  Scout's sheet (`data-open-scout`; see the next section), and More carries the same
  `data-open-rail` as the header's menu button, so it opens the drawer with everything
  else. The header
  drops its own menu button at this width. `--bottom-bar` (`src/styles/global.css`) is the
  room the bar takes, home indicator included, and `0px` wherever there is no bar: the
  body's bottom padding, the reading-list toast and the search panel's height all add it
  rather than asking how wide the window is.
- **Short rows.** In a list that opts in to views (`ul[data-views]`: the feed, search,
  For You, the reading list) a row on a phone is the title, one line of byline and one
  unwrapped line of chips. The abstract excerpt and the Read link are hidden; the sheet
  has both. Cards are left alone - a reader who chose them chose the abstracts - and the
  reading list's chip line still wraps, because it carries the status buttons and tags.
  The rules are the phone tier of `PaperRow.astro`.
- **Paper sheet.** `src/lib/paper-sheet.ts`. Wherever a list has no pane showing beside
  it - a phone, a window under 80rem, or Preview turned off - a row press (the rule in
  `row-press.ts`; the name itself opens the page) raises the paper's fragment
  (`/partials/paper/<id>`, the same one the preview pane shows, fetched and cached by
  `src/lib/paper-fragment.ts`, which both share) in a dialog over the list, announced with
  the same `rs:preview-shown` event - so `library-controller.ts` adds the status, tags and
  note under it on the reading list without knowing which of the two it is in. Open is a
  fact of the address, `#paper=<id>`, added through the client router's `navigate`: the
  router treats a move between two fragments of one page as a scroll and not a
  navigation, which is what makes Back close the sheet without refetching the list, and a
  return from the paper's full page land on the list with the sheet still up. Closing by
  hand (the button, a press outside, Escape, a pull on the grip past 96px or a flick)
  goes back one entry; arriving straight on a sheet address leaves nothing to go back to,
  so the fragment is dropped from the address instead. Focus and the scroll lock are
  `src/lib/overlay.ts`. The row whose sheet is up carries `aria-current`, so closing it
  shows where the reader was. At 40rem and narrower it is a sheet from the bottom with a
  grip to pull; wider, the same dialog is a panel at the right edge, the full height of
  the window, with nothing to drag (`src/styles/sheet.css`).
- **Loaded only where it is needed.** The layout's script imports
  `src/lib/sheet-controller.ts` when the page has a list and no pane is showing, and
  checks again after a navigation, a change of width, the Preview switch and Scout
  docking. It is imported from that script rather than hydrated as an island of its own:
  as a separate entry it split code it shares with the layout into extra requests for
  every reader. Until it arrives a row press does nothing and the name is a plain link.
- **Styles that load with their code.** `src/lib/lazy-styles.ts`. A stylesheet imported
  the plain way from a lazily loaded module is not lazy: the build writes it into the
  HTML of every page that could reach the module. The pane's and the sheet's rules are
  imported as text (`preview.css?inline`, `sheet.css?inline`) and adopted by the document
  when their module starts; an adopted sheet survives the router's swap of the head.
  `verify-styles` fails the build if either set of rules turns up in a page again.
- **Scroll lock.** `lockBodyScroll` sets `overflow: clip` on the body, not `hidden`.
  With both the root and the body hidden the body became a scroll container, and the
  sticky header slid off with the page whenever a lock landed after scrolling.

`node scripts/phone-smoke.mjs` (API up, after a build) checks the bar, the row heights,
and the sheet: every way it opens and closes, Back, Forward, a reload, the full page and
back, each list that can raise one, and that a wide window fetches none of it. It reads
only; beacons are answered by the probe.

## Scout: the search field, the dock and the sheet

Scout has one conversation (`src/lib/chat-state.svelte.ts`) and two places that can show
it. Nothing here has a server half.

- **Under the search field**, where it has always been (`Omnibox.svelte`). Pressing
  anywhere else closes the panel; the conversation stays.
- **In a place of its own** (`ScoutDock.svelte`), which is one of two things by width.
  At 80rem and wider it is a column docked at the right edge under the header: not a
  dialog, no focus trap, no scroll lock, because the page beside it staying usable is the
  point. Below that it is a sheet over the page - from the side on a tablet, full height
  from the bottom on a phone - and behaves as every other sheet does (`lib/overlay.ts`).

`src/lib/scout-dock-state.svelte.ts` decides which. **Dock** in the search panel's foot
(shown where there is room for the column), `[data-ask-scout]` on a paper and
`[data-open-scout]` in the bottom bar all call `openDock()`; Undock puts the conversation
back under the search field and opens it there. The choice of the column is kept on the
device (`rs-scout-dock` in localStorage, beside the theme and not in the preferences
envelope, since it is about this window). The sheet is never remembered.

- **The page makes room.** The pre-paint script reads the stored choice and sets
  `html[data-scout='docked']`; `global.css` turns that into `--scout-dock: 26rem` at 80rem
  and up, and the main column, the footer and the rail's position all add the variable.
  While docked the rail is drawn collapsed, and below 90rem the preview pane is taken out
  (`data-split` removed) because a list, a pane and the column do not fit. Both are
  derived on every apply and never written to `rs-prefs`, so undocking gives back
  exactly the reader's own layout; `theme-script.js` and `applyPrefAttributes` hold the
  same rule and `theme-twin.test.ts` compares them across the widths. `relayout()` in
  `prefs.ts` re-applies and fires `rs:layoutchange`, which the layout and preview
  controllers follow - not the preferences event, which would sync to the account.
- **It survives navigation.** The layout renders one empty `aside[data-scout-dock]` with
  `transition:persist`; the column is mounted into it by hand (`src/lib/scout-dock.ts`)
  and the router carries the element, the mounted component and its scroll position from
  page to page.
- **One set of rules for a typed line.** `src/lib/scout-send.ts`: a plain line is the
  quick answer, `/ai` asks the model, `/deep` researches in steps, `/web` searches the web,
  and an unfinished command sends nothing. The search field and the column's composer
  both go through it.
- **Loaded when shown.** The thread (`ScoutPanel`, `ChatMessage`, `WebHitCard`) is
  imported the first time a conversation is on screen, by whichever place shows it first;
  the column's own component and styles (`styles/scout-dock.css?inline`, adopted like the
  pane's) come with the first `openDock()` or with a page that opens docked. A page with
  no conversation fetches none of it.
- **Styles compiled into the code.** The three thread components carry
  `<svelte:options css="injected" />`. They are never in the page as it arrives, and
  Astro leaves the scoped CSS of a component it never server-rendered out of the build
  (withastro/astro#9093); the earlier answer was to render hidden copies in the layout,
  which put their rules in every page's blocking CSS, and importing them lazily on top of
  that made the build link a second copy. Injected, the rules arrive with the component
  and Svelte appends a `<style>` to the head on mount. The router's head swap would drop
  those on the next navigation, so `src/lib/injected-styles.ts` remembers them before a
  swap and puts back the ones that went missing. `verify-styles` checks these rules are
  in a script and in no stylesheet.

`node scripts/scout-smoke.mjs` (API up, after a build) walks it: docking and what the
layout does at 1440 and 1280, a narrowed and widened window, navigation and a reload with
the column open, the thread's styles after a swap, the pinned paper, Undock and Close, the
tablet and phone sheets, and that nothing of Scout's is fetched by a page that never opens
it. The chat endpoint is answered by the probe, so no question reaches a model.

## Paper versions

The API sends two facts about revisions and they are deliberately separate: `revised_at`
(the paper has been revised, and when - known for every stored paper, because it is read
from the source's dates) and `version` (the revision number - known only for papers
fetched since it started being kept). `src/lib/versions.ts` turns them into words and
never invents a number: a row reads "v3, revised Nov 30", or "revised Nov 30" when the
number is missing, and nothing at all for a paper still at its first version.

- **Rows** carry the mark in the byline (`.rev` in `PaperRow.astro`) in both forms; the
  table and the list beside the preview pane show the short one ("v3") and keep the phrase
  for screen readers. The table gives it an `auto` track after the title, which costs the
  title nothing on rows without one.
- **The preview pane** has a Version fact, and **the reading list** flags a paper revised
  after it was saved.
- **The paper page** draws the history from `GET /v1/papers/{id}/versions`, fetched in the
  same round as everything else. Only versions the corpus fetched are recorded, plus the
  first, so `versionTimeline` fills each run in between with a "not observed" row rather
  than implying a complete record.
- **`?revised=1`** narrows the feed and search to revised papers; the filter sidebar has
  the checkbox and the feed shows a removable chip.

## Saved views

A saved view is a name over two things: the feed's filters and how the list was arranged
(list, cards or table, with or without the preview pane). The width and the rail are not
part of one - they describe the window, not the reading. An account keeps up to twelve,
numbered in the order it chooses, and `GET/POST /v1/me/views` and
`PATCH/DELETE /v1/me/views/{id}` are the whole API.

- **The open view rides the URL** as `view=<id>` behind the filters, so the toolbar button
  can say "View: RL radar" on the server render, and the pager, the technique pills, the
  filter chips and the filter sidebar all carry it. Changing a filter from inside a view
  therefore stays inside it, which is what lets the menu offer to write the change back.
  An id the account no longer has is ignored and the address opens as plain filters.
  `view` also counts as a filter for the cookie defaults: a view that holds no filters
  must open as the plain last week, not as the device's idea of the front page.
- **The menu** is `src/components/ViewsMenu.svelte`, hydrated on demand; the feed fetches
  the list alongside the papers and passes it down, so opening the menu costs no request.
  The pure half - what a query keeps, the one-line description, whether the page has
  drifted from its view, the words for each refusal - is `src/lib/views.ts`.
- **Opening a view** navigates to its filters and applies its layout as the new page is
  swapped in, so both arrive as one change. A press that opens another tab changes
  nothing in this one.
- **Edits name the revision they were made against.** The API refuses one made against an
  older copy and sends the current row with the refusal; the menu takes it and says so.
  The other refusals carry a code too (`name_taken`, `limit_reached`, `name_invalid`,
  `not_found`), and names are unique per account whatever their case.
- **The server reduces a submitted query** to the feed's own parameters, so a stored view
  can only ever be a set of filters; `viewHref` reduces it again before it becomes a link.

`node scripts/views-smoke.mjs` (API up, after a build) saves the page, drifts it and
writes it back, has a second writer rename the view underneath the menu, opens a view
with a different layout, reorders and deletes. It removes every view it makes.

## Releases and the changelog

`src/data/releases.ts` is the release list, newest first, written for a reader of the site.
The project is on 0.x: a release that adds something a reader can use is a minor bump, a
release of fixes is a patch, and there is no 1.0.0 until the owner decides there is.
Everything else is derived from it:

- **`/changelog`** renders it. Which releases are new to a reader is decided in the
  browser from the one they last opened that page at (`rs-seen-release` in localStorage):
  the "New" marks are in the markup, hidden, and the page's script reveals the ones that
  apply and records the visit. Someone with nothing stored is shown the newest alone.
- **The rail's What's new entry** carries a dot and the version until that visit; the
  collapsed rail keeps the dot as a pip on the icon.
- **The footer** reads "Web 0.22.1 (a1b2c3d) - API 0.22.1 (a1b2c3d)". The web half is the
  newest entry's version and `VERCEL_GIT_COMMIT_SHA` where the host sets it; the API half
  comes from the status request the footer already makes.
- **The skew warning.** `MIN_API_VERSION` in the same file is the oldest API this build
  works against. When the API reports less - the minutes after a release when the site
  has deployed and the backend has not - the footer and the about page say so.
  `deploy/verify.sh` reads the same line and fails on it.
- **`CHANGELOG.md`** at the repository root is generated: `node scripts/changelog.mjs`
  writes it, `--check` compares. The data file imports nothing and uses only erasable
  types so Node can load it directly. CI does not run the script; the same comparison is
  a test (`src/data/releases.test.ts`), beside the ones that hold the newest entry equal
  to the version in `package.json` and `pyproject.toml`.

`src/lib/releases.ts` is the comparison and storage half and deliberately does not import
the list: the rail and the footer ship on every page and take the version as a prop, so
the changelog's text is only in the changelog page's bundle. The build stamp and the
API-behind-the-site message are in `src/lib/release-skew.ts`, apart from it, because the
rail's code loads with the page and the footer's does not.

## Filters, math, and the reader

The feed is URL-driven: the filter sidebar's Extract button serializes its controls into query
params (`kind`, `group`, `category`, `days` or `year`/`month`, `author`, `venue`,
`min_citations`, `revised`, `sort`) and navigates, so every filtered view is a shareable URL and applied
filters render as removable chips. `src/lib/taxonomy.ts` is a display-only mirror of the Python
taxonomy — the server is authoritative for filtering, so drift shows as an empty result, never
wrong data.

The window and the order are the two settings changed most, so they are also beside the feed's
heading: two `<details data-menu>` menus, each labelled with what the list is showing, whose
entries are plain links built by `pickHref` in `src/lib/list-picks.ts` from the list as rendered.
"As rendered" includes anything that came from the reader's saved defaults, because an address
that names a filter no longer gets those defaults; and a link never comes out as a bare `/`,
which would hand the page back to them. Neither setting has a chip (a year keeps one - the menu
does not offer years), the Filters count still includes both, and `layout-controller.ts` closes an
open menu on a press outside, on Escape and when the other one opens. The chips share the
toolbar's row with the quick pills.

Titles and abstracts render inline LaTeX server-side (`src/lib/math.ts`, KaTeX): the raw string
is segmented first, text segments are HTML-escaped exactly like the digest body, math segments
render, and broken TeX falls back to escaped source. `src/lib/math-text.ts` has the client-safe
`stripMath` used by the command palette and document titles — no KaTeX ships to the browser.

`?read=1` on a paper page deep-links into the in-app PDF reader (pdf.js, loaded only when the
overlay opens; arXiv PDFs are fetched directly thanks to their wildcard CORS header — the
`/api/[...path]` proxy shape is the fallback if that ever changes).
