// Probe the profile page against the built site, and shoot it. The tabs, the avatar that
// changes in the header with the click, the save that fails and puts the old picture back,
// the appearance controls that the settings drawer shares - none of that shows in a
// screenshot at rest - and then the pictures themselves, at four widths and both themes,
// to be read before merging.
//
// Run after `pnpm build`, with the API up:
//   node scripts/profile-smoke.mjs
// Exits 1 on any FAIL. Shots land in .smoke/profile-*.png (gitignored).
//
// The local account is left as it was found. The one real write is the avatar (a reload
// has to show it came back from the server), and the run restores the original, pass or
// fail. A display name and the appearance choices are answered by the probe itself and
// never reach the API; reading events are swallowed.
//
// Two states cannot be reached by clicking: an API one release behind this page (no
// summary route) and an API that answers nothing useful. A second copy of the built site
// is pointed at a small stand-in API that plays each in turn.

import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('..', import.meta.url));
const OUT = fileURLToPath(new URL('../.smoke', import.meta.url));
const API = process.env.API_URL ?? 'http://127.0.0.1:8000';
const PORT = 4389;
const BASE = `http://127.0.0.1:${PORT}`;
const ALT_PORT = 4388;
const ALT = `http://127.0.0.1:${ALT_PORT}`;
const STANDIN_PORT = 4387;

// Routes a local install answers 404 by design: each is how the page learns a capability
// is switched off (web push, synced highlights), not a fault.
const EXPECTED_MISSES = ['/api/me/push-key'];

const results = [];
function record(name, ok, note = '') {
  results.push([name, ok, note]);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${note ? ` - ${note}` : ''}`);
}

for (const [url, port] of [
  [BASE, PORT],
  [ALT, ALT_PORT],
  [`http://127.0.0.1:${STANDIN_PORT}`, STANDIN_PORT],
]) {
  try {
    await fetch(url, { redirect: 'manual' });
    console.error(`profile-smoke: something already answers on ${url} - kill it first (lsof -ti :${port})`);
    process.exit(1);
  } catch {
    // nothing listening - good
  }
}

// The stand-in API: the real one, except where the mode says otherwise.
//   missing - no summary route (an older API), and a search history to clear
//   failing - every answer is a 503
let mode = 'missing';
let historyCleared = false;
const standin = createServer(async (request, response) => {
  const send = (status, body) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  };
  const path = (request.url ?? '').split('?')[0];
  if (mode === 'failing') return send(503, { detail: 'unavailable' });
  if (path === '/v1/me/summary') return send(404, { detail: 'Not Found' });
  if (path === '/v1/me/history') {
    if (request.method === 'DELETE') historyCleared = true;
    return send(200, {
      items: historyCleared || request.method === 'DELETE' ? [] : ['agent memory', 'sparse autoencoders'],
    });
  }
  try {
    const upstream = await fetch(`${API}${request.url}`, {
      method: request.method,
      headers: { accept: 'application/json' },
    });
    response.writeHead(upstream.status, { 'content-type': 'application/json' });
    response.end(await upstream.text());
  } catch {
    send(502, { detail: 'upstream' });
  }
});
await new Promise((resolve) => standin.listen(STANDIN_PORT, '127.0.0.1', resolve));

function serve(port, base, api) {
  return spawn('node', ['dist/server/entry.mjs'], {
    cwd: root,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      API_URL: api,
      // The proxy refuses a mutating request from any origin but this one.
      SITE_URL: base,
    },
    stdio: 'ignore',
  });
}
const servers = [serve(PORT, BASE, API), serve(ALT_PORT, ALT, `http://127.0.0.1:${STANDIN_PORT}`)];

async function waitFor(base) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(`${base}/about`, { redirect: 'manual' });
      if (response.status < 500) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('the built server did not start; did you run pnpm build?');
}

