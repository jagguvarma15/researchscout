// Measure what a page load costs against the BUILT site: time to first byte, largest
// contentful paint, bytes by kind, how many islands hydrate, and - from the Server-Timing
// header the middleware writes - how many API calls the render made and in how many
// sequential rounds. Companion to visual-smoke (pictures) and motion-smoke (state).
//
// A local API answers in a millisecond, which hides exactly the cost this script exists to
// show: in production every call is a network hop between two hosts. So the web server is
// pointed at a small delaying proxy in front of the API (PERF_API_DELAY_MS, default 80),
// and a render that waits on four calls in sequence reads as four delays, not as noise.
//
// Run after `pnpm build`, with the API up:
//   node scripts/perf-smoke.mjs            # table on stdout
//   node scripts/perf-smoke.mjs --json     # the same numbers as JSON
// Exits 1 only when it cannot run; the numbers are for reading, the budget lives elsewhere.

import { spawn } from 'node:child_process';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('..', import.meta.url));
const PORT = 4395;
const PROXY_PORT = 4394;
const BASE = `http://127.0.0.1:${PORT}`;
const API = process.env.API_URL ?? 'http://127.0.0.1:8000';
const DELAY_MS = Number(process.env.PERF_API_DELAY_MS ?? '80');
const RUNS = Number(process.env.PERF_RUNS ?? '3');
// Hold every font back by this long, to see what a slow font does to layout shift. On
// localhost fonts arrive before the first paint and the swap is invisible.
const FONT_DELAY_MS = Number(process.env.PERF_FONT_DELAY_MS ?? '0');
const asJson = process.argv.includes('--json');

// A stale server squatting a port would silently measure OLD code; refuse to start over one.
for (const port of [PORT, PROXY_PORT]) {
  try {
    await fetch(`http://127.0.0.1:${port}`, { redirect: 'manual' });
    console.error(`perf-smoke: something already answers on :${port} - kill it first (lsof -ti :${port})`);
    process.exit(1);
  } catch {
    // nothing listening - good
  }
}

try {
  const health = await fetch(`${API}/healthz`);
  if (!health.ok) throw new Error(`healthz answered ${health.status}`);
} catch (error) {
  console.error(`perf-smoke: the API at ${API} is not reachable (${error.message}); start it first`);
  process.exit(1);
}

// The delaying proxy: every request waits DELAY_MS, then is forwarded verbatim.
const upstream = new URL(API);
const proxy = http.createServer((request, response) => {
  setTimeout(() => {
    const forward = http.request(
      {
        host: upstream.hostname,
        port: upstream.port,
        path: request.url,
        method: request.method,
        headers: { ...request.headers, host: upstream.host },
      },
      (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      },
    );
    forward.on('error', () => {
      response.writeHead(502);
      response.end();
    });
    request.pipe(forward);
  }, DELAY_MS);
});
await new Promise((resolve) => proxy.listen(PROXY_PORT, '127.0.0.1', resolve));

const server = spawn('node', ['dist/server/entry.mjs'], {
  cwd: root,
  env: {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: String(PORT),
    API_URL: `http://127.0.0.1:${PROXY_PORT}`,
  },
  stdio: 'ignore',
});

function shutdown(code) {
  server.kill();
  proxy.close();
  process.exit(code);
}

async function waitForServer() {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(BASE, { redirect: 'manual' });
      if (response.status < 500) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('the built server did not start; did you run pnpm build?');
}

