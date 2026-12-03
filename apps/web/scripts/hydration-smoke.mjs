// Probe the islands that no longer hydrate on load, against the built site. A deferred
// island that never wakes, or wakes and ignores the click that woke it, looks exactly like
// a working page in a screenshot - so each one is pressed here before its code has
// arrived, and the probe waits for it to open anyway. Also covers the save buttons, which
// are plain markup driven by one delegated listener.
//
// Run after `pnpm build`, with the API up (the feed probes need rows):
//   node scripts/hydration-smoke.mjs
// Exits 1 on any FAIL. Companion to visual-smoke.mjs and motion-smoke.mjs.

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('..', import.meta.url));
const PORT = 4392;
const BASE = `http://127.0.0.1:${PORT}`;
const FEED = `${BASE}/?days=90`;
// Long enough that a click made right after the document arrives always lands first.
const CHUNK_DELAY_MS = 1500;

const results = [];
function record(name, ok, note = '') {
  results.push([name, ok, note]);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${note ? ` - ${note}` : ''}`);
}

try {
  await fetch(BASE, { redirect: 'manual' });
  console.error(`hydration-smoke: something already answers on ${BASE} - kill it first (lsof -ti :${PORT})`);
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

const island = (name) => `astro-island[component-url*="${name}"]`;
// Astro drops the ssr attribute from an island once it has hydrated.
const asleep = (page, name) => page.locator(`${island(name)}[ssr]`).count().then((n) => n > 0);

async function freshPage(browser, delayed = []) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  for (const name of delayed) {
    await page.route(`**/_astro/${name}.*.js`, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, CHUNK_DELAY_MS));
      await route.continue();
    });
  }
  return { context, page };
}

async function probeIslandCensus(browser) {
  const { context, page } = await freshPage(browser);
  await page.goto(FEED, { waitUntil: 'domcontentloaded' });
  const census = await page.evaluate(() => {
    const counts = {};
    for (const el of document.querySelectorAll('astro-island')) {
      const directive = el.getAttribute('client') ?? 'load';
      counts[directive] = (counts[directive] ?? 0) + 1;
    }
    return {
      counts,
      saveIslands: document.querySelectorAll('astro-island[component-url*="SaveButton"]').length,
      saveButtons: document.querySelectorAll('button[data-save]').length,
    };
  });
  record(
    'save buttons are markup, not islands',
    census.saveIslands === 0 && census.saveButtons > 0,
    `${census.saveButtons} buttons, ${census.saveIslands} islands`,
  );
  record(
    'at most three islands hydrate on load',
    (census.counts.load ?? 0) <= 3,
    JSON.stringify(census.counts),
  );
  await context.close();
}

async function probeEarlyClick(browser, { name, chunk, press, opened, label }) {
  const { context, page } = await freshPage(browser, [chunk]);
  await page.goto(FEED, { waitUntil: 'domcontentloaded' });
  await page.locator(press).first().click();
  const wasAsleep = await asleep(page, chunk);
  let ok = true;
  try {
    await page.locator(opened).first().waitFor({ state: 'visible', timeout: 8000 });
  } catch {
    ok = false;
  }
  const count = await page.locator(opened).count();
  record(
    name,
    ok && wasAsleep && count === 1,
    `${label} ${ok ? 'opened' : 'never opened'}, island asleep at click: ${wasAsleep}, open panels: ${count}`,
  );
  await context.close();
}

async function probeIdleWake(browser) {
  const { context, page } = await freshPage(browser);
  await page.goto(FEED, { waitUntil: 'load' });
  let woke = true;
  try {
    await page.waitForFunction(
      () =>
        ['SettingsDrawer', 'ShortcutsHelp', 'FilterSidebar'].every(
          (name) => !document.querySelector(`astro-island[component-url*="${name}"][ssr]`),
        ),
      null,
      { timeout: 8000 },
    );
  } catch {
    woke = false;
  }
  record('deferred islands wake on their own when the page is idle', woke);

  // Focus the document body, not the search field, so the key is a shortcut and not text.
  await page.locator('main').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Shift+Slash');
  let sheet = true;
  try {
    await page.locator('.shortcuts-card').waitFor({ state: 'visible', timeout: 3000 });
  } catch {
    sheet = false;
  }
  record('the ? key opens the shortcuts sheet after an idle wake', sheet);
  await context.close();
}

async function probeSettingsFromMenu(browser) {
  const { context, page } = await freshPage(browser, ['AvatarMenu', 'SettingsDrawer']);
  await page.goto(FEED, { waitUntil: 'domcontentloaded' });
  if ((await page.locator('.avatar-menu .avatar').count()) === 0) {
    record('settings open from the account menu', true, 'skipped: signed out, no account menu');
    await context.close();
    return;
  }
  await page.locator('.avatar-menu .avatar').click();
  let ok = true;
  try {
    await page.locator('[role="menu"][aria-label="Account"]').waitFor({ state: 'visible', timeout: 8000 });
    await page.locator('[role="menu"] [data-open-settings]').click();
    await page.locator('.prefs-panel').waitFor({ state: 'visible', timeout: 8000 });
  } catch {
    ok = false;
  }
  record('settings open from the account menu', ok);
  await context.close();
}

async function probeSave(browser) {
  const { context, page } = await freshPage(browser);
  const saves = [];
  page.on('request', (request) => {
    if (/\/api\/papers\/.+\/save$/.test(new URL(request.url()).pathname)) {
      saves.push(request.method());
    }
  });
  await page.goto(FEED, { waitUntil: 'load' });
  const button = page.locator('.feed button[data-save], li.row button[data-save]').first();
  if ((await button.count()) === 0) {
    record('a save button toggles through the proxy', false, 'no rows on the feed - is the API up and seeded?');
    await context.close();
    return;
  }
  const paperId = await button.getAttribute('data-save');
  const before = await button.getAttribute('aria-pressed');
  await button.click();
  const flipped = before === 'true' ? 'false' : 'true';
  let ok = true;
  try {
    await page.waitForFunction(
      ([id, want]) =>
        [...document.querySelectorAll('button[data-save]')]
          .filter((el) => el.dataset.save === id)
          .every((el) => el.getAttribute('aria-pressed') === want && !el.disabled),
      [paperId, flipped],
      { timeout: 5000 },
    );
  } catch {
    ok = false;
  }
  record(
    'a save button toggles through the proxy',
    ok && saves.length === 1,
    `${before} -> ${ok ? flipped : 'unchanged'}, requests: ${saves.join(',') || 'none'}`,
  );

  // The server agrees: a full reload renders the new state.
  await page.reload({ waitUntil: 'load' });
  const afterReload = await page
    .locator('button[data-save]')
    .evaluateAll((els, id) => els.filter((el) => el.dataset.save === id).map((el) => el.getAttribute('aria-pressed')), paperId);
  record('the toggle reached the server', afterReload.length > 0 && afterReload.every((v) => v === flipped), afterReload.join(','));

  // Put it back, so the probe leaves the reading list as it found it.
  await page.evaluate((id) => {
    [...document.querySelectorAll('button[data-save]')].find((el) => el.dataset.save === id)?.click();
  }, paperId);
  await page.waitForFunction(
    ([id, want]) =>
      [...document.querySelectorAll('button[data-save]')]
        .filter((el) => el.dataset.save === id)
        .every((el) => el.getAttribute('aria-pressed') === want && !el.disabled),
    [paperId, before],
    { timeout: 5000 },
  ).catch(() => record('the probe restored the reading list', false));
  await context.close();
}

let browser;
try {
  await waitForServer();
  browser = await chromium.launch();
  await probeIslandCensus(browser);
  await probeEarlyClick(browser, {
    name: 'a press on Filters before its code arrives still opens it, once',
    chunk: 'FilterSidebar',
    press: '[data-open-filters]',
    opened: '[role="dialog"][aria-label="Filter papers"]',
    label: 'filter sidebar',
  });
  await probeEarlyClick(browser, {
    name: 'a press on the account button before its code arrives still opens the menu',
    chunk: 'AvatarMenu',
    press: '.avatar-menu .avatar',
    opened: '[role="menu"][aria-label="Account"]',
    label: 'account menu',
  });
  await probeSettingsFromMenu(browser);
  await probeIdleWake(browser);
  await probeSave(browser);
} catch (error) {
  record('probe run', false, error instanceof Error ? error.message : String(error));
} finally {
  await browser?.close();
  server.kill('SIGTERM');
}

const failures = results.filter(([, ok]) => !ok).length;
console.log(
  failures === 0
    ? `hydration-smoke: ${results.length}/${results.length} probes green`
    : `hydration-smoke: ${failures} of ${results.length} probes FAILED`,
);
process.exit(failures === 0 ? 0 : 1);