// A press changes the page inside a view transition, and the browser runs that callback
// on a later frame. Poll for the outcome instead of reading on the same tick as the click.
async function settled(read, done, timeout = 4000) {
  const deadline = Date.now() + timeout;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 60));
    value = await read();
  }
  return value;
}

// A context that cannot dirty the account: reading events go nowhere, and a PATCH to the
// account is answered here unless it is the avatar - the one write the probes need real.
async function open(browser, base, { viewport = { width: 1280, height: 900 }, theme = null, prefs = null, storage = {} } = {}) {
  const context = await browser.newContext({ viewport });
  await context.addCookies([{ name: 'rs-setup', value: 'done', url: base }]);
  await context.addInitScript(
    ({ theme, prefs, storage }) => {
      navigator.sendBeacon = () => true;
      if (theme) localStorage.setItem('rs-theme', theme);
      // No `at` stamp on purpose: a stamped envelope is newer than the account's copy and
      // would be synced to it.
      if (prefs) localStorage.setItem('rs-prefs', JSON.stringify({ v: 2, ...prefs }));
      for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, value);
    },
    { theme, prefs, storage },
  );
  await context.route('**/api/events', (route) => route.fulfill({ status: 204, body: '' }));
  const state = { failAvatar: false, patches: [] };
  await context.route('**/api/me', async (route) => {
    const request = route.request();
    if (request.method() !== 'PATCH') return route.continue();
    const body = JSON.parse(request.postData() ?? '{}');
    state.patches.push(body);
    if ('avatar' in body) {
      if (state.failAvatar) return route.fulfill({ status: 500, body: '{}' });
      return route.continue();
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ display_name: body.display_name ?? null, prefs: body.prefs ?? null }),
    });
  });
  const page = await context.newPage();
  // What went wrong on the page: thrown errors, console errors, and requests that failed.
  // A failed request is named by its address rather than by the console's one-line notice
  // of it, so a known and intended miss can be told from a new one.
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
      errors.push(message.text());
    }
  });
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname;
    if (response.status() >= 400 && !EXPECTED_MISSES.some((miss) => path === miss)) {
      errors.push(`${response.status()} ${path}`);
    }
  });
  return { context, page, state, errors };
}

const shown = (page) =>
  page.evaluate(() => ({
    panels: [...document.querySelectorAll('[role="tabpanel"]')]
      .filter((panel) => !panel.hidden)
      .map((panel) => panel.id),
    selected: [...document.querySelectorAll('[role="tab"][aria-selected="true"]')].map(
      (tab) => tab.dataset.tab,
    ),
    tab: new URL(location.href).searchParams.get('tab'),
    marker: window.__profileProbe === true,
    focus: document.activeElement?.id || document.activeElement?.className || '',
  }));

