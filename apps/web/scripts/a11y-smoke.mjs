// Accessibility smoke: axe-core over the built site's representative pages at both widths.
// The unit suite covers pure logic and verify-styles covers CSS presence; nothing else
// checks the accessibility tree, and this wave touches the markup of nearly every page.
// Run after `pnpm build`, with API_URL pointing at a live backend so the pages carry their
// real content:
//   node scripts/a11y-smoke.mjs
// Exits 1 on any violation. Manual like the other smokes - not wired into CI, because the
// interesting pages need a data-populated API. The manifest colors are launch chrome, not
// page content, so nothing here checks them.

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

import { CONVERSATION } from './chat-seed.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const PORT = 4395;
const BASE = `http://127.0.0.1:${PORT}`;
const AXE_SOURCE = readFileSync(
  new URL('../node_modules/axe-core/axe.min.js', import.meta.url),
  'utf8'
);

// One page per archetype: the feed, the simple lists, both catalogue shapes, the trend
// cards, the issue archive, the profile with each of its tabs open, and the prose page
// with the live table.
// The detail archetypes (paper article, digest issue, topic page) join at runtime with a
// live id each - see discoverDetails.
const PAGES = ['/', '/saved', '/for-you', '/topics', '/digests', '/models', '/benchmarks', '/profile', '/profile?tab=interests', '/profile?tab=appearance', '/profile?tab=account', '/about', '/search?q=attention', '/trends', '/changelog'];
const LAYOUTS = [
  // The preview pane is the default, so every unseeded audit above already has it beside
  // the list; 'off' is the stored departure and gets its own passes.
  { name: 'cards', prefs: { view: 'cards' } },
  { name: 'table + icon rail', prefs: { view: 'table', rail: 'collapsed' } },
  { name: 'no preview pane', prefs: { split: 'off' } },
  { name: 'table + icon rail, no preview pane', prefs: { view: 'table', rail: 'collapsed', split: 'off' } },
];
const WIDTHS = [
  { name: 'phone', viewport: { width: 390, height: 844 } },
  { name: 'desktop', viewport: { width: 1280, height: 800 } },
];

