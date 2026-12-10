// What every page makes the browser fetch before it is usable, held to a budget.
//
// Runs against the build in dist/ with no API behind it (pages degrade to their empty
// states, which is all the shell needs), so it works in CI. For each page it reads the HTML
// the server sends and adds up:
//
// - eager script: module scripts, modulepreloads, and the code of islands that hydrate on
//   load, each followed through its static imports. Islands that wait (idle, visible,
//   ondemand, media) are counted separately - they cost bytes but not the first paint.
// - eager requests and steps: how many files that script is, and the longest chain of one
//   file naming the next. A browser cannot ask for a file it has not been told about, so
//   every step is a round trip that starts only when the one before it has finished.
// - render-blocking CSS: every stylesheet link.
// - font preloads: the woff2 files the page asks for up front.
//
// Sizes are gzip, because that is what crosses the wire. `--report` prints the table and
// exits 0 whatever the numbers; without it a page over budget fails the run.
//
// Run after `pnpm build`:  node scripts/perf-budget.mjs [--report] [--verbose]
// (--verbose lists each eager script with its size, largest first).

import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const PORT = 4393;
const BASE = `http://127.0.0.1:${PORT}`;
const CLIENT_DIR = fileURLToPath(new URL('../dist/client', import.meta.url));
const ENTRY = fileURLToPath(new URL('../dist/server/entry.mjs', import.meta.url));
const REPORT_ONLY = process.argv.includes('--report');
const VERBOSE = process.argv.includes('--verbose');

// Budgets in gzip kB. Set a little above what the build measures today, so they catch a
// regression rather than record an aspiration: raise one only with a reason in the commit.
const BUDGETS = {
  // Measured 48.6, and 48.9 when a Sentry DSN is built in (the loader, not the SDK): the
  // Svelte runtime, the omnibox, the rail, the theme toggle, the router, and the layout and
  // preference modules. The preview pane's own code is not in this number: it is fetched
  // only when the pane is on screen. The number is not the same everywhere: CI's Node
  // compresses the same build to a few dozen bytes more than a newer one does, so a local
  // run that prints 50.0 and passes can fail there. Keep a hundred bytes clear (--verbose
  // lists the files to add up). What the footer says about a build left the chunk the rail
  // loads (lib/release-skew.ts) to make room at 50. Lowered from 50 to 49 when the
  // conversation thread left the search field's chunk: it is fetched the first time a
  // conversation is shown, by the field or by Scout's docked panel, and the page measures
  // 48.2 with the dock's state and send rules added. Lowered from 49 to 46.5 when the
  // shared modules were gathered into two chunks (astro.config.mjs): sixteen files' worth
  // of import and export statements went with them, and the page measures 45.9.
  eagerJs: 46.5,
  // Measured 9: the two scripts in the head, the three eager islands and the Svelte
  // adapter, and the three files they share (the router, the runtime, the shell). It was
  // 22 when every shared module had a chunk of its own. A new shared helper shows up here
  // as one more request; put it in SHELL_MODULES if every page loads it, or keep it out of
  // the eager islands if not.
  eagerRequests: 10,
  // Measured 3: a script, the shell it imports, the runtime the shell imports. It was 4.
  eagerSteps: 3,
  // Measured 22.7 on the feed (layout + math + the feed's own), 10.5 on a page without
  // math. Raised from 22 when the feed gained its cards and table arrangements and the
  // split view: those are chosen before first paint, so their rules have to be in the
  // blocking sheet or the page would re-arrange itself as a later sheet arrived. What the
  // pane holds is styled by a sheet that loads with the pane. Raised from 24 (the feed
  // measured 24.0, so nothing could be added) to 24.5 when the shell gained the release
  // mark in the rail and the version and skew lines in the footer: about 150 bytes, on
  // every page because the rail and the footer are. Raised from 24.5 to 25 when rows
  // learned to show what the reader has opened and what arrived since their last visit:
  // both are classes the server renders, so the rules have to be there at first paint.
  // The first-run card's rules are not in this number (styles/setup.css is linked only
  // when the card is drawn). Raised from 25 to 25.5 for the phone: the bottom bar and the
  // short rows are what a phone paints first, so their rules cannot arrive later, and they
  // came to about 330 bytes. The same change took the pane's rules out of every page -
  // "a sheet that loads with the pane" above had never been true: the build wrote that
  // sheet into each page's HTML as an inline block, which this number does not count.
  // It, and the phone sheet's, now travel inside their modules (lib/lazy-styles.ts), and
  // verify-styles.mjs fails if either turns up in a page again. Lowered from 25.5 to 24.5
  // when the thread's rules (the messages, the result cards, the web hits) left the sheet:
  // those components are never in the page as it arrives, so their styles are compiled
  // into their code (css="injected") instead of anchored into every page's CSS. The
  // docked column's own layout rules are here - it is laid out before first paint - and
  // the feed measures 24.0.
  blockingCss: 24.5,
  // Omnibox, theme toggle, rail - plus the terms dialog for a reader who still owes it.
  eagerIslands: 4,
};
// The latin text face has to be preloaded on every page, or the first paint is a fallback
// font that then swaps.
const REQUIRED_FONT_PRELOAD = /inter-latin-wght-normal\.[\w-]+\.woff2$/;