async function probeTabs(browser) {
  const { context, page, errors } = await open(browser, BASE);
  await page.goto(`${BASE}/profile`, { waitUntil: 'load' });
  await page.waitForTimeout(700);
  await page.evaluate(() => {
    window.__profileProbe = true;
  });
  const first = await shown(page);
  record(
    'the page opens on Overview, one panel on screen',
    first.panels.join() === 'panel-overview' && first.selected.join() === 'overview',
    JSON.stringify(first),
  );

  await page.locator('[role="tab"][data-tab="appearance"]').click();
  const clicked = await settled(() => shown(page), (value) => value.tab === 'appearance');
  record(
    'a tab switches in place: one panel, the address follows, no navigation',
    clicked.panels.join() === 'panel-appearance' && clicked.selected.join() === 'appearance' &&
      clicked.tab === 'appearance' && clicked.marker,
    JSON.stringify(clicked),
  );

  await page.locator('[role="tab"][data-tab="appearance"]').focus();
  await page.keyboard.press('ArrowRight');
  const right = await settled(() => shown(page), (value) => value.tab === 'account');
  await page.keyboard.press('ArrowRight');
  const wrapped = await settled(() => shown(page), (value) => value.tab === 'overview');
  await page.keyboard.press('End');
  const end = await settled(() => shown(page), (value) => value.tab === 'account');
  record(
    'the arrow keys walk the tabs, wrap, and take focus with them',
    right.panels.join() === 'panel-account' && right.focus === 'tab-account' &&
      wrapped.panels.join() === 'panel-overview' && wrapped.focus === 'tab-overview' &&
      end.panels.join() === 'panel-account',
    JSON.stringify({ right: right.focus, wrapped: wrapped.focus, end: end.panels }),
  );

  await page.locator('[role="tab"][data-tab="overview"]').click();
  await settled(() => shown(page), (value) => value.tab === 'overview');
  await page.locator('[data-tab-link="account"]').click();
  const edit = await settled(() => shown(page), (value) => value.focus === 'display-name');
  record(
    'Edit name opens Account with the name field focused',
    edit.panels.join() === 'panel-account' && edit.focus === 'display-name' && edit.marker,
    JSON.stringify(edit),
  );

  await page.goto(`${BASE}/profile?tab=interests`, { waitUntil: 'load' });
  const deep = await shown(page);
  await page.goto(`${BASE}/profile?tab=billing`, { waitUntil: 'load' });
  const stale = await shown(page);
  record(
    'a tab in the address is the tab rendered; an unknown one lands on Overview',
    deep.panels.join() === 'panel-interests' && deep.selected.join() === 'interests' &&
      stale.panels.join() === 'panel-overview',
    JSON.stringify({ deep: deep.panels, stale: stale.panels }),
  );
  record('nothing failed through the tab probes', errors.length === 0, errors.join(' | '));
  await context.close();
}

async function probeStats(browser) {
  const marks = [1, 2].map((n) => ({
    id: `probe-${n}`,
    page: 1,
    color: 'amber',
    text: 'a sentence',
    rects: [{ x: 1, y: 2, w: 30, h: 4 }],
  }));
  const { context, page } = await open(browser, BASE, {
    storage: {
      'rs-highlights:arxiv:0000.00000': JSON.stringify({ v: 1, savedAt: Date.now(), items: marks }),
    },
  });
  await page.goto(`${BASE}/profile`, { waitUntil: 'load' });
  await page.waitForTimeout(700);
  const read = await page.evaluate(async () => {
    const tiles = Object.fromEntries(
      [...document.querySelectorAll('.stat')].map((tile) => [
        tile.querySelector('dt')?.textContent?.trim(),
        {
          num: tile.querySelector('.num')?.textContent?.trim(),
          note: tile.querySelector('.note')?.textContent?.trim(),
        },
      ]),
    );
    const summary = await (await fetch('/api/me/summary')).json();
    const library = await (await fetch('/api/me/saved?limit=1')).json();
    const key = Object.fromEntries(
      [...document.querySelectorAll('.key li')].map((row) => [
        row.querySelector('span')?.textContent?.trim(),
        Number(row.querySelector('b')?.textContent),
      ]),
    );
    return { tiles, summary, counts: library.counts ?? null, key, synced: summary.highlights !== null };
  });
  const total = Object.values(read.summary.saved).reduce((sum, n) => sum + n, 0);
  const sameAsLibrary =
    read.counts === null ||
    ['to-read', 'reading', 'done'].every((status) => read.counts[status] === read.summary.saved[status]);
  record(
    'the reading-list numbers are the reading list\'s own',
    Number(read.tiles['On the reading list']?.num) === total && sameAsLibrary &&
      (total === 0 ||
        (read.key.Reading === read.summary.saved.reading &&
          read.key['To read'] === read.summary.saved['to-read'] &&
          read.key.Done === read.summary.saved.done)),
    JSON.stringify({ tile: read.tiles['On the reading list'], saved: read.summary.saved, library: read.counts }),
  );
  record(
    'papers opened is the account\'s count and says how far back it reaches',
    Number(read.tiles['Papers opened']?.num) === read.summary.opened &&
      (read.tiles['Papers opened']?.note ?? '').includes(`last ${read.summary.opened_days} days`),
    JSON.stringify(read.tiles['Papers opened']),
  );
  record(
    'unsynced highlights are counted in this browser, and the tile says so',
    read.synced ||
      (read.tiles.Highlights?.num === '2' && read.tiles.Highlights?.note === 'across 1 paper, in this browser'),
    JSON.stringify(read.tiles.Highlights),
  );
  await context.close();
}

