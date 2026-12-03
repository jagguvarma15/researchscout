// Probe the layout preferences against the built site: the controls that are plain markup,
// the presets in the settings drawer, and the round trip through the account - a choice
// made in one browser must be what a second browser paints first. None of this shows in a
// screenshot of a page at rest.
//
// Run after `pnpm build`, with the API up (the feed needs rows, the sync needs an account):
//   node scripts/layout-smoke.mjs
// Exits 1 on any FAIL. Leaves the account's synced preferences cleared, as a fresh
// account has them. Companion to visual-smoke.mjs and hydration-smoke.mjs.

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('..', import.meta.url));
const PORT = 4394;
const BASE = `http://127.0.0.1:${PORT}`;
const FEED = `${BASE}/?days=90`;

const results = [];
function record(name, ok, note = '') {
  results.push([name, ok, note]);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${note ? ` - ${note}` : ''}`);
}

try {
  await fetch(BASE, { redirect: 'manual' });
  console.error(`layout-smoke: something already answers on ${BASE} - kill it first (lsof -ti :${PORT})`);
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
    // The proxy refuses a mutating request from any origin but this one.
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

const attrs = (page) =>
  page.evaluate(() => {
    const data = document.documentElement.dataset;
    return { view: data.view ?? null, width: data.width ?? null, rail: data.rail ?? null };
  });

const pressedView = (page) =>
  page.evaluate(
    () => document.querySelector('[data-set-view][aria-pressed="true"]')?.dataset.setView ?? null,
  );

// A press changes the layout inside a view transition, and the browser runs that callback
// on a later frame. Poll for the outcome instead of reading on the same tick as the click.
async function settled(read, done, timeout = 4000) {
  const deadline = Date.now() + timeout;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    value = await read();
  }
  return value;
}

const localEnvelope = (page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('rs-prefs') ?? 'null'));

async function clearAccountPrefs(page) {
  await page.evaluate(() =>
    fetch('/api/me', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prefs: null }),
    }),
  );
}

async function probeControls(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.goto(FEED, { waitUntil: 'load' });
  await clearAccountPrefs(page);

  const columns = () =>
    page.evaluate(() => {
      const list = document.querySelector('ul[data-views]');
      const row = list?.querySelector('li.row');
      return {
        list: list ? getComputedStyle(list).display : null,
        row: row ? getComputedStyle(row).display : null,
        abstract: row ? getComputedStyle(row.querySelector('.abstract')).display : null,
      };
    });

  await page.locator('[data-set-view="cards"]').click();
  const cards = await settled(columns, (value) => value.list === 'grid');
  record(
    'the Cards button arranges the feed as a grid of cards',
    (await attrs(page)).view === 'cards' && cards.list === 'grid' && (await pressedView(page)) === 'cards',
    JSON.stringify(cards),
  );

  await page.locator('[data-set-view="table"]').click();
  const table = await settled(columns, (value) => value.row === 'grid');
  const head = await page.locator('.table-head').first().isVisible();
  record(
    'the Table button makes one-line rows under a column header',
    table.row === 'grid' && table.abstract === 'none' && head && (await pressedView(page)) === 'table',
    `${JSON.stringify(table)}, header visible: ${head}`,
  );

  // Every title on one line, and the save column lined up down the table.
  const geometry = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('ul[data-views] li.row')].slice(0, 12);
    const lefts = new Set(
      rows.map((row) => Math.round(row.querySelector('button[data-save]')?.getBoundingClientRect().left ?? -1)),
    );
    const heights = rows.map((row) => Math.round(row.getBoundingClientRect().height));
    return { saveColumns: lefts.size, tallest: Math.max(...heights), rows: rows.length };
  });
  record(
    'table rows are single-line and their columns align',
    geometry.rows > 0 && geometry.saveColumns === 1 && geometry.tallest < 56,
    JSON.stringify(geometry),
  );

  // The choice survives a soft navigation, where the router rewrites <html>.
  await page.locator('nav.rail a[href="/about"]').click();
  await page.waitForURL(/\/about$/);
  const afterNav = (await attrs(page)).view;
  await page.goBack();
  await page.waitForURL(/days=90/);
  await page.waitForTimeout(300);
  record(
    'the view survives a soft navigation and its button is still pressed',
    afterNav === 'table' && (await pressedView(page)) === 'table',
    `attribute after navigation: ${afterNav}`,
  );

  await page.locator('[data-set-view="list"]').click();
  record(
    'the List button clears the view',
    (await settled(() => attrs(page), (value) => value.view === null)).view === null,
  );

  // The rail: its button, then the key.
  const railWidth = () =>
    page.evaluate(() => Math.round(document.querySelector('nav.rail').getBoundingClientRect().width));
  const open = await railWidth();
  await page.locator('[data-toggle-rail]').click();
  const collapsed = await settled(railWidth, (value) => value < open / 2);
  const named = await page.evaluate(() =>
    [...document.querySelectorAll('nav.rail a')].every((link) => (link.textContent ?? '').trim().length > 0),
  );
  record(
    'the collapse button shrinks the rail to icons that keep their names',
    (await attrs(page)).rail === 'collapsed' && collapsed < open / 2 && named,
    `${open}px -> ${collapsed}px`,
  );
  await page.locator('main').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('BracketLeft');
  const reopened = await settled(railWidth, (value) => value === open);
  record('the [ key expands it again', (await attrs(page)).rail === null && reopened === open);

  // A preset from the settings drawer sets all of it at once.
  await page.locator('nav.rail [data-open-settings]').click();
  await page.locator('.prefs-panel').waitFor({ state: 'visible', timeout: 8000 });
  const presetLabel = async () => (await page.locator('.active-preset').textContent())?.trim();
  await page.locator('.preset', { hasText: 'Focus' }).click();
  const label = await settled(presetLabel, (value) => value === 'Focus');
  const focus = await attrs(page);
  record(
    'the Focus preset sets cards, the focused width and the icon rail together',
    focus.view === 'cards' && focus.width === 'focused' && focus.rail === 'collapsed' && label === 'Focus',
    `${JSON.stringify(focus)}, label: ${label}`,
  );
  await page.locator('.prefs-panel .segmented[aria-label="Side rail"] button', { hasText: 'Open' }).click();
  const custom = await settled(presetLabel, (value) => value === 'Custom');
  record('changing one value by hand reads as Custom', custom === 'Custom', `label: ${custom}`);

  // The change reaches the account: wait out the debounce, then ask the API until it holds
  // the very envelope this browser last wrote.
  const local = await localEnvelope(page);
  const stored = await settled(
    () => page.evaluate(() => fetch('/api/me').then((r) => r.json()).then((me) => me.prefs)),
    (value) => value?.at === local?.at,
    6000,
  );
  record(
    'the choice is sent to the account',
    stored?.at === local?.at &&
      stored?.view === 'cards' &&
      stored?.width === 'focused' &&
      !('rail' in (stored ?? {})),
    `account ${JSON.stringify(stored)}, browser ${JSON.stringify(local)}`,
  );
  await context.close();
  return stored;
}

async function probeSecondDevice(browser, expected) {
  // A browser that has never seen the site: no stored preferences at all.
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  // Read the attributes the instant the pre-paint script has run, before anything else.
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      window.__firstView = document.documentElement.dataset.view ?? null;
      window.__firstWidth = document.documentElement.dataset.width ?? null;
    });
  });
  await page.goto(FEED, { waitUntil: 'load' });
  const first = await page.evaluate(() => ({ view: window.__firstView, width: window.__firstWidth }));
  record(
    'a second browser paints the synced layout first, with nothing stored locally',
    first.view === expected?.view && first.width === expected?.width,
    JSON.stringify(first),
  );
  await clearAccountPrefs(page);
  await context.close();
}

let browser;
try {
  await waitForServer();
  browser = await chromium.launch();
  const stored = await probeControls(browser);
  await probeSecondDevice(browser, stored);
} catch (error) {
  record('probe run', false, error instanceof Error ? error.message : String(error));
} finally {
  await browser?.close();
  server.kill('SIGTERM');
}

const failures = results.filter(([, ok]) => !ok).length;
console.log(
  failures === 0
    ? `layout-smoke: ${results.length}/${results.length} probes green`
    : `layout-smoke: ${failures} of ${results.length} probes FAILED`,
);
process.exit(failures === 0 ? 0 : 1);