const PAGES = ['/about', '/', '/topics'];

if (!existsSync(ENTRY)) {
  console.error('perf-budget: dist/server/entry.mjs not found - run `pnpm build` first.');
  process.exit(1);
}

function portFree(port) {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, '127.0.0.1');
  });
}

if (!(await portFree(PORT))) {
  console.error(`perf-budget: port ${PORT} is in use - stop whatever holds it and rerun.`);
  process.exit(1);
}

const gzipSizes = new Map();
function gzipSize(urlPath) {
  if (gzipSizes.has(urlPath)) return gzipSizes.get(urlPath);
  const file = `${CLIENT_DIR}${urlPath.split('?')[0]}`;
  const size = existsSync(file) ? gzipSync(readFileSync(file)).length : 0;
  gzipSizes.set(urlPath, size);
  return size;
}

// What a chunk imports statically. Dynamic import() is left out on purpose: that code
// loads when something asks for it, which is the point of splitting it.
const staticImports = new Map();
function importsOf(urlPath) {
  if (staticImports.has(urlPath)) return staticImports.get(urlPath);
  const found = [];
  staticImports.set(urlPath, found);
  const file = `${CLIENT_DIR}${urlPath}`;
  if (!existsSync(file)) return found;
  const source = readFileSync(file, 'utf8');
  const dir = urlPath.slice(0, urlPath.lastIndexOf('/') + 1);
  const pattern = /(?:^|[;\s}])(?:import|export)\s*(?:[\w*${},\s]+from\s*)?["'](\.{1,2}\/[^"']+)["']/g;
  for (const match of source.matchAll(pattern)) {
    found.push(new URL(match[1], `http://x${dir}`).pathname);
  }
  return found;
}

// A chunk plus everything it imports statically.
function withStaticImports(urlPath, seen) {
  if (seen.has(urlPath)) return;
  seen.add(urlPath);
  for (const next of importsOf(urlPath)) withStaticImports(next, seen);
}

// The longest chain that starts at this file: 1 for a file that imports nothing. Module
// graphs here have no cycles between chunks, but a guard costs nothing.
const chainLengths = new Map();
function chainLength(urlPath, path = new Set()) {
  if (chainLengths.has(urlPath)) return chainLengths.get(urlPath);
  if (path.has(urlPath)) return 0;
  path.add(urlPath);
  const longest = 1 + Math.max(0, ...importsOf(urlPath).map((next) => chainLength(next, path)));
  path.delete(urlPath);
  chainLengths.set(urlPath, longest);
  return longest;
}

function attr(tag, name) {
  const match = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return match ? match[1] : null;
}

