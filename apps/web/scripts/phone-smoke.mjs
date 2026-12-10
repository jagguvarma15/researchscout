// Probe the phone experience against the built site: the bottom bar, the short rows, and
// the paper sheet a press on a row raises - how it opens, every way it closes, and what Back,
// Forward and a reload do with it. All of it is behaviour, so none shows in a screenshot.
//
// Run after `pnpm build`, with the API up:
//   node scripts/phone-smoke.mjs
// Exits 1 on any FAIL. Reads only: nothing is saved, and beacons are answered by the probe.

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('..', import.meta.url));
const PORT = 4391;
const BASE = `http://127.0.0.1:${PORT}`;
const PHONE = { width: 390, height: 844 };

const results = [];
function record(name, ok, note = '') {
  results.push([name, ok, note]);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${note ? ` - ${note}` : ''}`);
}

try {
  await fetch(BASE, { redirect: 'manual' });
  console.error(`phone-smoke: something already answers on ${BASE} - kill it first (lsof -ti :${PORT})`);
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

async function settled(read, done, timeout = 4000) {
  const deadline = Date.now() + timeout;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    value = await read();
  }
  return value;
}

/** A phone: touch, a narrow window, past first run, and nothing it logs reaching the API. */
async function phone(browser, viewport = PHONE) {
  const context = await browser.newContext({ viewport, hasTouch: true, isMobile: viewport.width < 700 });
  await context.addCookies([{ name: 'rs-setup', value: 'done', domain: '127.0.0.1', path: '/' }]);
  await context.addInitScript(() => {
    navigator.sendBeacon = () => false;
  });
  await context.route('**/api/events', (route) => route.fulfill({ status: 204, body: '' }));
  await context.route('**/api/me', (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
      : route.continue(),
  );
  const page = await context.newPage();
  return { context, page };
}

async function open(page, path) {
  await page.goto(`${BASE}${path}`, { waitUntil: 'load' });
  // The sheet's code is fetched after load, where there is a list and no pane beside it.
  await page
    .waitForFunction(
      () => performance.getEntriesByType('resource').some((entry) => entry.name.includes('sheet-controller')),
      null,
      { timeout: 8000 },
    )
    .catch(() => {});
  await page.waitForTimeout(400);
  // Counted from here on: a swap means the router replaced the page.
  await page.evaluate(() => {
    window.__swaps = 0;
    document.addEventListener('astro:after-swap', () => {
      window.__swaps += 1;
    });
  });
}

const sheet = (page) =>
  page.evaluate(() => {
    const container = document.querySelector('[data-sheet-root]');
    const panel = document.querySelector('[data-sheet-panel]');
    const header = document.querySelector('.site-header');
    return {
      up: container?.classList.contains('open') ?? false,
      hidden: container ? container.hidden : true,
      paper: document.querySelector('[data-sheet-body] [data-preview-of]')?.getAttribute('data-preview-of') ?? null,
      label: panel?.getAttribute('aria-label') ?? null,
      hash: decodeURIComponent(location.hash),
      path: location.pathname,
      swaps: window.__swaps ?? null,
      scrollY: Math.round(scrollY),
      locked: document.documentElement.style.overflow === 'hidden',
      headerTop: header ? Math.round(header.getBoundingClientRect().top) : null,
      panelTop: panel ? Math.round(panel.getBoundingClientRect().top) : null,
      focusIn: panel ? panel.contains(document.activeElement) : false,
    };
  });

const rowTitle = (page, index) => page.locator('ul[data-views] li.row a.title').nth(index);
// A tap on a row that is on nothing but the row: the line of who wrote it, which is plain
// text. (A tap aimed at a row's corner is no test of anything - a touch has a width, and
// the browser gives one that straddles two rows to whichever it likes.)
const rowTap = (page, index) =>
  page.locator('ul[data-views] li.row').nth(index).locator('.authors').tap();
const rowId = (page, index) =>
  page.locator('ul[data-views] li.row').nth(index).getAttribute('data-paper-id');

async function probeBar(browser) {
  const { context, page } = await phone(browser);
  await open(page, '/');
  const bar = await page.evaluate(() => {
    const nav = document.querySelector('.bottom-nav');
    const box = nav.getBoundingClientRect();
    const items = [...nav.querySelectorAll('a, button')];
    return {
      shown: getComputedStyle(nav).display !== 'none',
      bottom: Math.round(innerHeight - box.bottom),
      labels: items.map((item) => item.textContent.trim()),
      heights: items.map((item) => Math.round(item.getBoundingClientRect().height)),
      widths: items.map((item) => Math.round(item.getBoundingClientRect().width)),
      current: nav.querySelector('[aria-current="page"]')?.textContent.trim() ?? null,
      menu: getComputedStyle(document.querySelector('.site-nav .rail-trigger')).display,
      overflow: document.documentElement.scrollWidth - innerWidth,
    };
  });
  record(
    'a phone has a bottom bar: Feed, For you, Scout, Reading list, More, each a thumb wide',
    bar.shown &&
      bar.bottom === 0 &&
      bar.labels.join('|') === 'Feed|For you|Scout|Reading list|More' &&
      bar.heights.every((height) => height >= 48) &&
      bar.widths.every((width) => width >= 60) &&
      bar.overflow === 0,
    JSON.stringify(bar),
  );
  record(
    'the bar marks where the reader is, and replaces the header menu button',
    bar.current === 'Feed' && bar.menu === 'none',
    JSON.stringify({ current: bar.current, menu: bar.menu }),
  );

  // The end of the page is above the bar, not under it.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(300);
  const end = await page.evaluate(() => {
    const links = document.querySelector('.footer-links').getBoundingClientRect();
    const nav = document.querySelector('.bottom-nav').getBoundingClientRect();
    return { footerBottom: Math.round(links.bottom), barTop: Math.round(nav.top) };
  });
  record('the last thing on the page clears the bar', end.footerBottom <= end.barTop, JSON.stringify(end));

  await page.evaluate(() => window.scrollTo(0, 400));
  await page.waitForTimeout(300);
  // The search field's own panel. (The bar's Scout button opens Scout's sheet, which
  // scout-smoke.mjs covers.)
  await page.locator('.site-header input[role="combobox"]').tap();
  const scout = await settled(
    () =>
      page.evaluate(() => ({
        panel: Boolean(document.querySelector('#omnibox-panel')),
        focused: document.activeElement?.getAttribute('role') === 'combobox',
        headerTop: Math.round(document.querySelector('.site-header').getBoundingClientRect().top),
        panelBottom: Math.round(document.querySelector('#omnibox-panel')?.getBoundingClientRect().bottom ?? 0),
        barTop: Math.round(document.querySelector('.bottom-nav').getBoundingClientRect().top),
      })),
    (value) => value.panel,
  );
  record(
    'the search field opens its panel with the field still on screen and the panel clear of the bar',
    scout.panel && scout.focused && scout.headerTop === 0 && scout.panelBottom <= scout.barTop,
    JSON.stringify(scout),
  );
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  await page.locator('.bottom-nav [data-open-rail]').tap();
  const drawer = await settled(
    () =>
      page.evaluate(() => {
        const panel = document.querySelector('.rail');
        const box = panel?.getBoundingClientRect();
        return { right: box ? Math.round(box.right) : null, links: panel?.querySelectorAll('a').length ?? 0 };
      }),
    (value) => value.right !== null && value.right <= innerWidthOf(PHONE) && value.right > 0,
  );
  record('More opens the drawer with everything else', drawer.links >= 8 && drawer.right === PHONE.width, JSON.stringify(drawer));
  await page.keyboard.press('Escape');

  await page.locator('.bottom-nav a[href="/saved"]').tap();
  await page.waitForURL('**/saved');
  await page.waitForTimeout(500);
  const moved = await page.evaluate(() => document.querySelector('.bottom-nav [aria-current="page"]')?.textContent.trim());
  record('a tap on a place in the bar goes there and the mark follows', moved === 'Reading list', String(moved));
  await context.close();

  const wide = await phone(browser, { width: 1280, height: 800 });
  await open(wide.page, '/');
  const desktop = await wide.page.evaluate(() => ({
    bar: getComputedStyle(document.querySelector('.bottom-nav')).display,
    pad: getComputedStyle(document.body).paddingBottom,
    fetched: performance
      .getEntriesByType('resource')
      .filter((entry) => /sheet-controller|paper-sheet/.test(entry.name)).length,
  }));
  record(
    'a wide window with its pane showing has no bar, no room reserved for one, and does not load the sheet',
    desktop.bar === 'none' && desktop.pad === '0px' && desktop.fetched === 0,
    JSON.stringify(desktop),
  );
  await wide.context.close();
}

function innerWidthOf(viewport) {
  return viewport.width;
}

async function probeRows(browser) {
  const { context, page } = await phone(browser);
  await open(page, '/');
  const rows = await page.evaluate(() => {
    const list = [...document.querySelectorAll('ul[data-views] li.row')].slice(0, 8);
    return {
      count: list.length,
      abstracts: list.filter((row) => getComputedStyle(row.querySelector('.abstract')).display !== 'none').length,
      reads: list.filter((row) => row.querySelector('.quick') && getComputedStyle(row.querySelector('.quick')).display !== 'none').length,
      metaLines: Math.max(...list.map((row) => Math.round(row.querySelector('.meta').getBoundingClientRect().height))),
      tagLines: Math.max(...list.map((row) => Math.round(row.querySelector('.tags').getBoundingClientRect().height))),
      tallest: Math.max(...list.map((row) => Math.round(row.getBoundingClientRect().height))),
      spill: list.filter((row) => {
        const edge = row.getBoundingClientRect().right;
        return [...row.querySelectorAll('.tags > *')].some((child) => child.getBoundingClientRect().right > edge + 1);
      }).length,
      overflow: document.documentElement.scrollWidth - innerWidth,
    };
  });
  record(
    'rows are short: a title, one line of who, one unwrapped line of chips, nothing spilling',
    rows.count > 0 && rows.abstracts === 0 && rows.reads === 0 && rows.metaLines <= 22 && rows.tagLines <= 34 && rows.spill === 0 && rows.overflow === 0,
    JSON.stringify(rows),
  );
  await context.close();

  const cards = await phone(browser);
  await cards.context.addInitScript(() => localStorage.setItem('rs-prefs', JSON.stringify({ v: 2, view: 'cards' })));
  await open(cards.page, '/');
  const kept = await cards.page.evaluate(() => {
    const first = document.querySelector('ul[data-views] li.row .abstract');
    return first ? getComputedStyle(first).display : null;
  });
  record('cards keep their abstracts: that view was chosen for them', kept !== null && kept !== 'none', String(kept));
  await cards.context.close();
}

// A finger, not a pointer. Chrome on a touch screen gives a tap to the nearest thing that
// reacts to one, measured from the whole patch of glass the finger covered; a row whose
// plain parts did not count would lose every such tap to the name above the byline or a
// chip below it. The touch here is as wide as a thumb and centred on the byline.
async function probeFinger(browser) {
  const { context, page } = await phone(browser);
  await open(page, '/');
  const cdp = await context.newCDPSession(page);
  const finger = async (x, y) => {
    const point = { x: Math.round(x), y: Math.round(y), radiusX: 20, radiusY: 20, force: 1 };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const seen = [];
  for (const index of [0, 1, 2]) {
    const row = page.locator('ul[data-views] li.row').nth(index);
    const id = await row.getAttribute('data-paper-id');
    // Into the middle of the screen first. How tall a row is depends on the day's papers,
    // and a third row that ends under the bottom bar puts the finger on the bar instead.
    await row.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(150);
    const box = await row.locator('.authors').boundingBox();
    await finger(box.x + Math.min(box.width / 2, 100), box.y + box.height / 2);
    const up = await settled(() => sheet(page), (value) => value.up && value.paper === id, 3000);
    seen.push({ id, up: up.up, paper: up.paper, path: up.path });
    if (up.up) {
      await page.goBack();
      await settled(() => sheet(page), (value) => !value.up);
      await page.waitForTimeout(350);
    } else if (up.path !== '/') {
      await open(page, '/');
    }
  }
  record(
    'a thumb on a row\'s byline raises that row\'s sheet: not the name above it, not a chip below',
    seen.every((entry) => entry.up && entry.paper === entry.id && entry.path === '/'),
    JSON.stringify(seen),
  );
  await rowTitle(page, 1).evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(150);
  const title = await rowTitle(page, 1).boundingBox();
  const named = await rowId(page, 1);
  await finger(title.x + Math.min(title.width / 2, 100), title.y + title.height / 2);
  await page.waitForURL(`**/papers/${named}`, { timeout: 8000 }).catch(() => {});
  record('a thumb on the name opens the paper\'s page', new URL(page.url()).pathname === `/papers/${named}`, page.url());
  await context.close();
}

async function probeSheet(browser) {
  const { context, page } = await phone(browser);
  await open(page, '/');
  await page.evaluate(() => window.scrollTo(0, 300));
  await page.waitForTimeout(400);
  const id = await rowId(page, 3);
  await rowTap(page, 3);
  const up = await settled(() => sheet(page), (value) => value.paper !== null);
  record(
    'a tap on a row raises that paper in a sheet without leaving or reloading the list',
    up.up && up.paper === id && up.path === '/' && up.swaps === 0 && up.scrollY === 300 && up.hash === `#paper=${id}`,
    JSON.stringify(up),
  );
  record(
    'the sheet is a named dialog holding the focus, the page is held still, the header stays in sight above it',
    Boolean(up.label) && up.label !== 'Paper' && up.focusIn && up.locked && up.headerTop === 0 && up.panelTop >= 60,
    JSON.stringify({ label: up.label, focusIn: up.focusIn, locked: up.locked, headerTop: up.headerTop, panelTop: up.panelTop }),
  );
  const parts = await page.evaluate(() => {
    const body = document.querySelector('[data-sheet-body]');
    const buttons = [...body.querySelectorAll('.pv-actions .btn, .pv-actions button')];
    return {
      actions: buttons.map((button) => button.textContent.trim()),
      heights: buttons.map((button) => Math.round(button.getBoundingClientRect().height)),
      abstract: (body.querySelector('.pv-abstract')?.textContent ?? '').length > 80,
      close: Math.round(document.querySelector('[data-sheet-close]').getBoundingClientRect().width),
      overflow: document.documentElement.scrollWidth - innerWidth,
    };
  });
  record(
    'it has the abstract and the actions the row gave up, each finger-sized',
    parts.abstract &&
      parts.actions.includes('Open full page') &&
      parts.actions.some((label) => label.startsWith('Save') || label.startsWith('Saved')) &&
      parts.heights.every((height) => height >= 40) &&
      parts.close >= 36 &&
      parts.overflow === 0,
    JSON.stringify(parts),
  );

  await page.goBack();
  const back = await settled(() => sheet(page), (value) => !value.up);
  record(
    'Back closes it: same page, same place, nothing refetched',
    !back.up && back.hash === '' && back.swaps === 0 && back.scrollY === 300 && !back.locked,
    JSON.stringify(back),
  );
  await page.goForward();
  const forward = await settled(() => sheet(page), (value) => value.paper !== null);
  record('Forward raises it again', forward.up && forward.paper === id && forward.swaps === 0, JSON.stringify(forward));

  await page.locator('[data-sheet-close]').tap();
  const closed = await settled(() => sheet(page), (value) => !value.up && value.hash === '');
  record(
    'the Close button closes it and takes its entry out of the way',
    !closed.up && closed.hash === '' && closed.swaps === 0 && !closed.locked,
    JSON.stringify(closed),
  );

  await rowTap(page, 1);
  await settled(() => sheet(page), (value) => value.paper !== null);
  await page.touchscreen.tap(195, 30);
  const outside = await settled(() => sheet(page), (value) => !value.up);
  record('a tap outside closes it', !outside.up, JSON.stringify({ up: outside.up, hash: outside.hash }));

  await rowTap(page, 1);
  await settled(() => sheet(page), (value) => value.paper !== null);
  await page.waitForTimeout(350);
  const grip = await page.locator('[data-sheet-grip]').boundingBox();
  const x = grip.x + grip.width / 2;
  const y = grip.y + 10;
  // Paced like a finger: the sheet reads a fast short pull as a flick, which also closes.
  const drag = async (distance) => {
    await page.evaluate(
      async ([px, py, dy]) => {
        const target = document.querySelector('[data-sheet-grip]');
        const fire = (type, cy) =>
          target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, clientX: px, clientY: cy }));
        const pause = () => new Promise((resolve) => setTimeout(resolve, 60));
        fire('pointerdown', py);
        for (let step = 1; step <= 6; step += 1) {
          await pause();
          fire('pointermove', py + (dy * step) / 6);
        }
        await pause();
        fire('pointerup', py + dy);
      },
      [x, y, distance],
    );
  };
  await drag(30);
  await page.waitForTimeout(400);
  const nudged = await sheet(page);
  await drag(220);
  const dragged = await settled(() => sheet(page), (value) => !value.up);
  record(
    'a short pull settles back and a long one lets go',
    nudged.up && !dragged.up && dragged.hash === '',
    JSON.stringify({ afterShort: nudged.up, afterLong: dragged.up }),
  );

  const second = await rowId(page, 2);
  await rowTap(page, 2);
  await settled(() => sheet(page), (value) => value.paper !== null);
  await page.reload({ waitUntil: 'load' });
  const reloaded = await settled(() => sheet(page), (value) => value.paper !== null, 8000);
  record('a reload comes back to the sheet', reloaded.up && reloaded.paper === second, JSON.stringify({ up: reloaded.up, paper: reloaded.paper }));

  await page.locator('[data-sheet-body] a.btn-primary').tap();
  await page.waitForURL(`**/papers/${second}`);
  await page.waitForTimeout(600);
  const onPage = await page.evaluate(() => ({
    locked: document.documentElement.style.overflow === 'hidden',
    sheet: Boolean(document.querySelector('[data-sheet-root].open')),
    h1: document.querySelectorAll('h1').length,
  }));
  await page.goBack();
  const returned = await settled(() => sheet(page), (value) => value.paper !== null, 8000);
  record(
    'Open full page goes to the paper, and Back returns to the list with the sheet up',
    !onPage.locked && !onPage.sheet && onPage.h1 === 1 && returned.up && returned.paper === second && returned.path === '/',
    JSON.stringify({ onPage, returned: { up: returned.up, paper: returned.paper } }),
  );
  await page.keyboard.press('Escape');
  const escaped = await settled(() => sheet(page), (value) => !value.up);
  record('Escape closes it', !escaped.up && !escaped.locked, JSON.stringify({ up: escaped.up }));

  // The name is not the row: it is the link to the paper's page, on a phone as anywhere.
  const named = await rowId(page, 0);
  await rowTitle(page, 0).tap();
  await page.waitForURL(`**/papers/${named}`, { timeout: 8000 }).catch(() => {});
  const landed = await page.evaluate(() => ({
    path: decodeURIComponent(location.pathname),
    sheet: Boolean(document.querySelector('[data-sheet-root].open')),
  }));
  record(
    'a tap on a paper\'s name opens its page, not the sheet',
    landed.path === `/papers/${named}` && !landed.sheet,
    JSON.stringify(landed),
  );
  await context.close();
}