// `api;desc="/v1/papers";dur=81.2, rounds;desc="1", total;dur=95.0` -> { calls, rounds }.
// Absent on a build that predates the header; the columns then read as dashes.
function parseServerTiming(header) {
  if (!header) return { calls: null, rounds: null, apiMs: null };
  let calls = 0;
  let rounds = null;
  let apiMs = 0;
  for (const entry of header.split(',')) {
    const [name, ...params] = entry.trim().split(';');
    const fields = Object.fromEntries(
      params.map((param) => {
        const [key, value = ''] = param.trim().split('=');
        return [key, value.replace(/^"|"$/g, '')];
      }),
    );
    if (name === 'api') {
      calls += 1;
      apiMs += Number(fields.dur ?? 0);
    } else if (name === 'rounds') {
      rounds = Number(fields.desc);
    }
  }
  return { calls, rounds, apiMs: Math.round(apiMs) };
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

async function measure(browser, path) {
  const runs = [];
  for (let run = 0; run < RUNS; run += 1) {
    // A fresh context per run: nothing cached, so bytes and timings are a first visit's.
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    if (FONT_DELAY_MS > 0) {
      await page.route('**/*.woff2', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, FONT_DELAY_MS));
        await route.continue();
      });
    }
    const response = await page.goto(`${BASE}${path}`, { waitUntil: 'load' });
    await page.waitForTimeout(600 + FONT_DELAY_MS);
    const timing = parseServerTiming(response?.headers()['server-timing']);
    const numbers = await page.evaluate(
      () =>
        new Promise((resolve) => {
          const nav = performance.getEntriesByType('navigation')[0];
          const bytes = { js: 0, css: 0, font: 0 };
          for (const entry of performance.getEntriesByType('resource')) {
            const size = entry.encodedBodySize || entry.transferSize || 0;
            if (/\.js(\?|$)/.test(entry.name)) bytes.js += size;
            else if (/\.css(\?|$)/.test(entry.name)) bytes.css += size;
            else if (/\.woff2?(\?|$)/.test(entry.name)) bytes.font += size;
          }
          let lcp = 0;
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) lcp = Math.max(lcp, entry.startTime);
          }).observe({ type: 'largest-contentful-paint', buffered: true });
          // Layout shift without a recent press: what a late font or a late island moves.
          let cls = 0;
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) if (!entry.hadRecentInput) cls += entry.value;
          }).observe({ type: 'layout-shift', buffered: true });
          setTimeout(
            () =>
              resolve({
                ttfb: nav.responseStart - nav.requestStart,
                lcp,
                cls,
                bytes,
                islands: document.querySelectorAll('astro-island').length,
              }),
            100,
          );
        }),
    );
    runs.push({ status: response?.status() ?? 0, ...numbers, ...timing });
    await context.close();
  }
  const last = runs[runs.length - 1];
  return {
    path,
    status: last.status,
    ttfb: Math.round(median(runs.map((r) => r.ttfb))),
    lcp: Math.round(median(runs.map((r) => r.lcp))),
    cls: median(runs.map((r) => r.cls)).toFixed(3),
    jsKb: Math.round(last.bytes.js / 1024),
    cssKb: Math.round(last.bytes.css / 1024),
    fontKb: Math.round(last.bytes.font / 1024),
    islands: last.islands,
    calls: last.calls,
    rounds: last.rounds,
    apiMs: last.apiMs,
  };
}

try {
  await waitForServer();
  // A real paper id through the site's own proxy, the same way the other smokes find one.
  let paperPath = null;
  try {
    const listing = await fetch(`${BASE}/api/papers?limit=1`).then((r) => r.json());
    const id = listing?.items?.[0]?.id;
    if (id) paperPath = `/papers/${id}`;
  } catch {
    // no corpus - the paper row is skipped by name below
  }
  const pages = ['/?days=90', paperPath, '/search?q=learning', '/topics', '/digests', '/models', '/about'];

  const browser = await chromium.launch();
  const rows = [];
  for (const path of pages) {
    if (path === null) {
      console.error('perf-smoke: no paper in the corpus - skipping the paper page');
      continue;
    }
    rows.push(await measure(browser, path));
  }
  await browser.close();

  if (asJson) {
    console.log(JSON.stringify({ delayMs: DELAY_MS, runs: RUNS, pages: rows }, null, 2));
  } else {
    const show = (value) => (value === null || value === undefined ? '-' : String(value));
    console.log(`API delay ${DELAY_MS}ms per call, median of ${RUNS} cold loads\n`);
    console.log(
      ['page', 'status', 'ttfb ms', 'lcp ms', 'cls', 'api calls', 'rounds', 'js kB', 'css kB', 'font kB', 'islands']
        .map((heading, index) => (index === 0 ? heading.padEnd(34) : heading.padStart(10)))
        .join(''),
    );
    for (const row of rows) {
      console.log(
        [
          row.path.slice(0, 33).padEnd(34),
          ...[row.status, row.ttfb, row.lcp, row.cls, row.calls, row.rounds, row.jsKb, row.cssKb, row.fontKb, row.islands].map(
            (value) => show(value).padStart(10),
          ),
        ].join(''),
      );
    }
  }
  shutdown(0);
} catch (error) {
  console.error(`perf-smoke: ${error.message}`);
  shutdown(1);
}