function measure(html) {
  const eager = new Set();
  const eagerRoots = new Set();
  const deferred = new Set();
  const css = new Set();
  const fonts = [];
  const islands = {};

  for (const tag of html.match(/<link\b[^>]*>/g) ?? []) {
    const rel = attr(tag, 'rel');
    const href = attr(tag, 'href');
    if (!href) continue;
    if (rel === 'stylesheet') css.add(href);
    if (rel === 'modulepreload') withStaticImports(href, eager);
    if (rel === 'modulepreload') eagerRoots.add(href);
    if (rel === 'preload' && attr(tag, 'as') === 'font') fonts.push(href);
  }
  for (const tag of html.match(/<script\b[^>]*>/g) ?? []) {
    const src = attr(tag, 'src');
    if (src && attr(tag, 'type') === 'module') {
      withStaticImports(src, eager);
      eagerRoots.add(src);
    }
  }
  for (const tag of html.match(/<astro-island\b[^>]*>/g) ?? []) {
    const directive = attr(tag, 'client') ?? 'load';
    islands[directive] = (islands[directive] ?? 0) + 1;
    const bucket = directive === 'load' || directive === 'only' ? eager : deferred;
    for (const name of ['component-url', 'renderer-url', 'before-hydration-url']) {
      const url = attr(tag, name);
      if (url) withStaticImports(url, bucket);
      if (url && bucket === eager) eagerRoots.add(url);
    }
  }
  // Code an eager island already pulled in is not paid for again by a deferred one.
  for (const url of eager) deferred.delete(url);

  const sum = (urls) => [...urls].reduce((total, url) => total + gzipSize(url), 0);
  return {
    eagerFiles: [...eager].map((url) => [url, gzipSize(url)]).sort((a, b) => b[1] - a[1]),
    eagerJs: sum(eager) / 1024,
    eagerRequests: eager.size,
    eagerSteps: Math.max(0, ...[...eagerRoots].map((url) => chainLength(url))),
    deferredJs: sum(deferred) / 1024,
    blockingCss: sum(css) / 1024,
    fonts,
    islands,
    eagerIslands: (islands.load ?? 0) + (islands.only ?? 0),
  };
}

// No API on purpose: port 9 refuses at once, and every page renders its degraded state.
const server = spawn('node', [ENTRY], {
  env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), API_URL: 'http://127.0.0.1:9' },
  stdio: 'ignore',
});

let failed = false;
try {
  let up = false;
  for (let attempt = 0; attempt < 60 && !up; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    up = await fetch(`${BASE}/about`).then(
      (response) => response.status < 500,
      () => false,
    );
  }
  if (!up) throw new Error('the built server did not answer on /about');

  const kb = (value) => value.toFixed(1).padStart(7);
  console.log('gzip kB; budgets: ' + JSON.stringify(BUDGETS));
  console.log('');
  console.log(
    'page'.padEnd(12) + 'eager js'.padStart(9) + 'files'.padStart(7) + 'steps'.padStart(7) +
      'later js'.padStart(10) + 'css'.padStart(8) + '  islands'.padEnd(34) + 'font preloads',
  );
  for (const path of PAGES) {
    const html = await fetch(`${BASE}${path}`).then((response) => response.text());
    const result = measure(html);
    const islandText = Object.entries(result.islands)
      .map(([directive, count]) => `${directive} ${count}`)
      .join(', ');
    console.log(
      path.padEnd(12) + kb(result.eagerJs) + '  ' + String(result.eagerRequests).padStart(7) +
        String(result.eagerSteps).padStart(7) + '   ' + kb(result.deferredJs) + ' ' +
        kb(result.blockingCss) + '  ' + islandText.padEnd(32) +
        (result.fonts.map((href) => href.split('/').pop()).join(', ') || 'none'),
    );
    if (VERBOSE) {
      for (const [url, size] of result.eagerFiles) {
        console.log(`    ${(size / 1024).toFixed(1).padStart(6)}  ${url.split('/').pop()}`);
      }
    }
    const over = [];
    if (result.eagerJs > BUDGETS.eagerJs) over.push(`eager js ${result.eagerJs.toFixed(1)} > ${BUDGETS.eagerJs}`);
    if (result.eagerRequests > BUDGETS.eagerRequests) over.push(`eager files ${result.eagerRequests} > ${BUDGETS.eagerRequests}`);
    if (result.eagerSteps > BUDGETS.eagerSteps) over.push(`eager steps ${result.eagerSteps} > ${BUDGETS.eagerSteps}`);
    if (result.blockingCss > BUDGETS.blockingCss) over.push(`css ${result.blockingCss.toFixed(1)} > ${BUDGETS.blockingCss}`);
    if (result.eagerIslands > BUDGETS.eagerIslands) over.push(`eager islands ${result.eagerIslands} > ${BUDGETS.eagerIslands}`);
    if (!result.fonts.some((href) => REQUIRED_FONT_PRELOAD.test(href))) over.push('the latin text face is not preloaded');
    for (const problem of over) {
      failed = true;
      console.log(`  over budget on ${path}: ${problem}`);
    }
  }
} catch (error) {
  failed = true;
  console.error(`perf-budget: ${error instanceof Error ? error.message : error}`);
} finally {
  server.kill('SIGTERM');
}

if (failed && !REPORT_ONLY) {
  console.error('\nperf-budget: over budget.');
  process.exit(1);
}
console.log(failed ? '\nperf-budget: over budget (report only).' : '\nperf-budget: within budget.');
process.exit(0);
