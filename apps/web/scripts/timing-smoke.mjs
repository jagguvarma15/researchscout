// Probe the page timing beacon (src/lib/vitals.ts) against the built site: that a full
// load, a move inside the site and a step back are each measured and sent, that nothing a
// reader opened or searched for travels with them, that a page on its way out still gets
// its record through, and that the beacon stops for the visit once the API refuses it.
//
// The web server is pointed at a small proxy in front of the API. Everything passes
// through untouched except the beacon's own POST, which the proxy keeps and answers
// itself - so this smoke writes nothing to the database it runs against, and works
// against an API that does not have the route yet.
//
// Run after `pnpm build`, with the API up:
//   node scripts/timing-smoke.mjs
// Exits 1 on any FAIL.

import { spawn } from 'node:child_process';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('..', import.meta.url));
const PORT = 4384;
const PROXY_PORT = 4383;
const BASE = `http://127.0.0.1:${PORT}`;
const API = process.env.API_URL ?? 'http://127.0.0.1:8000';
// The shape the API accepts for a route (researchscout/api/schemas.py: PageTimingIn).
const API_ROUTE = /^\/[a-z:/-]{0,47}$/;
// The beacon sends four seconds after the first record is queued.
const SEND_WAIT_MS = 5500;

const results = [];
function record(name, ok, note = '') {
  results.push([name, ok, note]);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${note ? ` - ${note}` : ''}`);
}

// A stale server squatting a port would silently test OLD code; refuse to start over one.
for (const port of [PORT, PROXY_PORT]) {
  try {
    await fetch(`http://127.0.0.1:${port}`, { redirect: 'manual' });
    console.error(`timing-smoke: something already answers on :${port} - kill it first (lsof -ti :${port})`);
    process.exit(1);
  } catch {
    // nothing listening - good
  }
}

try {
  const health = await fetch(`${API}/healthz`);
  if (!health.ok) throw new Error(`healthz answered ${health.status}`);
} catch (error) {
  console.error(`timing-smoke: the API at ${API} is not reachable (${error.message}); start it first`);
  process.exit(1);
}

// What the beacon sent, and how the proxy answers it: 202 like the API, or a refusal.
const posts = [];
let answerWith = 202;
const upstream = new URL(API);
const proxy = http.createServer((request, response) => {
  if (request.method === 'POST' && request.url === '/v1/metrics/pages') {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      posts.push(body);
      response.writeHead(answerWith, { 'content-type': 'application/json' });
      response.end(answerWith === 202 ? '{"stored":0}' : '{"detail":"Not Found"}');
    });
    return;
  }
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
});
await new Promise((resolve) => proxy.listen(PROXY_PORT, '127.0.0.1', resolve));

const server = spawn('node', ['dist/server/entry.mjs'], {
  cwd: root,
  env: {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: String(PORT),
    API_URL: `http://127.0.0.1:${PROXY_PORT}`,
    // The proxy route refuses a mutating request from any origin but this one.
    SITE_URL: BASE,
  },
  stdio: 'ignore',
});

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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sentPages = () => posts.flatMap((body) => JSON.parse(body).pages);

// Open a page and wait until the timing module, which is fetched on idle, has arrived.
async function open(page, path) {
  const arrived = page.waitForResponse((response) => /\/_astro\/vitals\.[^/]+\.js$/.test(response.url()), {
    timeout: 15_000,
  });
  await page.goto(`${BASE}${path}`, { waitUntil: 'load' });
  await arrived;
  await sleep(200);
}

// A move inside the site, the way a reader makes one: a press on a link, which the client
// router takes over. The link is added at the end of the body so that no row's own press
// handling (the preview pane) is in the way.
async function move(page, href) {
  await page.evaluate((to) => {
    const link = document.createElement('a');
    link.href = to;
    link.textContent = 'go';
    document.body.append(link);
    link.click();
  }, href);
  await page.waitForURL((url) => url.pathname + url.search === href, { timeout: 15_000 });
  await page.waitForLoadState('load');
  await sleep(400);
}