const pictures = (page) =>
  page.evaluate(() => {
    // Compared as drawings, not as markup: a hydrated island leaves comment markers a
    // server render does not have.
    const art = (root) =>
      root?.querySelector('svg.owl-avatar')?.innerHTML.replace(/<!--.*?-->/g, '').trim() ?? null;
    return {
      header: art(document.querySelector('.avatar-menu .avatar')),
      band: art(document.querySelector('.band .live-avatar')),
      pressed: [...document.querySelectorAll('.avatar-grid .pick[aria-pressed="true"] .name')].map(
        (name) => name.textContent,
      ),
      status: document.querySelector('.avatar-grid + .status')?.textContent?.trim() ?? '',
      marker: window.__profileProbe === true,
      focus: document.activeElement?.querySelector?.('.name')?.textContent ?? '',
    };
  });

async function probeAvatar(browser) {
  const { context, page, state, errors } = await open(browser, BASE);
  await page.goto(`${BASE}/profile?tab=appearance`, { waitUntil: 'load' });
  await page.waitForTimeout(900);
  const original = await page.evaluate(async () => (await (await fetch('/api/me')).json()).avatar ?? null);
  try {
    await page.evaluate(() => {
      window.__profileProbe = true;
    });
    const before = await pictures(page);
    const [first, second] = ['Doctor', 'Musician'].filter((label) => !before.pressed.includes(label));
    await page.locator('.avatar-grid .pick', { hasText: first }).click();
    const picked = await settled(
      () => pictures(page),
      (value) => value.pressed.join() === first && value.status === 'Saved' && value.header !== before.header,
    );
    record(
      'a picked avatar is in the header and the band with the click, no reload',
      picked.pressed.join() === first && picked.header !== null && picked.header === picked.band &&
        picked.header !== before.header && picked.status === 'Saved' && picked.marker,
      JSON.stringify({ pressed: picked.pressed, status: picked.status, same: picked.header === picked.band }),
    );

    await page.reload({ waitUntil: 'load' });
    await page.waitForTimeout(900);
    const reloaded = await pictures(page);
    record(
      'the pick survives a reload: it came back from the account',
      reloaded.pressed.join() === first && reloaded.header === picked.header && reloaded.band === picked.band,
      JSON.stringify({ pressed: reloaded.pressed }),
    );

    state.failAvatar = true;
    await page.locator('.avatar-grid .pick', { hasText: second }).click();
    const failed = await settled(() => pictures(page), (value) => value.status.startsWith('Could not'));
    state.failAvatar = false;
    record(
      'a save that fails puts the previous picture back, here and in the header',
      failed.pressed.join() === first && failed.header === reloaded.header &&
        failed.band === reloaded.band && failed.status.startsWith('Could not save'),
      JSON.stringify({ pressed: failed.pressed, status: failed.status }),
    );

    const sent = state.patches.length;
    await page.locator('.avatar-grid .pick[aria-pressed="true"]').focus();
    await page.keyboard.press('ArrowRight');
    const stepped = await pictures(page);
    await page.keyboard.press('End');
    const end = await pictures(page);
    await page.keyboard.press('Home');
    const home = await pictures(page);
    const labels = await page.locator('.avatar-grid .pick .name').allTextContents();
    const tabStops = await page.locator('.avatar-grid .pick[tabindex="0"]').count();
    record(
      'the arrow keys walk the grid without choosing, one tab stop for all of it',
      stepped.focus === labels[labels.indexOf(first) + 1] && end.focus === 'Initials' &&
        home.focus === labels[0] && home.pressed.join() === first &&
        state.patches.length === sent && tabStops === 1,
      JSON.stringify({ stepped: stepped.focus, end: end.focus, home: home.focus, tabStops }),
    );

    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    const initials = await settled(() => pictures(page), (value) => value.pressed.join() === 'Initials' && value.status === 'Saved');
    const menu = await page.evaluate(() => ({
      header: document.querySelector('.avatar-menu .avatar')?.textContent?.trim(),
      band: document.querySelector('.band .live-avatar .initials')?.textContent?.trim(),
    }));
    record(
      'Initials is a choice like the rest: the pictures give way to the letters',
      initials.pressed.join() === 'Initials' && initials.header === null && initials.band === null &&
        (menu.header ?? '').length > 0 && menu.header === menu.band,
      JSON.stringify({ ...menu, pressed: initials.pressed }),
    );
    record(
      'nothing failed through the avatar probes but the save that was made to',
      errors.join() === '500 /api/me',
      errors.join(' | '),
    );
  } finally {
    await page.evaluate(
      (avatar) =>
        fetch('/api/me', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ avatar: avatar ?? '' }),
        }),
      original,
    );
    await context.close();
  }
}