const results = [];
function record(name, ok, note = '') {
  results.push([name, ok, note]);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${note ? ` - ${note}` : ''}`);
}

// A stale server squatting the port would silently probe OLD code; refuse to start over one.
try {
  await fetch(BASE, { redirect: 'manual' });
  console.error(
    `a11y-smoke: something already answers on ${BASE} - kill it first (lsof -ti :${PORT})`
  );
  process.exit(1);
} catch {
  // nothing listening - good
}

const server = spawn('node', ['dist/server/entry.mjs'], {
  cwd: root,
  env: {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: String(PORT),
    API_URL: process.env.API_URL ?? 'http://127.0.0.1:8000',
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

async function auditPage(
  browser,
  viewportName,
  viewport,
  path,
  layout = null,
  prepare = null,
  before = null,
) {
  // bypassCSP because the site ships a hashed script-src that (correctly) refuses the
  // injected axe source; the audit reads the DOM, so the policy changes nothing it sees.
  const context = await browser.newContext({ viewport, bypassCSP: true });
  if (layout) {
    // Seeded without a stamp, so it is never synced to the local account (see the same
    // note in visual-smoke.mjs).
    await context.addInitScript(
      (stored) => localStorage.setItem('rs-prefs', JSON.stringify({ v: 2, ...stored })),
      layout.prefs,
    );
    viewportName = `${viewportName}, ${layout.name}`;
  }
  const page = await context.newPage();
  try {
    // Cookies or the like that have to be in place before the server renders the page.
    if (before) await before(page);
    await page.goto(`${BASE}${path}`, { waitUntil: 'load' });
    // Let the islands hydrate; axe reads the settled tree.
    await page.waitForTimeout(800);
    // Where the preview pane is showing, audit it holding a paper rather than its
    // loading lines.
    const paneShowing = await page.evaluate(() => {
      const pane = document.querySelector('[data-preview-pane]');
      const rows = document.querySelector('ul[data-views] li[data-paper-id]');
      return Boolean(pane && rows) && getComputedStyle(pane).display !== 'none';
    });
    if (paneShowing) {
      await page.waitForSelector('[data-preview-of]', { timeout: 6000 }).catch(() => {});
    }
    // Something to open first: a panel that is not in the tree until it is asked for.
    if (prepare) await prepare(page);
    // Walk to the bottom and audit from there: the feed's scroll-driven reveal holds rows
    // below the fold at reduced opacity, and the timeline is bidirectional, so scrolling
    // back up would re-arm it - the settled state for the whole document is at the end.
    // The walk also hydrates the client:visible islands on the way down.
    await page.evaluate(async () => {
      const step = window.innerHeight;
      for (let y = 0; y <= document.body.scrollHeight; y += step) {
        window.scrollTo(0, y);
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
    });
    await page.waitForTimeout(300);
    await page.addScriptTag({ content: AXE_SOURCE });
    const violations = await page.evaluate(async () => {
      const outcome = await window.axe.run(document, { resultTypes: ['violations'] });
      return outcome.violations.map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        help: violation.help,
        nodes: violation.nodes.length,
        firstTarget: violation.nodes[0]?.target?.join(' ') ?? '',
      }));
    });
    const label = `${path} at ${viewportName}`;
    if (violations.length === 0) {
      record(label, true);
    } else {
      record(label, false, `${violations.length} rule${violations.length === 1 ? '' : 's'}`);
      for (const violation of violations) {
        console.log(
          `      ${violation.id} (${violation.impact}): ${violation.help} - ` +
            `${violation.nodes} node${violation.nodes === 1 ? '' : 's'}, first: ${violation.firstTarget}`
        );
      }
    }
  } catch (error) {
    // A page that cannot even be audited is a failure of the run, not a crash of it.
    record(`${path} at ${viewportName}`, false, String(error).split('\n')[0]);
  } finally {
    await context.close();
  }
}

// The saved views menu, open, in each state that puts different controls in the tree: the
// resting menu on a view that has drifted (so nothing in it is disabled and exempt from the
// contrast check), the rename field, and the delete question. One view is made for the
// purpose and removed afterwards; with the API down there is no account to keep it in.
async function auditViewsMenu(browser) {
  let view = null;
  try {
    const response = await fetch(`${BASE}/api/me/views`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'a11y audit view',
        query_string: 'topic=rl&days=90',
        layout: { view: 'table' },
      }),
    });
    if (response.ok) view = await response.json();
  } catch {
    // the API is down
  }
  if (!view) {
    console.log('note: saved views menu not audited - no view could be made (API down?)');
    return;
  }
  const open = async (page) => {
    await page.click('[data-open-views]');
    await page.waitForSelector('.views [role="dialog"]', { timeout: 6000 });
  };
  const states = [
    ['views menu open', open],
    [
      'views menu renaming',
      async (page) => {
        await open(page);
        await page.locator('.views [role="dialog"]').getByRole('button', { name: 'Rename', exact: true }).click();
      },
    ],
    [
      'views menu asking to delete',
      async (page) => {
        await open(page);
        await page.locator('.views [role="dialog"]').getByRole('button', { name: 'Delete', exact: true }).click();
      },
    ],
  ];
  try {
    const path = `/?topic=rl&days=30&view=${view.id}`;
    for (const { name, viewport } of WIDTHS) {
      for (const [state, prepare] of states) {
        await auditPage(browser, `${name}, ${state}`, viewport, path, null, prepare);
      }
    }
  } finally {
    await fetch(`${BASE}/api/me/views/${view.id}?revision=${view.revision}`, {
      method: 'DELETE',
    }).catch(() => undefined);
  }
}

// The reading list in every arrangement - its rows carry controls no other list has, and
// the table and the pane hide their names behind icons - then with a shelf opened and with
// the editor open. One paper is saved for the purpose when the account has none, and
// removed afterwards.
async function auditLibrary(browser) {
  let borrowed = null;
  try {
    const saved = await fetch(`${BASE}/api/me/saved?limit=1`).then((r) => (r.ok ? r.json() : null));
    if (saved && saved.items.length === 0) {
      const feed = await fetch(`${BASE}/api/papers?limit=1&days=365`).then((r) => r.json());
      const id = feed.items?.[0]?.id;
      if (id && (await fetch(`${BASE}/api/papers/${id}/save`, { method: 'POST' })).ok) borrowed = id;
    }
    if (!saved || (saved.items.length === 0 && !borrowed)) {
      console.log('note: reading list not audited - nothing saved and nothing to save (API down?)');
      return;
    }
  } catch {
    console.log('note: reading list not audited - the API is down');
    return;
  }
  const desktop = WIDTHS.find((width) => width.name === 'desktop').viewport;
  const openEditor = async (page) => {
    await page.locator('ul[data-status-list] [data-edit-library]').first().click();
    await page.waitForSelector('.library-card', { timeout: 8000 });
  };
  try {
    for (const layout of LAYOUTS) await auditPage(browser, 'desktop', desktop, '/saved', layout);
    for (const { name, viewport } of WIDTHS) {
      await auditPage(browser, `${name}, every shelf open`, viewport, '/saved', null, async (page) => {
        for (const shelf of await page.locator('details[data-status-section]:not([hidden])').all()) {
          await shelf.evaluate((node) => (node.open = true));
        }
      });
      await auditPage(browser, `${name}, editor open`, viewport, '/saved', null, openEditor);
    }
  } finally {
    if (borrowed) {
      await fetch(`${BASE}/api/papers/${borrowed}/save`, { method: 'DELETE' }).catch(() => undefined);
    }
  }
}

// One live id per detail archetype, read through the site's own proxy; with the API down
// the audit covers the static routes and says what it skipped.
async function discoverDetails() {
  const probes = [
    ['/api/papers?limit=1', (body) => body.items?.[0]?.id, (id) => `/papers/${id}`],
    // A revised paper, whose page carries the version history card.
    [
      '/api/papers?revised=true&days=365&limit=1',
      (body) => body.items?.[0]?.id,
      (id) => `/papers/${id}`,
    ],
    ['/api/digests', (body) => body.items?.[0]?.slug, (slug) => `/digests/${slug}`],
    ['/api/topics', (body) => body.items?.[0]?.id, (id) => `/topics/${id}`],
  ];
  const paths = [];
  for (const [probe, pick, toPath] of probes) {
    try {
      const response = await fetch(`${BASE}${probe}`);
      if (!response.ok) continue;
      const key = pick(await response.json());
      if (key !== undefined && key !== null) paths.push(toPath(key));
    } catch {
      // API down
    }
  }
  return paths;
}


// A paper from the reading list, whose page carries the reading-list card - one with more
// than one related list when the account has such a paper, so the tab strip is covered
// too. Null with the API down or nothing saved; the caller says what it skipped.
async function discoverSavedPaper() {
  try {
    const saved = await fetch(`${BASE}/api/me/saved/ids`).then((r) => (r.ok ? r.json() : null));
    const ids = (saved?.ids ?? []).slice(0, 12);
    for (const id of ids) {
      const related = await fetch(`${BASE}/api/papers/${id}/related`).then((r) => (r.ok ? r.json() : null));
      const lists = ['cited_by', 'references', 'similar'].filter((key) => related?.[key]?.length > 0);
      if (lists.length > 1) return `/papers/${id}`;
    }
    return ids.length > 0 ? `/papers/${ids[0]}` : null;
  } catch {
    return null;
  }
}

// The paper page for a saved paper: the reading-list card, and each related list in turn -
// a list that is not showing is not in the tree axe reads.
async function auditSavedPaper(browser) {
  const path = await discoverSavedPaper();
  if (path === null) {
    console.log('note: saved paper page not audited - nothing saved (API down?)');
    return;
  }
  for (const { name, viewport } of WIDTHS) {
    await auditPage(browser, `${name}, saved`, viewport, path);
    await auditPage(browser, `${name}, saved, last related list`, viewport, path, null, async (page) => {
      const tabs = page.locator('[data-rel-tab]');
      if ((await tabs.count()) > 1) await tabs.last().click();
      const all = page.locator('[data-rel-panel][data-active] [data-rel-all]');
      if ((await all.count()) > 0) await all.click();
    });
  }
}

// What the feed knows about the reader, each in the tree only for the right browser: the
// "new since" count and the dots need a visit cookie from before the newest arrivals, and
// the first-run card is asked for by name and audited with a field pressed and a topic
// added, so the chosen states and the chip's remove button are covered too. Nothing is
// saved. With the API down there are no arrival times and the audits are skipped.
async function auditAwareness(browser) {
  let since = null;
  try {
    const response = await fetch(`${BASE}/api/papers?limit=20&days=7`);
    const arrivals = ((await response.json()).items ?? [])
      .map((item) => Date.parse(item.arrived_at))
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    if (arrivals.length > 0) since = arrivals[Math.floor(arrivals.length / 2)] - 1000;
  } catch {
    // API down
  }
  if (since === null) {
    console.log('note: no arrival times - the returning-reader audits are skipped');
    return;
  }
  const cookies = [
    ['rs-visit', JSON.stringify({ last: since })],
    ['rs-tz', 'America/New_York'],
  ].map(([name, value]) => ({
    name,
    value: encodeURIComponent(value),
    domain: '127.0.0.1',
    path: '/',
  }));
  const returning = (page) => page.context().addCookies(cookies);
  const choose = async (page) => {
    const card = page.locator('[data-setup]');
    if ((await card.count()) === 0) throw new Error('no set-up card on the page');
    await card.locator('[data-setup-field]').nth(0).click();
    await card.locator('#setup-topic').fill('agent evaluation');
    await card.locator('#setup-topic').press('Enter');
    await page.waitForTimeout(200);
  };
  const table = LAYOUTS.find((layout) => layout.prefs.view === 'table' && layout.prefs.split === 'off');
  for (const { name, viewport } of WIDTHS) {
    await auditPage(browser, `${name}, returning reader`, viewport, '/', null, null, returning);
    await auditPage(browser, `${name}, returning reader`, viewport, '/?new=1', null, null, returning);
    await auditPage(browser, `${name}, returning reader`, viewport, '/for-you', null, null, returning);
    await auditPage(browser, `${name}, set-up chosen`, viewport, '/?setup=1', null, choose);
  }
  const desktop = WIDTHS.find((width) => width.name === 'desktop').viewport;
  await auditPage(browser, 'desktop, returning reader', desktop, '/', table, null, returning);
}

// The phone's paper sheet, raised: a dialog that is not in the tree until a row is
// pressed, over each list that can raise one. The reading list's carries the paper's status
// buttons as well. The press would be logged as an open, so the audit answers that itself.
async function auditPhone(browser) {
  const phone = WIDTHS.find((width) => width.name === 'phone').viewport;
  const quiet = async (page) => {
    await page.addInitScript(() => {
      navigator.sendBeacon = () => false;
    });
    await page.context().route('**/api/events', (route) => route.fulfill({ status: 204, body: '' }));
    await page.context().addCookies([
      { name: 'rs-setup', value: 'done', domain: '127.0.0.1', path: '/' },
    ]);
  };
  const raise = async (page) => {
    await page
      .waitForFunction(
        () => performance.getEntriesByType('resource').some((entry) => entry.name.includes('sheet-controller')),
        null,
        { timeout: 8000 },
      )
      .catch(() => {});
    await page.locator('ul[data-views] li.row').first().click({ position: { x: 6, y: 6 } });
    await page.waitForSelector('[data-sheet-body] [data-preview-of]', { timeout: 8000 });
    await page.waitForTimeout(500);
  };
  for (const path of ['/', '/for-you', '/saved', '/search?q=attention']) {
    await auditPage(browser, 'phone, paper sheet up', phone, path, null, raise, quiet);
  }
  for (const theme of ['dark']) {
    await auditPage(browser, `phone, paper sheet up, ${theme}`, phone, '/', null, raise, async (page) => {
      await quiet(page);
      await page.addInitScript((value) => localStorage.setItem('rs-theme', value), theme);
    });
  }
}

// Choosing a paper. Wider than a phone, a row pressed where no pane is beside the list
// raises the same dialog as a panel at the right edge; with the pane showing, a row further
// down puts both of the pane bar's arrows in play (the first row leaves "previous" disabled
// and so exempt from the contrast check); and the two menus beside the feed's heading are
// link lists that are not rendered until opened.
async function auditSelection(browser) {
  const desktop = { width: 1440, height: 900 };
  const tablet = { width: 900, height: 1100 };
  const phone = WIDTHS.find((width) => width.name === 'phone').viewport;
  const quiet = (theme = null) => async (page) => {
    await page.addInitScript((value) => {
      navigator.sendBeacon = () => false;
      if (value) localStorage.setItem('rs-theme', value);
    }, theme);
    await page.context().route('**/api/events', (route) => route.fulfill({ status: 204, body: '' }));
    await page.context().addCookies([
      { name: 'rs-setup', value: 'done', domain: '127.0.0.1', path: '/' },
    ]);
  };
  const raise = async (page) => {
    await page
      .waitForFunction(
        () => performance.getEntriesByType('resource').some((entry) => entry.name.includes('sheet-controller')),
        null,
        { timeout: 8000 },
      )
      .catch(() => {});
    await page.locator('ul[data-views] li.row').nth(1).click({ position: { x: 6, y: 6 } });
    await page.waitForSelector('[data-sheet-body] [data-preview-of]', { timeout: 8000 });
    await page.waitForTimeout(500);
  };
  const paneOff = { name: 'preview off', prefs: { split: 'off' } };
  await auditPage(browser, 'desktop, paper panel up', desktop, '/?days=90', paneOff, raise, quiet());
  await auditPage(browser, 'desktop, paper panel up, dark', desktop, '/?days=90', paneOff, raise, quiet('dark'));
  await auditPage(browser, 'desktop, paper panel up', desktop, '/saved', paneOff, raise, quiet());
  await auditPage(browser, 'tablet, paper panel up', tablet, '/?days=90', null, raise, quiet());

  const further = async (page) => {
    await page.locator('ul[data-views] li.row').nth(2).click({ position: { x: 6, y: 6 } });
    await page.waitForFunction(
      () => document.querySelector('[data-preview-count]')?.textContent?.trim().startsWith('3 of'),
      null,
      { timeout: 6000 },
    );
    await page.waitForTimeout(400);
  };
  await auditPage(browser, 'desktop, third paper in the pane', desktop, '/?days=90', null, further, quiet());
  await auditPage(browser, 'desktop, third paper in the pane, dark', desktop, '/?days=90', null, further, quiet('dark'));

  const menu = (which) => async (page) => {
    await page.locator('.pick summary').nth(which).click();
    await page.waitForTimeout(250);
  };
  await auditPage(browser, 'desktop, window menu open', desktop, '/?days=90', null, menu(0), quiet());
  await auditPage(browser, 'desktop, order menu open, dark', desktop, '/?days=90', null, menu(1), quiet('dark'));
  await auditPage(browser, 'phone, order menu open', phone, '/?days=90', null, menu(1), quiet());
}

// Scout in a place of its own. The docked column is a region beside the page, audited with
// a conversation in it (answer cards, citations, the provenance line) at the two widths it
// lays the page out differently, in both themes, and empty with a paper pinned. The sheet
// is a dialog over the page, audited on a phone and - raised from a paper - on a tablet.
// None of it is in the tree until it is asked for, and its code arrives after load.
async function auditScout(browser, details) {
  const seed = ({ docked = false, theme = null, seeded = true } = {}) =>
    async (page) => {
      await page.addInitScript(
        ([envelope, dock, value]) => {
          navigator.sendBeacon = () => false;
          if (envelope) localStorage.setItem('rs-scout-chat', JSON.stringify(envelope));
          if (dock) localStorage.setItem('rs-scout-dock', '1');
          if (value) localStorage.setItem('rs-theme', value);
        },
        [seeded ? CONVERSATION : null, docked, theme],
      );
      await page.context().route('**/api/events', (route) => route.fulfill({ status: 204, body: '' }));
      await page.context().addCookies([
        { name: 'rs-setup', value: 'done', domain: '127.0.0.1', path: '/' },
      ]);
    };
  const composer = (page) =>
    page.waitForSelector('[data-scout-dock] .sd-composer input', { state: 'visible', timeout: 8000 });
  const settle = async (page) => {
    await composer(page);
    await page.waitForTimeout(600); // past the slide and the thread's own entrance
  };

  const wide = { width: 1440, height: 900 };
  const desktop = WIDTHS.find((width) => width.name === 'desktop').viewport;
  const phone = WIDTHS.find((width) => width.name === 'phone').viewport;
  await auditPage(browser, '1440, Scout docked', wide, '/?days=90', null, settle, seed({ docked: true }));
  await auditPage(browser, '1440, Scout docked, dark', wide, '/?days=90', null, settle, seed({ docked: true, theme: 'dark' }));
  await auditPage(browser, '1440, Scout docked', wide, '/topics', null, settle, seed({ docked: true }));
  await auditPage(browser, 'desktop, Scout docked', desktop, '/?days=90', null, settle, seed({ docked: true }));
  await auditPage(browser, 'desktop, Scout docked, dark', desktop, '/?days=90', null, settle, seed({ docked: true, theme: 'dark' }));
  await auditPage(
    browser,
    '1440, Scout docked empty with a paper pinned',
    wide,
    '/?days=90',
    null,
    async (page) => {
      await page.locator('[data-preview-pane] [data-ask-scout]').click();
      await settle(page);
    },
    seed({ seeded: false }),
  );

  // The same thread where it has always been, under the search field: its code is fetched
  // the first time a conversation is shown, so it had never been in an audited tree.
  const field = async (page) => {
    await page.click('.site-header input[role="combobox"]');
    await page.waitForSelector('#omnibox-panel .thread .msg', { timeout: 8000 });
    await page.waitForTimeout(500);
  };
  await auditPage(browser, 'desktop, conversation under the search field', desktop, '/?days=90', null, field, seed());
  await auditPage(browser, 'desktop, conversation under the search field, dark', desktop, '/?days=90', null, field, seed({ theme: 'dark' }));
  await auditPage(browser, 'phone, conversation under the search field', phone, '/?days=90', null, field, seed());

  const raise = async (page) => {
    await page.locator('[data-open-scout]').click();
    await settle(page);
  };
  await auditPage(browser, 'phone, Scout sheet up', phone, '/?days=90', null, raise, seed());
  await auditPage(browser, 'phone, Scout sheet up, dark', phone, '/?days=90', null, raise, seed({ theme: 'dark' }));
  await auditPage(browser, 'phone, Scout sheet up, empty', phone, '/?days=90', null, raise, seed({ seeded: false }));

  const paper = details.find((path) => path.startsWith('/papers/'));
  if (!paper) {
    console.log('note: no paper page discovered - the tablet Scout sheet was not audited');
    return;
  }
  await auditPage(
    browser,
    'tablet, Scout sheet up from the paper',
    { width: 900, height: 1100 },
    paper,
    null,
    async (page) => {
      await page.locator('[data-ask-scout]').first().click();
      await settle(page);
    },
    seed(),
  );
}

let browser;
try {
  await waitForServer();
  const details = await discoverDetails();
  if (details.length < 4) {
    console.log(`note: only ${details.length}/4 detail pages discovered - is the API up?`);
  }
  browser = await chromium.launch();
  for (const { name, viewport } of WIDTHS) {
    for (const path of [...PAGES, ...details]) {
      await auditPage(browser, name, viewport, path);
    }
  }
  // The feed views re-arrange the same rows with CSS alone - hidden cells, clipped labels,
  // an icon-only rail - which is exactly where a name or a contrast pair goes missing.
  const desktop = WIDTHS.find((width) => width.name === 'desktop').viewport;
  for (const layout of LAYOUTS) {
    // The revised feed is here for its marks: the table shows "v3" and clips the phrase a
    // screen reader hears, so every row has to keep a name in each arrangement.
    for (const path of ['/?days=90', '/?revised=1&days=90', '/search?q=attention']) {
      await auditPage(browser, 'desktop', desktop, path, layout);
    }
  }
  await auditViewsMenu(browser);
  await auditLibrary(browser);
  await auditSavedPaper(browser);
  await auditAwareness(browser);
  await auditPhone(browser);
  await auditSelection(browser);
  await auditScout(browser, details);
} finally {
  await browser?.close();
  server.kill();
}

const failed = results.filter(([, ok]) => !ok);
console.log(`\na11y-smoke: ${results.length - failed.length}/${results.length} clean`);
process.exit(failed.length > 0 ? 1 : 0);