let browser;
let failed = false;
try {
  await waitForServer();
  browser = await chromium.launch();

  let paperId = null;
  try {
    const listing = await (await fetch(`${BASE}/api/papers?limit=1&days=365`)).json();
    paperId = listing.items?.[0]?.id ?? null;
  } catch {
    // The probes that need a paper say so below.
  }

  // --- A full load, moves inside the site, and a step back ---
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    await open(page, '/?days=90');
    const version = await page.evaluate(() => document.documentElement.dataset.web ?? '');
    if (paperId) await move(page, `/papers/${paperId}`);
    await move(page, '/about');
    await page.goBack();
    await page.waitForLoadState('load');
    await sleep(SEND_WAIT_MS);

    const pages = sentPages();
    const load = pages.find((entry) => entry.nav === 'hard');
    record(
      'a full load is sent with its route, first byte, paints and server numbers',
      Boolean(
        load &&
          load.route === '/' &&
          load.ttfb_ms > 0 &&
          load.fcp_ms > 0 &&
          load.lcp_ms > 0 &&
          load.ready_ms > 0 &&
          load.server_ms > 0 &&
          load.api_rounds >= 1,
      ),
      JSON.stringify(load ?? null),
    );
    record(
      'the record names the build and the kind of screen',
      Boolean(load && load.device === 'desktop' && load.web === version && /^\d+\.\d+\.\d+$/.test(version)),
      `web ${load?.web}, page says ${version}, device ${load?.device}`,
    );
    if (load?.api_ms === undefined) {
      console.log('note  this API sends no app time yet, so api_ms is left out (an API before 0.31.0)');
    } else {
      record('the API share is no more than the server total', load.api_ms <= load.server_ms, `${load.api_ms} of ${load.server_ms} ms`);
    }

    const moves = pages.filter((entry) => entry.nav === 'soft');
    if (paperId) {
      const paper = moves.find((entry) => entry.route === '/papers/:id');
      record(
        'a move to a paper is timed from the press, under the template and not the id',
        Boolean(paper && paper.ready_ms > 0 && paper.ttfb_ms === undefined && paper.lcp_ms === undefined),
        JSON.stringify(paper ?? null),
      );
    } else {
      console.log('skip  the paper probe: the API has no papers');
    }
    const about = moves.find((entry) => entry.route === '/about');
    record('a move to a fixed page is sent under its own name', Boolean(about && about.ready_ms > 0), JSON.stringify(about ?? null));
    record(
      'a step back is sent as a restore',
      pages.some((entry) => entry.nav === 'restore' && (entry.route === '/papers/:id' || entry.route === '/')),
      pages.map((entry) => `${entry.nav} ${entry.route}`).join(', '),
    );

    const everything = posts.join('\n');
    const leaked = [paperId, 'days=90', 'days', '?'].filter((text) => text && everything.includes(text));
    record('nothing the reader opened or filtered by is in what was sent', leaked.length === 0, leaked.join(', '));
    record(
      'every route is one the API accepts',
      pages.length > 0 && pages.every((entry) => API_ROUTE.test(entry.route)),
      [...new Set(pages.map((entry) => entry.route))].join(', '),
    );
    record(
      'records travel in batches, not one request each',
      posts.length < pages.length || pages.length === 1,
      `${pages.length} records in ${posts.length} requests`,
    );
    await context.close();
  }

  // --- A page on its way out, on a phone ---
  {
    posts.length = 0;
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    await open(page, '/topics');
    // Well inside the eight seconds a full load is given to settle: only leaving sends it.
    await page.goto('about:blank');
    await sleep(1500);
    const pages = sentPages();
    record(
      'leaving the site sends the load that was still being measured',
      pages.length === 1 && pages[0].nav === 'hard' && pages[0].route === '/topics',
      JSON.stringify(pages),
    );
    record('a narrow screen is recorded as a phone', pages[0]?.device === 'phone', String(pages[0]?.device));
    await context.close();
  }

  // --- An API that refuses the beacon ---
  {
    posts.length = 0;
    answerWith = 404;
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    await open(page, '/about');
    await move(page, '/topics');
    await sleep(SEND_WAIT_MS);
    record('the first batch is still attempted', posts.length === 1, `${posts.length} requests`);

    await move(page, '/about');
    await move(page, '/topics');
    await sleep(SEND_WAIT_MS);
    const flag = await page.evaluate(() => sessionStorage.getItem('rs-vitals-off'));
    record('after a refusal nothing more is sent on later moves', posts.length === 1 && flag === '1', `${posts.length} requests, flag ${flag}`);

    await open(page, '/about');
    await page.goto('about:blank');
    await sleep(1500);
    record('nor on a later full load in the same tab', posts.length === 1, `${posts.length} requests`);
    answerWith = 202;
    await context.close();
  }
} catch (error) {
  failed = true;
  console.error(`timing-smoke: ${error.stack ?? error.message}`);
} finally {
  await browser?.close();
  server.kill();
  proxy.close();
}

const failures = results.filter(([, ok]) => !ok).length;
console.log(
  failures === 0 && !failed
    ? `timing-smoke: ${results.length}/${results.length} probes green`
    : `timing-smoke: ${failures} of ${results.length} probes failed${failed ? ' (and the run did not finish)' : ''}`,
);
process.exit(failures === 0 && !failed ? 0 : 1);