async function probeName(browser) {
  const { context, page } = await open(browser, BASE);
  await page.goto(`${BASE}/profile?tab=account`, { waitUntil: 'load' });
  await page.waitForTimeout(900);
  await page.locator('#display-name').fill('Probe Reader');
  await page.getByRole('button', { name: 'Save name' }).click();
  const read = () =>
    page.evaluate(() => ({
      heading: document.querySelector('[data-profile-name]')?.textContent,
      header: document.querySelector('.avatar-menu .avatar')?.getAttribute('title'),
    }));
  const named = await settled(read, (value) => value.heading === 'Probe Reader' && value.header === 'Probe Reader');
  record(
    'a saved name is in the heading and the header menu at once',
    named.heading === 'Probe Reader' && named.header === 'Probe Reader',
    JSON.stringify(named),
  );
  await context.close();
}

async function probeAppearance(browser) {
  const { context, page, errors } = await open(browser, BASE);
  await page.goto(`${BASE}/profile?tab=appearance`, { waitUntil: 'load' });
  await page.waitForTimeout(900);
  const on = (scope) =>
    page.evaluate(
      (selector) =>
        [...document.querySelectorAll(`${selector} .swatch.on`)].map((swatch) => swatch.textContent.trim()),
      scope,
    );
  const PROFILE = '#panel-appearance';
  await page.locator(`${PROFILE} .swatch`, { hasText: 'Ocean' }).click();
  const applied = await settled(
    () => page.evaluate(() => document.documentElement.dataset.accent ?? ''),
    (value) => value === 'ocean',
  );
  await page.locator('[data-open-settings]').first().click();
  await page.waitForSelector('.prefs-panel');
  const inDrawer = await settled(() => on('.prefs-panel'), (value) => value.join() === 'Ocean');
  record(
    'an accent picked on the profile is applied, and the drawer opens showing it',
    applied === 'ocean' && inDrawer.join() === 'Ocean',
    JSON.stringify({ applied, inDrawer }),
  );

  await page.locator('.prefs-panel .swatch', { hasText: 'Plum' }).click();
  const back = await settled(() => on(PROFILE), (value) => value.join() === 'Plum');
  const names = await page.evaluate(() => {
    const named = [...document.querySelectorAll('[style*="view-transition-name"]')]
      .filter((element) => element.getClientRects().length > 0)
      .map((element) => element.style.viewTransitionName);
    return { total: named.length, distinct: new Set(named).size };
  });
  record(
    'an accent picked in the drawer shows on the profile behind it',
    back.join() === 'Plum',
    JSON.stringify(back),
  );
  record(
    'with both on screen, no transition name is used twice',
    names.total === names.distinct && names.total > 0,
    JSON.stringify(names),
  );
  await page.keyboard.press('Escape');
  await page.locator(`${PROFILE} .segmented[aria-label="Theme"] button`, { hasText: 'Dark' }).click();
  const dark = await settled(
    () => page.evaluate(() => document.documentElement.dataset.theme ?? ''),
    (value) => value === 'dark',
  );
  record('the theme control on the profile changes the theme', dark === 'dark', dark);
  record('nothing failed through the appearance probes', errors.length === 0, errors.join(' | '));
  await context.close();
}