async function probeOtherLists(browser) {
  for (const [name, path] of [
    ['search', '/search?q=attention'],
    ['For You', '/for-you'],
  ]) {
    const { context, page } = await phone(browser);
    await open(page, path);
    if ((await page.locator('ul[data-views] li.row').count()) === 0) {
      record(`the sheet works on ${name}`, false, 'no rows on the page');
      await context.close();
      continue;
    }
    const id = await rowId(page, 0);
    await rowTap(page, 0);
    const up = await settled(() => sheet(page), (value) => value.paper !== null);
    const fit = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    record(`the sheet works on ${name}`, up.up && up.paper === id && up.swaps === 0 && fit === 0, JSON.stringify({ up: up.up, paper: up.paper, fit }));
    await context.close();
  }

  const { context, page } = await phone(browser);
  await open(page, '/saved');
  if ((await page.locator('ul[data-views] li.row').count()) === 0) {
    console.log('note: nothing in the reading list - its sheet probe is skipped');
    await context.close();
    return;
  }
  await rowTap(page, 0);
  await settled(() => sheet(page), (value) => value.paper !== null);
  const library = await settled(
    () =>
      page.evaluate(() => {
        const body = document.querySelector('[data-sheet-body]');
        const status = body?.querySelectorAll('[data-set-status]') ?? [];
        return {
          buttons: status.length,
          pressed: [...status].filter((button) => button.getAttribute('aria-pressed') === 'true').length,
          height: status[0] ? Math.round(status[0].getBoundingClientRect().height) : 0,
        };
      }),
    (value) => value.buttons > 0,
  );
  record(
    'on the reading list the sheet carries the paper status, as the preview pane does',
    library.buttons === 3 && library.pressed === 1 && library.height >= 32,
    JSON.stringify(library),
  );
  await context.close();
}

let browser;
try {
  await waitForServer();
  browser = await chromium.launch();
  await probeBar(browser);
  await probeRows(browser);
  await probeSheet(browser);
  await probeFinger(browser);
  await probeOtherLists(browser);
} catch (error) {
  record('probe run', false, error instanceof Error ? error.message : String(error));
} finally {
  await browser?.close();
  server.kill('SIGTERM');
}

const failures = results.filter(([, ok]) => !ok).length;
console.log(
  failures === 0
    ? `phone-smoke: ${results.length}/${results.length} probes green`
    : `phone-smoke: ${failures} of ${results.length} probes FAILED`,
);
process.exit(failures === 0 ? 0 : 1);
