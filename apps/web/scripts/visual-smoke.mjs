// Render the BUILT site and screenshot the surfaces that keep shipping sight-unseen: the
// home page, the open drawer, and the Scout chat panel with a seeded conversation - at
// phone and desktop widths. The point is to look at the pictures before merging; dev mode
// cannot stand in for this, because Vite injects component CSS there and the production
// bug this guards against (missing extracted styles) never shows.
//
// Run after `pnpm build` (and `pnpm exec playwright install chromium` once):
//   node scripts/visual-smoke.mjs
// Output: .smoke/*.png (gitignored). The API is optional - pages render their empty states
// without it; set API_URL/API_SERVICE_TOKEN to point at a live backend for real content.

import { mkdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

import { CONVERSATION } from './chat-seed.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const OUT = fileURLToPath(new URL('../.smoke', import.meta.url));
const PORT = 4399;
const BASE = `http://127.0.0.1:${PORT}`;

function startServer() {
  const child = spawn('node', ['dist/server/entry.mjs'], {
    cwd: root,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(PORT),
      API_URL: process.env.API_URL ?? 'http://127.0.0.1:8000',
    },
    stdio: 'ignore',
  });
  return child;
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

const VIEWPORTS = [
  ['phone', { width: 390, height: 844 }],
  ['desktop', { width: 1280, height: 800 }],
];

async function shoot(browser, name, viewport) {
  const context = await browser.newContext({ viewport });
  await context.addInitScript(
    (envelope) => localStorage.setItem('rs-scout-chat', JSON.stringify(envelope)),
    CONVERSATION,
  );
  const page = await context.newPage();
  // 'load' plus a settle, not networkidle: the footer status island and the feed keep
  // connections busy long enough that networkidle can simply never arrive.
  await page.goto(BASE, { waitUntil: 'load' });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${OUT}/${name}-home.png`, fullPage: false });

  // The drawer only exists below the rail tier; at desktop width the rail is the
  // always-visible column already in the home shot. Two controls open it and one shows at
  // a time: the header's menu button on a tablet, More in the bottom bar on a phone.
  if (viewport.width < 1024) {
    await page.click('[data-open-rail]:visible');
    await page.waitForTimeout(700); // past the 250ms slide plus a paint or two
    await page.screenshot({ path: `${OUT}/${name}-drawer.png` });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
  }

  if (viewport.width >= 1024) {
    // The avatar menu opens into the rail band, so this shot is the stacking fix's proof
    // (local no-auth mode always has a signed-in user, so the button is always there).
    if (await page.$('.avatar')) {
      await page.click('.avatar');
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${OUT}/${name}-avatar-menu.png` });
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
    }
    // The rail's Settings entry is visible at this width; on phones it lives inside the
    // drawer, which the drawer shot above already shows.
    await page.click('[data-open-settings]');
    await page.waitForTimeout(700);
    await page.screenshot({ path: `${OUT}/${name}-settings.png` });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
  }

  await page.click('.field input');
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${OUT}/${name}-chat.png` });

  // The members-only landing. With the gate off (always, locally) the route renders its
  // signed-out state instead of redirecting, which is exactly what makes it shootable.
  await page.goto(`${BASE}/welcome`, { waitUntil: 'load' });
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${OUT}/${name}-welcome.png`, fullPage: false });
  await context.close();
}

// A second pass with stored preferences: dark theme, ocean accent, large type, compact
// density - seeded before load, so the shots prove the pre-paint script applies them under
// the built content policy, and the profile shot shows the avatar grid in dark. The seed is
// deliberately a version 1 envelope: it is what every existing reader has stored, and this
// shot is the proof that the version 2 code still reads it.
async function shootPrefs(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addInitScript(() => {
    localStorage.setItem('rs-theme', 'dark');
    localStorage.setItem(
      'rs-prefs',
      JSON.stringify({ v: 1, accent: 'ocean', fontSize: 'large', density: 'compact' }),
    );
  });
  const page = await context.newPage();
  await page.goto(BASE, { waitUntil: 'load' });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${OUT}/desktop-prefs.png`, fullPage: false });
  await page.goto(`${BASE}/profile`, { waitUntil: 'load' });
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${OUT}/desktop-profile.png`, fullPage: false });
  await context.close();
}

