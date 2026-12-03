// Probe the saved views menu against the built site: saving the page in front of the
// reader, opening a view (its filters and its layout), writing changes back, the refusals,
// reordering and deleting. None of it shows in a screenshot of a page at rest, and most of
// it is a conversation with the API that a unit test can only imitate.
//
// Run after `pnpm build`, with the API up (the menu needs an account to keep views in):
//   node scripts/views-smoke.mjs
// Exits 1 on any FAIL. Every view it makes carries the prefix below and is deleted on the
// way out, and the account's synced preferences are left cleared, as layout-smoke leaves
// them. Companion to visual-smoke.mjs, hydration-smoke.mjs and layout-smoke.mjs.

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('..', import.meta.url));
const PORT = 4393;
const BASE = `http://127.0.0.1:${PORT}`;
const PREFIX = 'smoke ';

const results = [];
function record(name, ok, note = '') {
  results.push([name, ok, note]);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${note ? ` - ${note}` : ''}`);
}

try {
  await fetch(BASE, { redirect: 'manual' });
  console.error(`views-smoke: something already answers on ${BASE} - kill it first (lsof -ti :${PORT})`);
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

async function settled(read, done, timeout = 5000) {
  const deadline = Date.now() + timeout;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    value = await read();
  }
  return value;
}

async function listViews() {
  const response = await fetch(`${BASE}/api/me/views`);
  if (!response.ok) throw new Error(`the views route answered ${response.status}; is the API up?`);
  return (await response.json()).items;
}

async function removeSmokeViews() {
  for (const view of await listViews()) {
    if (!view.name.startsWith(PREFIX)) continue;
    await fetch(`${BASE}/api/me/views/${view.id}?revision=${view.revision}`, { method: 'DELETE' });
  }
}

const byName = async (name) => (await listViews()).find((view) => view.name === name) ?? null;

const menu = (page) => page.locator('.views [role="dialog"]');
const trigger = (page) => page.locator('[data-open-views]');
const label = (page) => trigger(page).locator('.trigger-label').innerText();
const status = (page) => menu(page).locator('[role="status"]').innerText();
const search = (page) => page.evaluate(() => window.location.search);
const dataView = (page) => page.evaluate(() => document.documentElement.dataset.view ?? null);

async function openMenu(page) {
  if (!(await menu(page).isVisible())) await trigger(page).click();
  await menu(page).waitFor({ state: 'visible', timeout: 6000 });
}

async function probe(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto(`${BASE}/?topic=rl&days=90`, { waitUntil: 'load' });
  await page.evaluate(() =>
    fetch('/api/me', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prefs: null }),
    }),
  );

  // Pressed as soon as the page has loaded, which is before the island has: the press
  // itself is what wakes it, and it must not be lost on the way.
  await trigger(page).click();
  const opened = await menu(page)
    .waitFor({ state: 'visible', timeout: 6000 })
    .then(() => true)
    .catch(() => false);
  record('the first press opens the menu, hydrated or not', opened);
  record('with no view open the button says only Views', (await label(page)) === 'Views');

  // Save the page in front of us.
  const first = `${PREFIX}radar`;
  // Typed carelessly: the name is stored with its whitespace collapsed.
  await menu(page).locator('input').fill(`  ${PREFIX}   radar  `);
  await menu(page).locator('button[type="submit"]').click();
  const saved = await settled(
    () => byName(first),
    (view) => view !== null,
  );
  const landed = await settled(
    () => search(page),
    (value) => saved !== null && value.includes(`view=${saved.id}`),
  );
  record(
    'saving keeps the filters and moves to the view\'s own address',
    saved !== null &&
      saved.query_string === 'topic=rl&days=90' &&
      saved.layout === null &&
      landed.includes(`view=${saved?.id}`),
    `${JSON.stringify(saved)} at ${landed}`,
  );
  const named = await settled(
    () => label(page),
    (value) => value === `View: ${first}`,
  );
  record('the button names the open view', named === `View: ${first}`, named);

  await openMenu(page);
  const update = menu(page).getByRole('button', { name: /^Update/ });
  record('nothing to write back while the page still matches', await update.isDisabled());

  // A name that is already taken, whatever its case.
  await menu(page).locator('input').fill(first.toUpperCase());
  await menu(page).locator('button[type="submit"]').click();
  const taken = await settled(
    () => status(page),
    (value) => value !== '',
  );
  record('a taken name is refused in words', /already have a view/.test(taken), taken);
  await page.keyboard.press('Escape');
  const focused = await page.evaluate(() => document.activeElement?.hasAttribute('data-open-views'));
  record('Escape closes the menu and hands focus back to its button', focused === true && !(await menu(page).isVisible()));

  // Change the arrangement and a filter; the view pointer must survive both.
  await page.locator('[data-set-view="cards"]').click();
  await settled(
    () => dataView(page),
    (value) => value === 'cards',
  );
  await page.locator('.kind-quick .kt', { hasText: 'NLP' }).click();
  const kept = await settled(
    () => search(page),
    (value) => value.includes('topic=nlp'),
  );
  record(
    'a filter changed from inside a view stays inside it',
    kept.includes(`view=${saved?.id}`) && kept.includes('topic=nlp'),
    kept,
  );
  await openMenu(page);
  record('the changed page can be written back', await update.isEnabled());
  await update.click();
  await settled(
    () => status(page),
    (value) => value === 'Updated.',
  );
  const updated = await byName(first);
  record(
    'updating stores the filters and the layout as they are now',
    updated?.layout?.view === 'cards' &&
      updated.query_string.includes('topic=nlp') &&
      updated.revision === 2 &&
      (await update.isDisabled()),
    JSON.stringify(updated),
  );

  // Someone else edits the view; this menu still holds revision 2.
  const elsewhere = `${PREFIX}renamed elsewhere`;
  await fetch(`${BASE}/api/me/views/${updated.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ revision: updated.revision, name: elsewhere }),
  });
  await menu(page).getByRole('button', { name: 'Rename', exact: true }).click();
  const mine = `${PREFIX}mine`;
  await menu(page).locator('input').fill(mine);
  await menu(page).locator('button[type="submit"]').click();
  const stale = await settled(
    () => status(page),
    (value) => value !== '',
  );
  const shown = await menu(page).locator('.row.current .name').innerText();
  record(
    'an edit against an old copy is refused and the menu takes the newer one',
    /changed somewhere else/.test(stale) && shown === elsewhere && (await byName(mine)) === null,
    `${stale} / showing ${shown}`,
  );
  await menu(page).locator('button[type="submit"]').click();
  const renamed = await settled(
    () => byName(mine),
    (view) => view !== null,
  );
  const relabelled = await settled(
    () => label(page),
    (value) => value === `View: ${mine}`,
  );
  record('trying again goes through', renamed !== null && relabelled === `View: ${mine}`, relabelled);

  // A second view with a different layout, made out of band, then opened from the menu.
  const second = `${PREFIX}table`;
  const made = await fetch(`${BASE}/api/me/views`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: second, query_string: 'revised=1&days=90', layout: { view: 'table' } }),
  }).then((response) => response.json());
  await page.reload({ waitUntil: 'load' });
  await openMenu(page);
  await menu(page).locator('a.item', { hasText: second }).click();
  const arrived = await settled(
    async () => ({ search: await search(page), view: await dataView(page) }),
    (value) => value.search.includes(`view=${made.id}`) && value.view === 'table',
  );
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('rs-prefs') ?? 'null'));
  record(
    'opening a view brings its filters and its layout together',
    arrived.search === `?revised=1&days=90&view=${made.id}` &&
      arrived.view === 'table' &&
      stored?.view === 'table',
    JSON.stringify(arrived),
  );

  // Reorder: the open view is second; move it up.
  await openMenu(page);
  await menu(page).getByRole('button', { name: `Move ${second} up` }).click();
  const order = await settled(
    async () => (await listViews()).filter((view) => view.name.startsWith(PREFIX)).map((view) => view.name),
    (names) => names[0] === second,
  );
  const before = (await listViews()).find((view) => view.name === second)?.position ?? 0;
  const numbered = await settled(
    () => menu(page).locator('.row.current .position').innerText(),
    (value) => value === String(before),
  );
  record(
    'moving a view up renumbers the list',
    order.indexOf(second) < order.indexOf(mine) && numbered === String(before),
    `${order.join(', ')} / open view shows ${numbered}`,
  );

  // Delete asks first.
  await menu(page).getByRole('button', { name: 'Delete', exact: true }).click();
  const asked = await menu(page).locator('.confirm').innerText();
  await menu(page).locator('.confirm .danger').click();
  const gone = await settled(
    () => byName(second),
    (view) => view === null,
  );
  const after = await settled(
    async () => ({ search: await search(page), label: await label(page) }),
    (value) => !value.search.includes('view=') && value.label === 'Views',
  );
  record(
    'deleting asks, then leaves the same filters under no name',
    asked.includes(second) && gone === null && after.search === '?revised=1&days=90' && after.label === 'Views',
    `${JSON.stringify(after)}`,
  );

  // A view the account no longer has is just a set of filters.
  await page.goto(`${BASE}/?days=90&view=${made.id}`, { waitUntil: 'load' });
  record('an address naming a deleted view opens as plain filters', (await label(page)) === 'Views');

  record('no script errors along the way', errors.length === 0, errors.join(' | '));

  await page.evaluate(() =>
    fetch('/api/me', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prefs: null }),
    }),
  );
  await context.close();
}

let browser;
try {
  await waitForServer();
  await removeSmokeViews();
  browser = await chromium.launch();
  await probe(browser);
} catch (error) {
  record('probe run', false, error instanceof Error ? error.message : String(error));
} finally {
  await browser?.close();
  await removeSmokeViews().catch(() => undefined);
  server.kill('SIGTERM');
}

const failures = results.filter(([, ok]) => !ok).length;
console.log(
  failures === 0
    ? `views-smoke: ${results.length}/${results.length} probes green`
    : `views-smoke: ${failures} of ${results.length} probes FAILED`,
);
process.exit(failures === 0 ? 0 : 1);