async function probeOlderApi(browser) {
  mode = 'missing';
  historyCleared = false;
  const { context, page, errors } = await open(browser, ALT);
  const response = await page.goto(`${ALT}/profile`, { waitUntil: 'load' });
  await page.waitForTimeout(700);
  const read = () =>
    page.evaluate(() => ({
      stats: document.querySelectorAll('.stats').length,
      reading: document.querySelectorAll('.pcard.reading').length,
      errors: document.querySelectorAll('.empty.is-error').length,
      recent: document.querySelectorAll('.pcard.recent').length,
      searches: [...document.querySelectorAll('[data-search-list] .pill')].map((pill) => pill.textContent.trim()),
      clear: document.querySelectorAll('[data-clear-searches]').length,
      status: document.querySelector('[data-search-status]')?.textContent?.trim() ?? '',
      tabs: document.querySelectorAll('[role="tab"]').length,
    }));
  const older = await read();
  record(
    'against an API without the summary route, the numbers are left out and nothing else is',
    response?.status() === 200 && older.stats === 0 && older.reading === 0 && older.errors === 0 &&
      older.recent === 1 && older.tabs === 4,
    JSON.stringify(older),
  );
  await page.screenshot({ path: `${OUT}/profile-older-api.png` });

  await page.locator('[data-clear-searches]').click();
  const cleared = await settled(read, (value) => value.status !== '');
  record(
    'Clear empties the recent searches and says so',
    older.searches.length === 2 && cleared.searches.length === 0 && cleared.clear === 0 &&
      cleared.status === 'Search history cleared.' && historyCleared,
    JSON.stringify({ before: older.searches, after: cleared }),
  );
  record('nothing failed against the older API', errors.length === 0, errors.join(' | '));
  await context.close();
}

async function probeFailingApi(browser) {
  mode = 'failing';
  for (const [name, viewport] of [
    ['profile-api-down', { width: 1280, height: 900 }],
    ['profile-api-down-phone', { width: 390, height: 844 }],
  ]) {
    const { context, page } = await open(browser, ALT, { viewport });
    const response = await page.goto(`${ALT}/profile`, { waitUntil: 'load' });
    await page.waitForTimeout(700);
    if (viewport.width > 1000) {
      const read = await page.evaluate(() => ({
        error: document.querySelector('#panel-overview .empty.is-error')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
        retry: document.querySelector('#panel-overview .empty.is-error a')?.getAttribute('href'),
        nums: [...document.querySelectorAll('.stat .num')].map((num) => num.textContent.trim()),
        notes: [...document.querySelectorAll('.stat .note')].map((note) => note.textContent.trim()),
        quiet: [...document.querySelectorAll('#panel-overview .quiet')].map((line) => line.textContent.trim()).filter(Boolean),
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      }));
      record(
        'with the API failing, the page still renders and each block says what it could not load',
        response?.status() === 200 && read.error.includes('could not be loaded') && read.retry === '/profile' &&
          read.nums.slice(0, 3).every((num) => num === '-') && read.notes.slice(0, 3).every((note) => note === 'not loaded') &&
          read.quiet.length === 2 && read.overflow === 0,
        JSON.stringify(read),
      );
    }
    await page.screenshot({ path: `${OUT}/${name}.png` });
    await context.close();
  }
  mode = 'missing';
}