// The layout preferences: each feed view, the focused width and the icon rail, alone and
// as the presets combine them, seeded before load like the pass above. The seeds carry no
// `at` stamp on purpose - a stamped envelope is newer than the local account's copy, would
// be synced to it, and every later shot and smoke would then open in that layout.
async function shootLayouts(browser) {
  const FEED = '/?days=90';
  // The preview pane is on unless it was turned off, so a shot of a view on its own seeds
  // `split: 'off'` and a shot of the pane seeds nothing for it.
  const NO_PANE = { split: 'off' };
  const shots = [
    ['desktop-view-cards', FEED, { width: 1280, height: 900 }, { view: 'cards', ...NO_PANE }, null],
    ['desktop-view-table', FEED, { width: 1280, height: 900 }, { view: 'table', ...NO_PANE }, null],
    ['desktop-view-table-dark', FEED, { width: 1280, height: 900 }, { view: 'table', ...NO_PANE }, 'dark'],
    ['desktop-width-focused', FEED, { width: 1440, height: 900 }, { width: 'focused', ...NO_PANE }, null],
    ['desktop-rail-collapsed', FEED, { width: 1280, height: 900 }, { rail: 'collapsed', ...NO_PANE }, null],
    [
      'desktop-preset-focus',
      FEED,
      { width: 1440, height: 900 },
      { view: 'cards', width: 'focused', rail: 'collapsed', ...NO_PANE },
      null,
    ],
    ['desktop-preset-dense', FEED, { width: 1280, height: 900 }, { view: 'table', rail: 'collapsed' }, null],
    ['desktop-preset-editorial', FEED, { width: 1440, height: 900 }, { width: 'focused', ...NO_PANE }, null],
    // The preview pane beside the list, as a browser with nothing stored gets it: the
    // heading row over the list, the tighter rows, the reading-list strip. The Dense preset
    // above is the same pane beside the table; below 80rem there is no pane at all.
    ['desktop-split-list', FEED, { width: 1440, height: 900 }, {}, null],
    ['desktop-split-list-1280', FEED, { width: 1280, height: 900 }, {}, null],
    ['desktop-split-list-dark', FEED, { width: 1440, height: 900 }, {}, 'dark'],
    ['desktop-split-cards', FEED, { width: 1440, height: 900 }, { view: 'cards' }, null],
    ['desktop-split-search', '/search?q=attention', { width: 1440, height: 900 }, {}, null],
    ['desktop-split-too-narrow', FEED, { width: 1180, height: 900 }, {}, null],
    // The pane before its first paper has arrived: the request is held, so the shot is of
    // the loading lines and not of the resting text.
    ['desktop-split-loading', FEED, { width: 1440, height: 900 }, {}, null, true],
    ['desktop-split-off', FEED, { width: 1440, height: 900 }, NO_PANE, null],
    ['desktop-search-table', '/search?q=attention', { width: 1280, height: 900 }, { view: 'table', ...NO_PANE }, null],
    ['desktop-foryou-cards', '/for-you', { width: 1280, height: 900 }, { view: 'cards', ...NO_PANE }, null],
    // The reading list in the other arrangements: its table has a status column, and
    // beside the pane the status takes the citations' place.
    ['desktop-saved-list', '/saved', { width: 1280, height: 900 }, NO_PANE, null],
    ['desktop-saved-table', '/saved', { width: 1280, height: 900 }, { view: 'table', ...NO_PANE }, null],
    ['desktop-saved-table-split', '/saved', { width: 1440, height: 900 }, { view: 'table' }, null],
    ['desktop-saved-cards', '/saved', { width: 1280, height: 900 }, { view: 'cards', ...NO_PANE }, null],
    ['phone-view-cards', FEED, { width: 390, height: 844 }, { view: 'cards' }, null],
    // No room for columns on a phone: the stored table choice must render as the list.
    ['phone-view-table', FEED, { width: 390, height: 844 }, { view: 'table' }, null],
  ];
  for (const [name, path, viewport, prefs, theme, hold = false] of shots) {
    const context = await browser.newContext({ viewport });
    await context.addInitScript(
      ([stored, chosenTheme]) => {
        localStorage.setItem('rs-prefs', JSON.stringify({ v: 2, ...stored }));
        if (chosenTheme) localStorage.setItem('rs-theme', chosenTheme);
      },
      [prefs, theme],
    );
    const page = await context.newPage();
    if (hold) await page.route('**/partials/paper/**', () => {});
    await page.goto(`${BASE}${path}`, { waitUntil: 'load' });
    await page.waitForTimeout(900);
    // The pane's code and its first paper arrive after load; a shot taken before them
    // would show the loading lines and prove nothing.
    if (!hold && prefs.split !== 'off' && viewport.width >= 1280) {
      await page.waitForSelector('[data-preview-of]', { timeout: 6000 }).catch(() => {});
      await page.waitForTimeout(250);
    }
    await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
    await context.close();
    console.log(`captured ${name}`);
  }
}

