// Probe the layout preferences against the built site: the controls that are plain markup,
// the presets in the settings drawer, the round trip through the account - a choice made
// in one browser must be what a second browser paints first - and the preview pane: on by
// default, selecting, the keyboard, the address, turning it off and it staying off, and
// titles staying links where there is no pane. None of this shows in a screenshot of a
// page at rest.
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

// A press on a row that is on nothing but the row: its own padding, clear of the name, the
// chips and the buttons, each of which does something else.
const pressRow = (page, index) =>
  page.locator('ul[data-views] li[data-paper-id]').nth(index).click({ position: { x: 6, y: 6 } });

async function probeSplit(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  // Reading in the pane is recorded and a dismissal is remembered; neither belongs on the
  // account these probes run as, so both are answered here.
  await context.addInitScript(() => {
    navigator.sendBeacon = () => true;
  });
  await context.route('**/api/events', (route) => route.fulfill({ status: 204, body: '' }));
  await context.route('**/api/me/dismissals**', (route) => route.fulfill({ status: 204, body: '' }));
  const page = await context.newPage();
  const fragments = [];
  page.on('request', (request) => {
    if (request.url().includes('/partials/paper/')) fragments.push(decodeURIComponent(request.url()));
  });
  await page.goto(FEED, { waitUntil: 'load' });
  await clearAccountPrefs(page);

  const state = () =>
    page.evaluate(() => ({
      split: document.documentElement.dataset.split ?? null,
      pane: getComputedStyle(document.querySelector('[data-preview-pane]')).display,
      current: document.querySelector('li[aria-current="true"]')?.dataset.paperId ?? null,
      shown: document.querySelector('[data-preview-of]')?.dataset.previewOf ?? null,
      param: new URL(location.href).searchParams.get('p'),
      path: location.pathname,
      count: document.querySelector('[data-preview-bar]:not([hidden]) [data-preview-count]')?.textContent ?? null,
      sheet: document.querySelector('[data-sheet-root]')?.classList.contains('open') ?? false,
      sheetShown: document.querySelector('[data-sheet-body] [data-preview-of]')?.dataset.previewOf ?? null,
    }));
  const ids = await page.evaluate(() =>
    [...document.querySelectorAll('ul[data-views] li[data-paper-id]')].map((row) => row.dataset.paperId),
  );

  // The pane is the default: a browser with nothing stored gets it, holding the first paper.
  const opened = await settled(state, (value) => value.shown !== null);
  record(
    'with nothing stored the pane shows the first paper, without writing the address',
    opened.split === 'on' && opened.pane === 'block' && opened.shown === ids[0] &&
      opened.current === ids[0] && opened.param === null,
    JSON.stringify(opened),
  );

  // A press on a row selects it; the name is not part of that.
  await pressRow(page, 2);
  const picked = await settled(state, (value) => value.shown === ids[2]);
  record(
    'a press on a row previews that paper and stays on the list',
    picked.shown === ids[2] && picked.current === ids[2] && picked.param === ids[2] && picked.path === '/',
    JSON.stringify(picked),
  );
  record(
    'the bar at the top of the pane says where in the list that paper is',
    picked.count === `3 of ${ids.length}`,
    String(picked.count),
  );
  // Where the bar sits: flush with the top of the pane, the paper starting under it and
  // not behind it, and still there once the paper has been scrolled.
  const barBox = () =>
    page.evaluate(() => {
      const pane = document.querySelector('[data-preview-pane]');
      const top = (element) => Math.round(element.getBoundingClientRect().top);
      const bar = pane.querySelector('[data-preview-bar]');
      return {
        gap: top(bar) - top(pane) - pane.clientTop,
        under: top(pane.querySelector('[data-preview-of]')) - Math.round(bar.getBoundingClientRect().bottom),
        scrolled: pane.scrollTop,
      };
    });
  const atRest = await barBox();
  // A short paper fits the pane and gives nothing to scroll, so the pane is made short
  // for the length of the check.
  await page.evaluate(() => {
    const pane = document.querySelector('[data-preview-pane]');
    pane.style.maxHeight = '18rem';
    pane.scrollTop = 160;
  });
  await page.waitForTimeout(150);
  const pinned = await barBox();
  await page.evaluate(() => {
    const pane = document.querySelector('[data-preview-pane]');
    pane.scrollTop = 0;
    pane.style.maxHeight = '';
  });
  record(
    'the bar is flush with the top of the pane, the paper starts under it, and it stays when the paper scrolls',
    atRest.gap === 0 && atRest.under >= 0 && pinned.scrolled > 0 && pinned.gap === 0,
    JSON.stringify({ atRest, pinned }),
  );

  // The row's own controls keep doing their own thing: Save saves, and selects nothing.
  const otherSave = page.locator('ul[data-views] li[data-paper-id]').nth(4).locator('button[data-save]');
  await otherSave.click();
  const savedOther = await settled(() => otherSave.getAttribute('aria-pressed'), (value) => value === 'true');
  const afterSave = await state();
  await otherSave.click();
  await settled(() => otherSave.getAttribute('aria-pressed'), (value) => value === 'false');
  record(
    'a press on a row\'s Save button saves and leaves the selection where it was',
    savedOther === 'true' && afterSave.shown === ids[2],
    `pressed ${savedOther}, showing ${afterSave.shown}`,
  );

  // Dragging across a row's text to copy it ends in a click on the row; that is not a press.
  const byline = await page.locator('ul[data-views] li[data-paper-id]').nth(5).locator('.authors').boundingBox();
  await page.mouse.move(byline.x + 2, byline.y + byline.height / 2);
  await page.mouse.down();
  await page.mouse.move(byline.x + Math.min(byline.width - 2, 90), byline.y + byline.height / 2, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const selectedText = await page.evaluate(() => String(window.getSelection()).length);
  const afterDrag = await state();
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  record(
    'selecting text in a row does not preview it',
    selectedText > 0 && afterDrag.shown === ids[2],
    `${selectedText} characters selected, showing ${afterDrag.shown}`,
  );

  // Resting the pointer on a row fetches its paper ahead of the press.
  const aheadOf = (id) => fragments.filter((url) => url.endsWith(`/partials/paper/${id}`)).length;
  await page.locator('ul[data-views] li[data-paper-id]').nth(6).hover({ position: { x: 6, y: 6 } });
  await settled(async () => aheadOf(ids[6]), (value) => value === 1);
  const before = aheadOf(ids[6]);
  await pressRow(page, 6);
  const hovered = await settled(state, (value) => value.shown === ids[6]);
  record(
    'a row the pointer rested on is fetched once, and its press needs no request',
    before === 1 && aheadOf(ids[6]) === 1 && hovered.shown === ids[6],
    `${before} before the press, ${aheadOf(ids[6])} after`,
  );

  // The bar's buttons move the selection and close it.
  await page.locator('[data-preview-prev]').click();
  const stepped = await settled(state, (value) => value.shown === ids[5]);
  await page.locator('[data-preview-next]').click();
  const steppedBack = await settled(state, (value) => value.shown === ids[6]);
  await page.locator('[data-preview-close]').click();
  const barClosed = await settled(state, (value) => value.current === null);
  record(
    'the bar\'s previous, next and close buttons move and close the selection',
    stepped.shown === ids[5] && stepped.count === `6 of ${ids.length}` && steppedBack.shown === ids[6] &&
      barClosed.current === null && barClosed.count === null && barClosed.param === null,
    `${stepped.shown} (${stepped.count}), ${steppedBack.shown}, then ${JSON.stringify(barClosed)}`,
  );
  await pressRow(page, 2);
  await settled(state, (value) => value.shown === ids[2]);

  // The preview's own title is a way to the page too.
  const paneTitle = await page.locator('[data-preview-pane] .pv-title a').getAttribute('href');
  record('the title in the pane links to the paper\'s page', paneTitle === `/papers/${ids[2]}`, String(paneTitle));

  // What the pane shows came from the server with its math typeset and its actions wired.
  const inside = await page.evaluate(() => {
    const pane = document.querySelector('[data-preview-pane]');
    return {
      title: (pane.querySelector('.pv-title')?.textContent ?? '').trim().length > 0,
      abstract: (pane.querySelector('.pv-abstract')?.textContent ?? '').trim().length > 40,
      open: pane.querySelector('a.btn-primary')?.getAttribute('href') ?? null,
      titleFont: getComputedStyle(pane.querySelector('.pv-title')).fontFamily,
    };
  });
  record(
    'the pane holds the title, the abstract and a link to the full page, styled',
    inside.title && inside.abstract && inside.open === `/papers/${ids[2]}` &&
      /Newsreader/i.test(inside.titleFont),
    JSON.stringify(inside),
  );

  // Saving in the pane saves the row too: they are the same paper.
  await page.locator('[data-preview-pane] button[data-save]').click();
  const savedBoth = await settled(
    () =>
      page.evaluate(
        (id) =>
          [...document.querySelectorAll('button[data-save]')]
            .filter((button) => button.dataset.save === id)
            .map((button) => button.getAttribute('aria-pressed')),
        ids[2],
      ),
    (value) => value.length === 2 && value.every((pressed) => pressed === 'true'),
  );
  record(
    'saving from the pane marks the row as saved as well',
    savedBoth.length === 2 && savedBoth.every((pressed) => pressed === 'true'),
    JSON.stringify(savedBoth),
  );
  await page.locator('[data-preview-pane] button[data-save]').click();
  await settled(
    () => page.evaluate(() => document.querySelector('[data-preview-pane] button[data-save]')?.getAttribute('aria-pressed')),
    (value) => value === 'false',
  );

  await page.locator('main').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('j');
  const down = await settled(state, (value) => value.shown === ids[3]);
  await page.keyboard.press('k');
  await page.keyboard.press('k');
  const up = await settled(state, (value) => value.shown === ids[1]);
  record(
    'j and k walk the list',
    down.shown === ids[3] && up.shown === ids[1] && up.param === ids[1],
    `${down.shown} then ${up.shown}`,
  );

  // The address brings the same paper back on a reload.
  await page.reload({ waitUntil: 'load' });
  const reloaded = await settled(state, (value) => value.shown !== null);
  record('a reload comes back to the previewed paper', reloaded.shown === ids[1], JSON.stringify(reloaded));

  await page.keyboard.press('Escape');
  const closed = await settled(state, (value) => value.current === null);
  record(
    'Escape closes the preview and clears the address',
    closed.current === null && closed.shown === null && closed.param === null,
    JSON.stringify(closed),
  );

  await page.keyboard.press('j');
  await settled(state, (value) => value.shown === ids[0]);
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/papers\//, { timeout: 8000 }).catch(() => {});
  record(
    'Enter opens the selected paper in full',
    new URL(page.url()).pathname === `/papers/${ids[0]}`,
    page.url(),
  );

  // The keys for working down a list: s saves, e dismisses and moves on, o opens.
  await page.goto(FEED, { waitUntil: 'load' });
  await settled(state, (value) => value.shown === ids[0]);
  await page.keyboard.press('j');
  await settled(state, (value) => value.shown === ids[1]);
  const keyedSave = page.locator('ul[data-views] li[aria-current="true"] button[data-save]');
  await page.keyboard.press('s');
  const keySaved = await settled(() => keyedSave.getAttribute('aria-pressed'), (value) => value === 'true');
  await page.keyboard.press('s');
  const keyUnsaved = await settled(() => keyedSave.getAttribute('aria-pressed'), (value) => value === 'false');
  record(
    's saves the selected paper and s again takes it off the list',
    keySaved === 'true' && keyUnsaved === 'false',
    `${keySaved} then ${keyUnsaved}`,
  );
  await page.keyboard.press('e');
  const movedOn = await settled(state, (value) => value.shown === ids[2]);
  const gone = await settled(
    () => page.evaluate((id) => !document.querySelector(`li[data-paper-id="${CSS.escape(id)}"]`), ids[1]),
    (value) => value === true,
  );
  record(
    'e dismisses the selected paper and the pane moves on to the next one',
    movedOn.shown === ids[2] && movedOn.current === ids[2] && gone === true,
    `showing ${movedOn.shown}, dismissed row gone: ${gone}`,
  );
  // The notice a dismissal raises holds the keyboard until it is answered.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await page.locator('main').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('o');
  await page.waitForURL(/\/papers\//, { timeout: 8000 }).catch(() => {});
  record(
    'o opens the selected paper in full',
    new URL(page.url()).pathname === `/papers/${ids[2]}`,
    page.url(),
  );

  // The name is the way to the page, pane or no pane.
  await page.goto(FEED, { waitUntil: 'load' });
  await settled(state, (value) => value.shown === ids[0]);
  await page.locator('ul[data-views] li[data-paper-id] a.title').nth(3).click();
  await page.waitForURL(/\/papers\//, { timeout: 8000 }).catch(() => {});
  record(
    'a press on a paper\'s name opens its page, with the pane showing',
    new URL(page.url()).pathname === `/papers/${ids[3]}`,
    page.url(),
  );

  // Turning it off is the one thing that is stored, and it stays off.
  await page.goto(FEED, { waitUntil: 'load' });
  await settled(state, (value) => value.shown !== null);
  await page.locator('[data-toggle-split]').click();
  const off = await settled(state, (value) => value.pane === 'none');
  const offStored = (await localEnvelope(page))?.split ?? null;
  record(
    'the Preview button turns the pane off and that is what gets stored',
    off.split === null && off.pane === 'none' && offStored === 'off',
    `${JSON.stringify(off)}, stored: ${offStored}`,
  );
  await page.reload({ waitUntil: 'load' });
  await page.waitForTimeout(600);
  const stillOff = await state();
  const pressed = await page.locator('[data-toggle-split]').getAttribute('aria-pressed');
  record(
    'it stays off across a reload',
    stillOff.split === null && stillOff.pane === 'none' && stillOff.current === null && pressed === 'false',
    `${JSON.stringify(stillOff)}, pressed ${pressed}`,
  );

  // With no pane a row press still previews: the same paper, in a panel over the list.
  await pressRow(page, 1);
  const sheet = await settled(state, (value) => value.sheetShown === ids[1], 8000);
  // Measured once it has finished sliding in.
  const panel = await settled(
    () =>
      page.evaluate(() => {
        const box = document.querySelector('[data-sheet-panel]')?.getBoundingClientRect();
        return box ? { right: Math.round(window.innerWidth - box.right), height: Math.round(box.height), full: window.innerHeight } : null;
      }),
    (value) => value !== null && value.right === 0,
  );
  record(
    'with the pane off a row press opens the preview in a panel at the right edge',
    sheet.sheet && sheet.sheetShown === ids[1] && sheet.current === ids[1] && sheet.path === '/' &&
      panel !== null && panel.right === 0 && panel.height === panel.full,
    `${JSON.stringify(sheet)}, panel ${JSON.stringify(panel)}`,
  );
  await page.keyboard.press('Escape');
  const sheetClosed = await settled(state, (value) => value.sheet === false);
  record(
    'Escape closes that panel and the list is as it was',
    sheetClosed.sheet === false && sheetClosed.current === null && sheetClosed.path === '/' &&
      !page.url().includes('#paper='),
    `${JSON.stringify(sheetClosed)}, at ${page.url()}`,
  );
  await page.locator('ul[data-views] li[data-paper-id] a.title').first().click();
  await page.waitForURL(/\/papers\//, { timeout: 8000 }).catch(() => {});
  record(
    'and the name opens the paper\'s page there too',
    new URL(page.url()).pathname === `/papers/${ids[0]}`,
    `landed on ${new URL(page.url()).pathname}`,
  );
  await page.goto(FEED, { waitUntil: 'load' });
  await page.locator('[data-toggle-split]').click();
  const back = await settled(state, (value) => value.shown !== null);
  const backStored = await localEnvelope(page);
  record(
    'pressing it again brings the pane back and stores nothing for it',
    back.split === 'on' && back.pane === 'block' && back.shown === ids[0] &&
      !('split' in (backStored ?? {})),
    `${JSON.stringify(back)}, stored: ${JSON.stringify(backStored)}`,
  );

  // Below 80rem there is no room for a pane, whatever is stored: a row press opens the
  // panel, the name opens the page.
  await page.setViewportSize({ width: 1180, height: 900 });
  await page.goto(FEED, { waitUntil: 'load' });
  const narrow = await state();
  await pressRow(page, 2);
  const narrowSheet = await settled(state, (value) => value.sheetShown === ids[2], 8000);
  record(
    'below 80rem there is no pane and a row press opens the panel',
    narrow.pane === 'none' && narrow.current === null && narrowSheet.sheet && narrowSheet.sheetShown === ids[2],
    `pane ${narrow.pane}, ${JSON.stringify(narrowSheet)}`,
  );
  await page.locator('[data-sheet-close]').click();
  await settled(state, (value) => value.sheet === false);
  await page.locator('ul[data-views] li[data-paper-id] a.title').first().click();
  await page.waitForURL(/\/papers\//, { timeout: 8000 }).catch(() => {});
  record(
    'and a name opens the paper page',
    new URL(page.url()).pathname === `/papers/${ids[0]}`,
    `landed on ${new URL(page.url()).pathname}`,
  );

  await clearAccountPrefs(page);
  await context.close();
}

// Beside the pane a row's chips share one unwrapped line, and a page may add a cell of its
// own to it (For You's reason for a pick). Nothing on that line may leave the row: a cell
// that does is hidden behind the pane, or shows through on its far side.
async function probeRowBounds(browser) {
  for (const width of [1280, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage();
    for (const [name, path] of [
      ['the feed', FEED],
      ['For You', '/for-you'],
    ]) {
      await page.goto(new URL(path, BASE).href, { waitUntil: 'load' });
      await clearAccountPrefs(page);
      await page.reload({ waitUntil: 'load' });
      const measured = await page.evaluate(() => {
        const rows = [...document.querySelectorAll('ul[data-views] li[data-paper-id]')];
        const escaped = [];
        for (const row of rows) {
          const edge = row.getBoundingClientRect().right;
          for (const cell of row.querySelectorAll('.tags > *')) {
            const box = cell.getBoundingClientRect();
            if (box.width > 0 && box.right > edge + 1) {
              escaped.push(`${cell.className || cell.tagName} by ${Math.round(box.right - edge)}px`);
            }
          }
        }
        return {
          rows: rows.length,
          split: document.documentElement.dataset.split ?? null,
          escaped: escaped.slice(0, 4),
        };
      });
      record(
        `at ${width}px every cell of a row on ${name} stays inside it beside the pane`,
        measured.split === 'on' && measured.escaped.length === 0,
        measured.rows === 0 ? 'no rows to measure' : `${measured.rows} rows ${measured.escaped.join(', ')}`,
      );
    }
    await context.close();
  }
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
  await probeSplit(browser);
  await probeRowBounds(browser);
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