// The pictures. Every tab at the desktop and phone widths, the overview at the widths the
// layout changes at, both themes, and each accent on the tab that shows the accent most.
async function shoot(browser) {
  const WIDTHS = { wide: 1440, desktop: 1280, tablet: 900, phone: 390 };
  const overflow = [];
  const shot = async (name, path, { width, theme = null, prefs = null, before = null }) => {
    const { context, page } = await open(browser, BASE, {
      viewport: { width, height: width < 500 ? 844 : 900 },
      theme,
      prefs,
    });
    await page.goto(`${BASE}${path}`, { waitUntil: 'load' });
    await page.waitForTimeout(900);
    if (before) await before(page);
    const extra = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    if (extra > 0) overflow.push(`${name} +${extra}px`);
    await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });
    await context.close();
  };
  for (const [label, width] of Object.entries(WIDTHS)) {
    await shot(`profile-overview-${label}`, '/profile', { width });
  }
  for (const tab of ['interests', 'appearance', 'account']) {
    await shot(`profile-${tab}-desktop`, `/profile?tab=${tab}`, { width: WIDTHS.desktop });
    await shot(`profile-${tab}-phone`, `/profile?tab=${tab}`, { width: WIDTHS.phone });
  }
  await shot('profile-overview-desktop-dark', '/profile', { width: WIDTHS.desktop, theme: 'dark' });
  await shot('profile-overview-phone-dark', '/profile', { width: WIDTHS.phone, theme: 'dark' });
  await shot('profile-appearance-desktop-dark', '/profile?tab=appearance', { width: WIDTHS.desktop, theme: 'dark' });
  for (const accent of ['forest', 'ocean', 'plum']) {
    await shot(`profile-overview-${accent}`, '/profile', { width: WIDTHS.desktop, prefs: { accent } });
  }
  await shot('profile-menu-open', '/profile', {
    width: WIDTHS.desktop,
    before: async (page) => {
      await page.locator('.avatar-menu .avatar').click();
      await page.waitForSelector('.avatar-menu .menu');
    },
  });
  record('no profile shot scrolls sideways', overflow.length === 0, overflow.join(', '));
}

// The shots are of an account with a picture, whatever the local one has chosen: the band,
// the header and the menu are what this page is for. The original choice goes back after.
async function withPicture(browser, run) {
  const { context, page } = await open(browser, BASE);
  await page.goto(`${BASE}/about`, { waitUntil: 'load' });
  const set = (avatar) =>
    page.evaluate(
      (value) =>
        fetch('/api/me', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ avatar: value ?? '' }),
        }).then((response) => response.ok),
      avatar,
    );
  const original = await page.evaluate(async () => (await (await fetch('/api/me')).json()).avatar ?? null);
  try {
    await set('captain');
    await run();
  } finally {
    await set(original);
    await context.close();
  }
}

let browser;
try {
  mkdirSync(OUT, { recursive: true });
  await Promise.all([waitFor(BASE), waitFor(ALT)]);
  browser = await chromium.launch();
  await probeTabs(browser);
  await probeStats(browser);
  await probeAvatar(browser);
  await probeName(browser);
  await probeAppearance(browser);
  await probeOlderApi(browser);
  await probeFailingApi(browser);
  await withPicture(browser, () => shoot(browser));
} catch (error) {
  record('probe run', false, error instanceof Error ? error.message : String(error));
} finally {
  await browser?.close();
  for (const server of servers) server.kill('SIGTERM');
  standin.close();
}

const failures = results.filter(([, ok]) => !ok).length;
console.log(
  failures === 0
    ? `profile-smoke: ${results.length}/${results.length} probes green; shots in .smoke/profile-*.png`
    : `profile-smoke: ${failures} of ${results.length} probes FAILED`,
);
process.exit(failures === 0 ? 0 : 1);