// One live id per detail archetype, read through the site's own proxy. With the API down
// the static routes still shoot their empty states and the details are skipped by name.
async function discoverDetails() {
  const probes = [
    ['paper', '/api/papers?limit=1', (body) => body.items?.[0]?.id, (id) => `/papers/${id}`],
    // A paper its authors have revised, for the version history card; none in a corpus
    // that has not met one yet, and the shots are then skipped by name.
    [
      'revised',
      '/api/papers?revised=true&days=365&limit=1',
      (body) => body.items?.[0]?.id,
      (id) => `/papers/${id}`,
    ],
    ['digest', '/api/digests', (body) => body.items?.[0]?.slug, (slug) => `/digests/${slug}`],
    ['topic', '/api/topics', (body) => body.items?.[0]?.id, (id) => `/topics/${id}`],
  ];
  const found = {};
  for (const [name, probe, pick, toPath] of probes) {
    try {
      const response = await fetch(`${BASE}${probe}`);
      if (!response.ok) continue;
      const key = pick(await response.json());
      if (key !== undefined && key !== null) found[name] = toPath(key);
    } catch {
      // API down - the caller reports what was skipped.
    }
  }
  return found;
}

// The redesigned reading and exploration surfaces: list pages at both widths, and the
// editorial detail pages in light and dark - the serif and the accent-mix marks must hold
// in every theme.
async function shootSurfaces(browser, details) {
  const shots = [
    ['desktop-topics', '/topics', { width: 1280, height: 900 }, null],
    ['phone-topics', '/topics', { width: 390, height: 844 }, null],
    ['desktop-digests', '/digests', { width: 1280, height: 800 }, null],
    ['phone-digests', '/digests', { width: 390, height: 844 }, null],
    ['desktop-foryou', '/for-you', { width: 1280, height: 800 }, null],
    ['desktop-foryou-dark', '/for-you', { width: 1280, height: 800 }, 'dark'],
    ['phone-foryou', '/for-you', { width: 390, height: 844 }, null],
    ['desktop-paper', details.paper, { width: 1280, height: 900 }, null],
    // Wide enough for the reading column to reach its cap and the page to centre.
    ['desktop-paper-wide', details.paper, { width: 1600, height: 900 }, null],
    ['desktop-paper-dark', details.paper, { width: 1280, height: 900 }, 'dark'],
    ['desktop-paper-revised', details.revised, { width: 1440, height: 1000 }, null],
    ['desktop-paper-revised-dark', details.revised, { width: 1440, height: 1000 }, 'dark'],
    ['phone-paper-revised', details.revised, { width: 390, height: 844 }, null],
    // The revision marks in the byline, and the Revised chip that filters to them.
    ['desktop-feed-revised', '/?revised=1&days=90', { width: 1280, height: 900 }, null],
    ['desktop-digest-issue', details.digest, { width: 1280, height: 900 }, null],
    ['desktop-digest-issue-dark', details.digest, { width: 1280, height: 900 }, 'dark'],
    ['phone-digest-issue', details.digest, { width: 390, height: 844 }, null],
    ['desktop-topic-detail', details.topic, { width: 1280, height: 900 }, null],
    ['phone-topic-detail', details.topic, { width: 390, height: 844 }, null],
    ['desktop-benchmarks', '/benchmarks', { width: 1280, height: 1100 }, null],
    ['desktop-benchmarks-dark', '/benchmarks', { width: 1280, height: 1100 }, 'dark'],
    ['phone-benchmarks', '/benchmarks', { width: 390, height: 900 }, null],
    ['desktop-models-sorted', '/models?sort=downloads', { width: 1280, height: 900 }, null],
    ['phone-models', '/models?sort=downloads', { width: 390, height: 900 }, null],
    // The reading list as a browser with nothing stored gets it: shelves, the status
    // control on each row, and the preview pane at 80rem and up.
    ['desktop-saved', '/saved', { width: 1280, height: 900 }, null],
    ['desktop-saved-wide', '/saved', { width: 1440, height: 900 }, null],
    ['desktop-saved-dark', '/saved', { width: 1440, height: 900 }, 'dark'],
    ['desktop-saved-toread', '/saved?status=to-read', { width: 1440, height: 900 }, null],
    ['phone-saved', '/saved', { width: 390, height: 844 }, null],
    ['desktop-search', '/search?q=attention', { width: 1280, height: 900 }, null],
    ['phone-search', '/search?q=attention', { width: 390, height: 844 }, null],
    ['desktop-frontier', '/trends', { width: 1280, height: 1000 }, null],
    ['desktop-frontier-dark', '/trends', { width: 1280, height: 1000 }, 'dark'],
    ['phone-frontier', '/trends', { width: 390, height: 844 }, null],
    // The release list, with the newest marked New (nothing is stored in a fresh context)
    // and the version line in the footer below it.
    ['desktop-changelog', '/changelog', { width: 1280, height: 900 }, null],
    ['desktop-changelog-dark', '/changelog', { width: 1280, height: 900 }, 'dark'],
    ['phone-changelog', '/changelog', { width: 390, height: 844 }, null],
  ];
  for (const [name, path, viewport, theme] of shots) {
    if (!path) {
      console.log(`skipped ${name}: no live id (API down or empty)`);
      continue;
    }
    const context = await browser.newContext({ viewport });
    if (theme) {
      await context.addInitScript((value) => localStorage.setItem('rs-theme', value), theme);
    }
    const page = await context.newPage();
    await page.goto(`${BASE}${path}`, { waitUntil: 'load' });
    await page.waitForTimeout(900);
    await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
    await context.close();
    console.log(`captured ${name}`);
  }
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

// The paper page for a saved paper: the reading-list card in the side column and related
// work as rows, at rest and with the last list opened in full. Skipped by name when
// nothing is saved.
async function shootSavedPaper(browser) {
  const shots = [
    ['desktop-paper-saved', { width: 1280, height: 1100 }, null, false],
    ['desktop-paper-saved-dark', { width: 1280, height: 1100 }, 'dark', false],
    ['desktop-paper-related', { width: 1440, height: 1100 }, null, true],
    ['phone-paper-saved', { width: 390, height: 844 }, null, false],
    ['phone-paper-related', { width: 390, height: 844 }, null, true],
  ];
  const path = await discoverSavedPaper();
  if (path === null) {
    for (const [name] of shots) console.log(`skipped ${name}: nothing saved (API down or empty)`);
    return;
  }
  for (const [name, viewport, theme, related] of shots) {
    const context = await browser.newContext({ viewport });
    if (theme) {
      await context.addInitScript((value) => localStorage.setItem('rs-theme', value), theme);
    }
    const page = await context.newPage();
    await page.goto(`${BASE}${path}`, { waitUntil: 'load' });
    await page.waitForTimeout(900);
    if (related) {
      const tabs = page.locator('[data-rel-tab]');
      if ((await tabs.count()) > 1) await tabs.last().click();
      const all = page.locator('[data-rel-panel][data-active] [data-rel-all]');
      if ((await all.count()) > 0) await all.click();
      // The section under the abstract, with its heading at the top of the shot.
      await page.locator('[data-related]').evaluate((node) => node.scrollIntoView({ block: 'start' }));
      await page.waitForTimeout(400);
    }
    await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
    await context.close();
    console.log(`captured ${name}`);
  }
}

// The reading list's editor, open, and its Done shelf opened. Nothing is changed: the
// editor is shot and closed without saving. Skipped by name when nothing is saved.
async function shootLibrary(browser) {
  const names = ['desktop-saved-editor', 'phone-saved-editor', 'desktop-saved-done-open'];
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.addInitScript(() =>
    localStorage.setItem('rs-prefs', JSON.stringify({ v: 2, split: 'off' })),
  );
  const page = await context.newPage();
  try {
    await page.goto(`${BASE}/saved`, { waitUntil: 'load' });
    await page.waitForTimeout(900);
    const edit = page.locator('ul[data-status-list] [data-edit-library]').first();
    if ((await edit.count()) === 0) {
      for (const name of names) console.log(`skipped ${name}: nothing saved (API down or empty)`);
      return;
    }
    for (const [name, viewport] of [
      ['desktop-saved-editor', { width: 1280, height: 900 }],
      ['phone-saved-editor', { width: 390, height: 844 }],
    ]) {
      await page.setViewportSize(viewport);
      await page.reload({ waitUntil: 'load' });
      await page.waitForTimeout(700);
      await edit.click();
      await page.waitForSelector('.library-card', { timeout: 8000 });
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
      console.log(`captured ${name}`);
      await page.keyboard.press('Escape');
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.reload({ waitUntil: 'load' });
    await page.waitForTimeout(700);
    const done = page.locator('details[data-status-section="done"]:not([hidden])');
    if ((await done.count()) === 0) {
      console.log('skipped desktop-saved-done-open: nothing marked done');
      return;
    }
    await done.locator('summary').click();
    await done.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${OUT}/desktop-saved-done-open.png`, fullPage: false });
    console.log('captured desktop-saved-done-open');
  } finally {
    await context.close();
  }
}

// The saved views menu, open. Three views are made through the site's own proxy and removed
// afterwards; a name that is already taken is left alone and used as it stands, so a run
// that was interrupted (or an account that really has a view called this) costs nothing.
// With the API down there is no account to keep views in and the shots are skipped by name.
const VIEW_SEEDS = [
  { name: 'RL radar', query_string: 'topic=rl&days=14&sort=activity', layout: { view: 'table' } },
  {
    name: 'Weekend reading',
    query_string: 'category=cs.CL&category=cs.AI&days=7&min_citations=5',
    layout: { view: 'cards' },
  },
  { name: 'Revised this week', query_string: 'revised=1&days=7', layout: { split: 'off' } },
];

async function shootViews(browser) {
  const names = ['desktop-views-menu', 'desktop-views-menu-dark', 'desktop-views-none', 'phone-views-menu'];
  const made = [];
  let open = null;
  try {
    for (const seed of VIEW_SEEDS) {
      const response = await fetch(`${BASE}/api/me/views`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(seed),
      });
      if (response.ok) made.push(await response.json());
    }
    const listed = await fetch(`${BASE}/api/me/views`);
    if (listed.ok) {
      open = (await listed.json()).items.find((view) => view.name === VIEW_SEEDS[0].name) ?? null;
    }
  } catch {
    // the API is down; fall through to the skip below
  }
  if (!open) {
    for (const name of names) console.log(`skipped ${name}: no saved views (API down)`);
    return;
  }
  const inView = `/?${open.query_string}&view=${open.id}`;
  const shots = [
    // As saved: the page matches the view, so there is nothing to write back.
    [names[0], inView, { width: 1280, height: 900 }, { view: 'table' }, null],
    // Drifted: another window and another arrangement, so Update is on offer.
    [names[1], `/?topic=rl&days=90&view=${open.id}`, { width: 1280, height: 900 }, { view: 'cards' }, 'dark'],
    // No view open: the bare button, and a menu with nothing to update, rename or delete.
    [names[2], '/?days=90', { width: 1280, height: 900 }, {}, null],
    [names[3], inView, { width: 390, height: 844 }, {}, null],
  ];
  try {
    for (const [name, path, viewport, prefs, theme] of shots) {
      const context = await browser.newContext({ viewport });
      await context.addInitScript(
        ([stored, chosenTheme]) => {
          localStorage.setItem('rs-prefs', JSON.stringify({ v: 2, ...stored }));
          if (chosenTheme) localStorage.setItem('rs-theme', chosenTheme);
        },
        [prefs, theme],
      );
      const page = await context.newPage();
      await page.goto(`${BASE}${path}`, { waitUntil: 'load' });
      await page.waitForTimeout(900);
      await page.click('[data-open-views]');
      await page.waitForSelector('.views [role="dialog"]', { timeout: 6000 });
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
      await context.close();
      console.log(`captured ${name}`);
    }
  } finally {
    for (const view of made) {
      await fetch(`${BASE}/api/me/views/${view.id}?revision=${view.revision}`, {
        method: 'DELETE',
      }).catch(() => undefined);
    }
  }
}

// What the feed knows about the reader: the count of papers that arrived since their last
// visit, the dot on each of those rows, the Opened mark on rows they have been into, and
// the first-run card. The first three hang off a cookie the middleware keeps, so each shot
// is of a browser that was last here just before the middle arrival on the first page -
// about half the rows are new. Opened rows are whatever the account has opened in the
// last month; none in an account that has opened nothing. With the API down there is
// nothing to compare against and the shots are skipped by name.
async function shootAwareness(browser) {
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
  const cookie = (name, value) => ({
    name,
    value: encodeURIComponent(value),
    domain: '127.0.0.1',
    path: '/',
  });
  const NO_PANE = { split: 'off' };
  const returning = [
    ['desktop-feed-new', '/', { width: 1440, height: 900 }, {}, null],
    ['desktop-feed-new-dark', '/', { width: 1440, height: 900 }, {}, 'dark'],
    ['desktop-feed-new-list', '/', { width: 1280, height: 900 }, NO_PANE, null],
    ['desktop-feed-new-table', '/', { width: 1280, height: 900 }, { view: 'table', ...NO_PANE }, null],
    ['desktop-feed-new-cards', '/', { width: 1280, height: 900 }, { view: 'cards', ...NO_PANE }, null],
    // The filtered list the count links to, with its chip.
    ['desktop-feed-new-only', '/?new=1', { width: 1280, height: 900 }, NO_PANE, null],
    // The treatment switched off: the same rows with no quieter titles and no marks.
    ['desktop-feed-opened-off', '/', { width: 1280, height: 900 }, { opened: 'off', ...NO_PANE }, null],
    ['desktop-foryou-new', '/for-you', { width: 1440, height: 900 }, {}, null],
    ['phone-feed-new', '/', { width: 390, height: 844 }, {}, null],
    ['phone-feed-new-dark', '/', { width: 390, height: 844 }, {}, 'dark'],
  ];
  for (const [name, path, viewport, prefs, theme] of returning) {
    if (since === null) {
      console.log(`skipped ${name}: no arrival times (API down or older)`);
      continue;
    }
    const context = await browser.newContext({ viewport });
    await context.addCookies([
      cookie('rs-visit', JSON.stringify({ last: since })),
      cookie('rs-tz', 'America/New_York'),
      cookie('rs-setup', 'done'),
    ]);
    // No `at` stamp, so nothing here is synced to the local account (see shootLayouts).
    await context.addInitScript(
      ([stored, mode]) => {
        localStorage.setItem('rs-prefs', JSON.stringify({ v: 2, ...stored }));
        if (mode) localStorage.setItem('rs-theme', mode);
      },
      [prefs, theme],
    );
    const page = await context.newPage();
    await page.goto(`${BASE}${path}`, { waitUntil: 'load' });
    await page.waitForTimeout(900);
    await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
    await context.close();
    console.log(`captured ${name}`);
  }

  // The first-run card, asked for by name so it shows whatever the account holds: at rest,
  // and with two fields, a typed topic and a layout chosen. Nothing is saved.
  const setup = [
    ['desktop-setup', { width: 1280, height: 900 }, null, false],
    ['desktop-setup-chosen', { width: 1280, height: 900 }, null, true],
    ['desktop-setup-chosen-dark', { width: 1280, height: 900 }, 'dark', true],
    ['phone-setup', { width: 390, height: 844 }, null, false],
    ['phone-setup-chosen', { width: 390, height: 844 }, null, true],
  ];
  for (const [name, viewport, theme, chosen] of setup) {
    const context = await browser.newContext({ viewport });
    if (theme) {
      await context.addInitScript((value) => localStorage.setItem('rs-theme', value), theme);
    }
    const page = await context.newPage();
    await page.goto(`${BASE}/?setup=1`, { waitUntil: 'load' });
    await page.waitForTimeout(700);
    const card = page.locator('[data-setup]');
    if ((await card.count()) === 0) {
      console.log(`skipped ${name}: no set-up card (signed out or API down)`);
      await context.close();
      continue;
    }
    if (chosen) {
      await card.locator('[data-setup-field]').nth(0).click();
      await card.locator('[data-setup-field]').nth(3).click();
      await card.locator('#setup-topic').fill('agent evaluation');
      await card.locator('#setup-topic').press('Enter');
      await page.waitForTimeout(300);
    }
    await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
    await context.close();
    console.log(`captured ${name}`);
  }
}

// The phone's own pieces: the paper sheet a press on a row raises, in both themes and on the
// reading list where it also carries the paper's status, and the bar in dark. The feed,
// For You and reading-list shots elsewhere in this file show the bar and the short rows at
// rest. The phone's code is fetched after load, so each shot waits for it before pressing
// anything.
async function shootPhone(browser) {
  const shots = [
    ['phone-sheet', '/', null, true],
    ['phone-sheet-dark', '/', 'dark', true],
    ['phone-sheet-saved', '/saved', null, true],
    ['phone-search-sheet', '/search?q=attention', null, true],
    ['phone-home-dark', '/', 'dark', false],
    ['phone-foryou-dark', '/for-you', 'dark', false],
  ];
  for (const [name, path, theme, raised] of shots) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.addCookies([
      { name: 'rs-setup', value: 'done', domain: '127.0.0.1', path: '/' },
    ]);
    if (theme) {
      await context.addInitScript((value) => localStorage.setItem('rs-theme', value), theme);
    }
    // A previewed paper is logged as an open; the shots leave no trace on the account.
    await context.addInitScript(() => {
      navigator.sendBeacon = () => false;
    });
    await context.route('**/api/events', (route) => route.fulfill({ status: 204, body: '' }));
    const page = await context.newPage();
    await page.goto(`${BASE}${path}`, { waitUntil: 'load' });
    await page
      .waitForFunction(
        () => performance.getEntriesByType('resource').some((entry) => entry.name.includes('sheet-controller')),
        null,
        { timeout: 8000 },
      )
      .catch(() => {});
    await page.waitForTimeout(600);
    if (raised) {
      const row = page.locator('ul[data-views] li.row').nth(1);
      if ((await row.count()) === 0) {
        console.log(`skipped ${name}: no rows on ${path}`);
        await context.close();
        continue;
      }
      await row.click({ position: { x: 6, y: 6 } });
      await page.waitForSelector('[data-sheet-body] [data-preview-of]', { timeout: 8000 });
      await page.waitForTimeout(600); // past the slide up
    }
    await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
    await context.close();
    console.log(`captured ${name}`);
  }
}

// Scout in a place of its own: the docked column at the two widths it lays out differently
// (the pane steps aside at 1280 and stays at 1440), in both themes, on a page with no list,
// and empty with a paper pinned; then the sheet a narrower window gets, on a phone and on a
// tablet. The column's code is fetched after load, so each shot waits for the composer.
// Selection: the name opens the page and the rest of a row previews, so what there is to
// see is where a preview shows when no pane is beside the list (a panel from the right),
// the bar at the top of the pane, and the two small menus beside the feed's heading.
async function shootSelection(browser) {
  const FEED = '/?days=90';
  const open = async (viewport, { prefs = {}, theme = null, path = FEED } = {}) => {
    const context = await browser.newContext({ viewport });
    await context.addCookies([{ name: 'rs-setup', value: 'done', domain: '127.0.0.1', path: '/' }]);
    await context.addInitScript(
      ([stored, chosenTheme]) => {
        localStorage.setItem('rs-prefs', JSON.stringify({ v: 2, ...stored }));
        if (chosenTheme) localStorage.setItem('rs-theme', chosenTheme);
        // A previewed paper is logged as an open; the shots leave no trace on the account.
        navigator.sendBeacon = () => true;
      },
      [prefs, theme],
    );
    await context.route('**/api/events', (route) => route.fulfill({ status: 204, body: '' }));
    const page = await context.newPage();
    await page.goto(`${BASE}${path}`, { waitUntil: 'load' });
    await page.waitForTimeout(700);
    return { context, page };
  };
  const snap = async (page, context, name) => {
    await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
    await context.close();
    console.log(`captured ${name}`);
  };

  // A row pressed where there is no pane: the preview comes in from the right.
  for (const [name, viewport, options] of [
    ['desktop-sheet', { width: 1440, height: 900 }, { prefs: { split: 'off' } }],
    ['desktop-sheet-dark', { width: 1440, height: 900 }, { prefs: { split: 'off' }, theme: 'dark' }],
    ['desktop-sheet-cards', { width: 1440, height: 900 }, { prefs: { split: 'off', view: 'cards' } }],
    ['tablet-sheet', { width: 900, height: 1100 }, {}],
  ]) {
    const { context, page } = await open(viewport, options);
    const row = page.locator('ul[data-views] li.row').nth(2);
    if ((await row.count()) === 0) {
      console.log(`skipped ${name}: no rows on the feed`);
      await context.close();
      continue;
    }
    await page
      .waitForFunction(
        () => performance.getEntriesByType('resource').some((entry) => entry.name.includes('sheet-controller')),
        null,
        { timeout: 8000 },
      )
      .catch(() => {});
    await row.click({ position: { x: 6, y: 6 } });
    await page.waitForSelector('[data-sheet-body] [data-preview-of]', { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(600);
    await snap(page, context, name);
  }

  // The pane with a paper chosen further down the list: the bar's count and its buttons.
  {
    const { context, page } = await open({ width: 1440, height: 900 });
    await page.waitForSelector('[data-preview-of]', { timeout: 6000 }).catch(() => {});
    const row = page.locator('ul[data-views] li.row').nth(3);
    if ((await row.count()) > 0) {
      await row.click({ position: { x: 6, y: 6 } });
      await page.waitForTimeout(500);
      // The pointer left on the next row's name, to show the name reading as a link.
      await page.locator('ul[data-views] li.row a.title').nth(4).hover();
      await page.waitForTimeout(250);
    }
    await page.screenshot({ path: `${OUT}/desktop-pane-bar.png`, fullPage: false });
    // And with the paper scrolled under it: the bar stays, the text passes behind.
    await page.evaluate(() => {
      const pane = document.querySelector('[data-preview-pane]');
      if (pane) pane.scrollTop = 260;
    });
    await page.waitForTimeout(250);
    await snap(page, context, 'desktop-pane-bar-scrolled');
  }

  // The two menus beside the heading, each open, and a filtered feed whose chips now sit
  // in the toolbar row.
  for (const [name, viewport, which, options] of [
    ['desktop-pick-window', { width: 1440, height: 900 }, 0, {}],
    ['desktop-pick-order-1280', { width: 1280, height: 900 }, 1, {}],
    ['desktop-pick-order-dark', { width: 1440, height: 900 }, 1, { theme: 'dark' }],
    ['phone-pick-window', { width: 390, height: 844 }, 0, {}],
    ['phone-pick-order', { width: 390, height: 844 }, 1, {}],
  ]) {
    const { context, page } = await open(viewport, options);
    await page.locator('.pick summary').nth(which).click();
    await page.waitForTimeout(300);
    await snap(page, context, name);
  }
  for (const [name, viewport] of [
    ['desktop-feed-chips', { width: 1440, height: 900 }],
    ['desktop-feed-chips-1280', { width: 1280, height: 900 }],
    ['phone-feed-chips', { width: 390, height: 844 }],
  ]) {
    const { context, page } = await open(viewport, {
      path: '/?days=90&sort=citations&topic=nlp&category=cs.CL&revised=1',
    });
    await snap(page, context, name);
  }
}

async function shootScout(browser) {
  async function open(viewport, { dark = false, docked = false, phone = false, seeded = true } = {}) {
    const context = await browser.newContext({
      viewport,
      ...(phone ? { hasTouch: true, isMobile: true } : {}),
    });
    await context.addCookies([
      { name: 'rs-setup', value: 'done', domain: '127.0.0.1', path: '/' },
    ]);
    await context.addInitScript(
      ([envelope, theme, dock]) => {
        navigator.sendBeacon = () => false;
        if (envelope) localStorage.setItem('rs-scout-chat', JSON.stringify(envelope));
        if (theme) localStorage.setItem('rs-theme', theme);
        if (dock) localStorage.setItem('rs-scout-dock', '1');
      },
      [seeded ? CONVERSATION : null, dark ? 'dark' : null, docked],
    );
    await context.route('**/api/events', (route) => route.fulfill({ status: 204, body: '' }));
    const page = await context.newPage();
    await page.goto(`${BASE}/?days=90`, { waitUntil: 'load' });
    await page.waitForTimeout(900);
    return { context, page };
  }
  const composer = (page) =>
    page.waitForSelector('[data-scout-dock] .sd-composer input', { state: 'visible', timeout: 8000 });

  const columns = [
    ['scout-dock-1440', { width: 1440, height: 900 }, false],
    ['scout-dock-1440-dark', { width: 1440, height: 900 }, true],
    ['scout-dock-1280', { width: 1280, height: 800 }, false],
    ['scout-dock-1280-dark', { width: 1280, height: 800 }, true],
  ];
  for (const [name, viewport, dark] of columns) {
    const { context, page } = await open(viewport, { dark, docked: true });
    await composer(page);
    await page.waitForTimeout(700);
    await page.screenshot({ path: `${OUT}/${name}.png` });
    if (name === 'scout-dock-1440') {
      // A page without a list or a pane: the column is the same and the page still fits.
      await page.goto(`${BASE}/topics`, { waitUntil: 'load' });
      await composer(page);
      await page.waitForTimeout(700);
      await page.screenshot({ path: `${OUT}/scout-dock-1440-topics.png` });
    }
    await context.close();
    console.log(`captured ${name}`);
  }

  // No conversation yet, opened from a paper: the welcome and the pinned paper's band.
  {
    const { context, page } = await open({ width: 1440, height: 900 }, { seeded: false });
    const ask = page.locator('[data-preview-pane] [data-ask-scout]');
    if ((await ask.count()) > 0) {
      await ask.click();
      await composer(page);
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${OUT}/scout-dock-pinned.png` });
      console.log('captured scout-dock-pinned');
    } else {
      console.log('skipped scout-dock-pinned: no paper in the preview pane');
    }
    await context.close();
  }

  for (const [name, dark, seeded] of [
    ['phone-scout', false, true],
    ['phone-scout-dark', true, true],
    ['phone-scout-empty', false, false],
  ]) {
    const { context, page } = await open({ width: 390, height: 844 }, { dark, phone: true, seeded });
    await page.locator('[data-open-scout]').tap();
    await composer(page);
    await page.waitForTimeout(700); // past the slide up
    await page.screenshot({ path: `${OUT}/${name}.png` });
    await context.close();
    console.log(`captured ${name}`);
  }

  // Between the phone and the column there is no Dock control; the sheet is what "Ask Scout
  // about this" on a paper raises, from the side, with that paper pinned.
  {
    const { context, page } = await open({ width: 900, height: 1100 });
    const title = page.locator('ul[data-views] li.row a.title').first();
    if ((await title.count()) === 0) {
      console.log('skipped tablet-scout: no rows on the feed');
      await context.close();
      return;
    }
    await title.click();
    await page.waitForSelector('[data-ask-scout]', { timeout: 8000 });
    await page.waitForTimeout(600);
    await page.locator('[data-ask-scout]').first().click();
    await composer(page);
    await page.waitForTimeout(700);
    await page.screenshot({ path: `${OUT}/tablet-scout.png` });
    await context.close();
    console.log('captured tablet-scout');
  }
}

mkdirSync(OUT, { recursive: true });
const server = startServer();
try {
  await waitForServer();
  const browser = await chromium.launch();
  for (const [name, viewport] of VIEWPORTS) {
    await shoot(browser, name, viewport);
    console.log(`captured ${name}: home, drawer or avatar menu and settings, chat`);
  }
  await shootPrefs(browser);
  console.log('captured desktop-prefs and desktop-profile (dark, ocean, large, compact)');
  await shootLayouts(browser);
  await shootSurfaces(browser, await discoverDetails());
  await shootSavedPaper(browser);
  await shootAwareness(browser);
  await shootPhone(browser);
  await shootScout(browser);
  await shootSelection(browser);
  await shootViews(browser);
  await shootLibrary(browser);
  await browser.close();
} finally {
  server.kill();
}
console.log(`screenshots in ${OUT}`);
