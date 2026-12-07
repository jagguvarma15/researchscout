// Probe Scout's own place against the built site: the column docked at the right edge of a
// wide window and the room the page makes for it, the sheet on a narrow one, what survives
// a navigation and a reload, and where the thread's code and styles come from. All of it
// is behaviour, so none shows in a screenshot.
//
// Run after `pnpm build`, with the API up:
//   node scripts/scout-smoke.mjs
// Exits 1 on any FAIL. Nothing reaches the API's write paths: questions, beacons, history
// and preference syncs are answered by the probe.

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

import { CONVERSATION } from './chat-seed.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const PORT = 4390;
const BASE = `http://127.0.0.1:${PORT}`;
const REM = 16;
const DOCK = 26 * REM;

const results = [];
function record(name, ok, note = '') {
  results.push([name, ok, note]);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${note ? ` - ${note}` : ''}`);
}

try {
  await fetch(BASE, { redirect: 'manual' });
  console.error(`scout-smoke: something already answers on ${BASE} - kill it first (lsof -ti :${PORT})`);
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

async function settled(read, done, timeout = 5000) {
  const deadline = Date.now() + timeout;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    value = await read();
  }
  return value;
}

const ANSWER = 'A stubbed answer about attention.';
const STREAM =
  'event: meta\ndata: {"retrieved": 3}\n\n' +
  `event: token\ndata: ${JSON.stringify({ delta: ANSWER })}\n\n` +
  'event: done\ndata: {"cited": [], "used": []}\n\n';

/**
 * A reader with a conversation already stored, past first run, and nothing they do reaching
 * the API's write paths. `asked` collects the body of every question sent.
 */
async function reader(browser, viewport, { phone = false, conversation = true, docked = false } = {}) {
  const context = await browser.newContext({
    viewport,
    ...(phone ? { hasTouch: true, isMobile: true } : {}),
  });
  await context.addCookies([{ name: 'rs-setup', value: 'done', domain: '127.0.0.1', path: '/' }]);
  await context.addInitScript(
    ([envelope, seedDock]) => {
      navigator.sendBeacon = () => false;
      // Once per browser context, not once per page: a reload must find what the page
      // itself stored, not this seed again.
      if (sessionStorage.getItem('seeded')) return;
      sessionStorage.setItem('seeded', '1');
      if (envelope) localStorage.setItem('rs-scout-chat', JSON.stringify(envelope));
      if (seedDock) localStorage.setItem('rs-scout-dock', '1');
    },
    [conversation ? CONVERSATION : null, docked],
  );
  const asked = [];
  await context.route('**/api/events', (route) => route.fulfill({ status: 204, body: '' }));
  await context.route('**/api/me', (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
      : route.continue(),
  );
  await context.route('**/api/me/history', (route) =>
    route.request().method() === 'POST' ? route.fulfill({ status: 204, body: '' }) : route.continue(),
  );
  await context.route('**/api/chat', (route) => {
    asked.push(JSON.parse(route.request().postData() ?? '{}'));
    return route.fulfill({ status: 200, contentType: 'text/event-stream', body: STREAM });
  });
  const page = await context.newPage();
  return { context, page, asked };
}

async function open(page, path) {
  await page.goto(`${BASE}${path}`, { waitUntil: 'load' });
  await page.waitForTimeout(900);
  await page.evaluate(() => {
    window.__swaps = 0;
    document.addEventListener('astro:after-swap', () => {
      window.__swaps += 1;
    });
  });
}

const fetched = (page, name) =>
  page.evaluate(
    (needle) => performance.getEntriesByType('resource').some((entry) => entry.name.includes(needle)),
    name,
  );

/** Everything about the dock and the layout around it, read in one go. */
const state = (page) =>
  page.evaluate(() => {
    const root = document.documentElement;
    const host = document.querySelector('[data-scout-dock]');
    const box = host?.getBoundingClientRect();
    const header = document.querySelector('.site-header')?.getBoundingClientRect();
    const rail = document.querySelector('nav.rail')?.getBoundingClientRect();
    const main = document.querySelector('main');
    const mainBox = main?.getBoundingClientRect();
    const mainStyle = main ? getComputedStyle(main) : null;
    const pane = document.querySelector('[data-preview-pane]');
    const thread = host?.querySelector('.thread');
    const floating = document.querySelector('#omnibox-panel');
    const dialog = host?.querySelector('[role="dialog"]');
    return {
      attr: root.dataset.scout ?? null,
      stored: localStorage.getItem('rs-scout-dock'),
      rail: root.dataset.rail ?? null,
      split: root.dataset.split ?? null,
      shown: host ? getComputedStyle(host).display !== 'none' : false,
      sheet: host?.hasAttribute('data-sheet') ?? false,
      dialog: dialog !== null && dialog !== undefined,
      box: box ? [Math.round(box.left), Math.round(box.top), Math.round(box.right), Math.round(box.bottom)] : null,
      headerBottom: header ? Math.round(header.bottom) : null,
      railRight: rail ? Math.round(rail.right) : null,
      railWidth: rail ? Math.round(rail.width) : null,
      // Where the page's content stops: the padding edge is what the rail and the dock sit in.
      contentRight: mainBox && mainStyle ? Math.round(mainBox.right - parseFloat(mainStyle.paddingRight)) : null,
      paneShown: pane ? getComputedStyle(pane).display !== 'none' : false,
      paneOf: pane?.querySelector('[data-preview-of]')?.getAttribute('data-preview-of') ?? null,
      messages: host?.querySelectorAll('.thread .msg').length ?? 0,
      threadDisplay: thread ? getComputedStyle(thread).display : null,
      threadGap: thread ? getComputedStyle(thread).rowGap : null,
      text: host?.querySelector('.thread')?.textContent ?? '',
      scope: host?.querySelector('.sd-scope-title')?.textContent?.trim() ?? null,
      focus: document.activeElement?.closest('[data-scout-dock]') ? document.activeElement.tagName : null,
      floating: floating !== null,
      floatingMessages: floating?.querySelectorAll('.thread .msg').length ?? 0,
      floatingText: floating?.textContent ?? '',
      locked: root.style.overflow === 'hidden',
      overflowX: root.scrollWidth - innerWidth,
      width: innerWidth,
      height: innerHeight,
      path: location.pathname,
      swaps: window.__swaps ?? null,
    };
  });

// Shown, filled, and the search field's panel finished leaving (it fades for a moment).
const mounted = (page) => settled(() => state(page), (s) => s.shown && s.messages > 0 && !s.floating);

async function probeColumn(browser) {
  const { context, page, asked } = await reader(browser, { width: 1440, height: 900 });
  await open(page, '/?days=90');

  let s = await state(page);
  const lazy = [await fetched(page, 'scout-dock.'), await fetched(page, 'ScoutPanel.'), await fetched(page, 'ChatMessage')];
  record(
    'nothing of the panel or the thread is fetched until asked for',
    s.attr === null && !s.shown && lazy.every((hit) => !hit),
    JSON.stringify({ attr: s.attr, shown: s.shown, lazy }),
  );

  // The search field still shows the conversation, now with the thread fetched on demand.
  await page.click('.field input');
  s = await settled(() => state(page), (v) => v.floatingMessages > 0);
  const styled = await page.evaluate(() => {
    const thread = document.querySelector('#omnibox-panel .thread');
    const pill = document.querySelector('#omnibox-panel .msg');
    return {
      display: thread ? getComputedStyle(thread).display : null,
      gap: thread ? getComputedStyle(thread).rowGap : null,
      injected: document.head.querySelectorAll('style[id^="svelte-"]').length,
      msg: pill ? getComputedStyle(pill).display : null,
    };
  });
  record(
    'the search field shows the thread, fetched on demand and styled',
    s.floatingMessages === 4 && styled.display === 'flex' && styled.gap !== 'normal' && styled.injected >= 2,
    JSON.stringify({ messages: s.floatingMessages, ...styled }),
  );

  await page.click('#omnibox-panel button:text-is("Dock")');
  s = await mounted(page);
  record(
    'Dock moves the conversation to a column at the right edge, under the header',
    s.attr === 'docked' &&
      s.stored === '1' &&
      !s.sheet &&
      !s.dialog &&
      s.box[2] === s.width &&
      s.box[2] - s.box[0] === DOCK &&
      s.box[1] === s.headerBottom &&
      s.box[3] === s.height &&
      s.messages === 4 &&
      !s.floating,
    JSON.stringify({ attr: s.attr, box: s.box, headerBottom: s.headerBottom, messages: s.messages, floating: s.floating }),
  );
  record(
    'the page makes room: rail to icons beside the column, content clear of both, nothing overflows',
    s.rail === 'collapsed' &&
      s.railRight === s.box[0] &&
      s.railWidth === 3.75 * REM &&
      s.contentRight <= s.box[0] - s.railWidth &&
      s.overflowX <= 0 &&
      !s.locked,
    JSON.stringify({ rail: s.rail, railRight: s.railRight, railWidth: s.railWidth, contentRight: s.contentRight, dockLeft: s.box[0], overflowX: s.overflowX }),
  );
  record(
    'at 90rem the preview pane stays beside the list',
    s.split === 'on' && s.paneShown && s.paneOf !== null,
    JSON.stringify({ split: s.split, paneShown: s.paneShown, paneOf: s.paneOf }),
  );
  record('the composer has the cursor', s.focus === 'INPUT', String(s.focus));
  record(
    'the thread in the column is styled',
    s.threadDisplay === 'flex' && s.threadGap !== 'normal',
    JSON.stringify({ display: s.threadDisplay, gap: s.threadGap }),
  );

  // A follow-up from the column's own composer.
  await page.fill('[data-scout-dock] input', 'what about sparse attention');
  await page.keyboard.press('Enter');
  s = await settled(() => state(page), (v) => v.text.includes('A stubbed answer'));
  const draft = await page.inputValue('[data-scout-dock] input');
  record(
    'a question from the composer is answered in the column',
    s.text.includes('A stubbed answer') && s.messages === 6 && draft === '' && asked.length === 1 && asked[0].mode === 'fast',
    JSON.stringify({ messages: s.messages, draft, asked }),
  );

  // /ai from the composer means what it means in the search field.
  await page.fill('[data-scout-dock] input', '/ai compare the two');
  await page.keyboard.press('Enter');
  s = await settled(() => state(page), (v) => v.messages === 8);
  record(
    'commands mean the same in the composer as in the search field',
    asked.length === 2 && asked[1].mode === 'llm' && asked[1].question === 'compare the two' && Array.isArray(asked[1].history),
    JSON.stringify(asked[1] ? { mode: asked[1].mode, question: asked[1].question, history: asked[1].history?.length } : null),
  );
  await page.fill('[data-scout-dock] input', '/nonsense');
  const disabled = await page.isDisabled('[data-scout-dock] button[aria-label="Send"]');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  record('an unknown command sends nothing', disabled && asked.length === 2, JSON.stringify({ disabled, asked: asked.length }));
  await page.fill('[data-scout-dock] input', '');

  // A question typed into the search field while docked is answered in the column.
  await page.click('.field input');
  await page.fill('.field input', 'is attention all you need?');
  await page.keyboard.press('Enter');
  s = await settled(() => state(page), (v) => v.messages === 10 && !v.floating);
  record(
    'a question from the search field is answered in the column, and its panel gets out of the way',
    s.messages === 10 && !s.floating && asked.length === 3,
    JSON.stringify({ messages: s.messages, floating: s.floating, asked: asked.length }),
  );
  await page.click('.field input');
  s = await settled(() => state(page), (v) => v.floating);
  record(
    'the search field does not show the conversation a second time while it is docked',
    s.floating && s.floatingMessages === 0 && s.floatingText.includes("Scout's panel"),
    JSON.stringify({ floating: s.floating, floatingMessages: s.floatingMessages }),
  );
  await page.keyboard.press('Escape');

  // "[" is the rail's shortcut; beside the column the rail is not the reader's to toggle,
  // and their own choice must not be overwritten by pressing it.
  await page.click('main h1');
  await page.keyboard.press('[');
  const prefs = await page.evaluate(() => localStorage.getItem('rs-prefs'));
  s = await state(page);
  record(
    'the rail shortcut leaves the stored choice alone while docked',
    s.rail === 'collapsed' && (prefs === null || !prefs.includes('"rail"')),
    JSON.stringify({ rail: s.rail, prefs }),
  );

  // A navigation: the column, the conversation and its styles are all still there.
  await page.click('nav.rail a[href="/topics"]');
  await page.waitForURL('**/topics');
  await page.waitForTimeout(700);
  s = await state(page);
  record(
    'a navigation keeps the column, the conversation and its styles',
    s.path === '/topics' &&
      s.swaps === 1 &&
      s.attr === 'docked' &&
      s.rail === 'collapsed' &&
      s.shown &&
      s.messages === 10 &&
      s.threadDisplay === 'flex' &&
      s.threadGap !== 'normal' &&
      s.overflowX <= 0,
    JSON.stringify({ path: s.path, swaps: s.swaps, attr: s.attr, messages: s.messages, display: s.threadDisplay, gap: s.threadGap }),
  );

  // A reload opens docked, laid out that way before the panel's code arrives.
  await page.goto(`${BASE}/?days=90`, { waitUntil: 'domcontentloaded' });
  const early = await state(page);
  s = await mounted(page);
  record(
    'a reload opens docked, with the room already made on the first frame',
    early.attr === 'docked' && early.rail === 'collapsed' && early.shown && early.box[2] - early.box[0] === DOCK && s.messages === 10,
    JSON.stringify({ early: { attr: early.attr, rail: early.rail, shown: early.shown, box: early.box }, messages: s.messages }),
  );
  // Nobody asked for Scout on this page: the cursor stays where the reader has it, so the
  // feed's keys (j, k, s) are not typed into a composer.
  await page.waitForTimeout(150);
  s = await state(page);
  record('a page that opens docked does not take the cursor into the composer', s.focus !== 'INPUT', s.focus);

  // Ask Scout about this, from the preview pane: the paper is pinned and the pane stays.
  await page.waitForSelector('[data-preview-pane] [data-ask-scout]');
  const title = await page.getAttribute('[data-preview-pane] [data-ask-scout]', 'data-paper-title');
  const pinned = await page.getAttribute('[data-preview-pane] [data-ask-scout]', 'data-paper-id');
  await page.click('[data-preview-pane] [data-ask-scout]');
  s = await settled(() => state(page), (v) => v.scope !== null && v.focus === 'INPUT');
  await page.fill('[data-scout-dock] input', 'what does this introduce');
  await page.keyboard.press('Enter');
  await settled(() => state(page), (v) => v.messages === 12);
  record(
    'Ask Scout about this pins the paper in the column and the question is scoped to it',
    s.scope === `About: ${title}` && s.focus === 'INPUT' && s.paneShown && asked.at(-1)?.paper_id === pinned,
    JSON.stringify({ scope: s.scope, focus: s.focus, sent: asked.at(-1)?.paper_id, pinned }),
  );
  await page.click('[data-scout-dock] .sd-scope button');
  s = await state(page);
  record('Whole corpus lifts the pin', s.scope === null, String(s.scope));

  // Undock: the conversation goes back under the search field and the layout returns.
  await page.click('[data-scout-dock] button:text-is("Undock")');
  s = await settled(() => state(page), (v) => v.floatingMessages > 0 && !v.shown);
  record(
    'Undock returns the conversation to the search field and the page to its layout',
    s.attr === null && s.stored === null && !s.shown && s.rail === null && s.floatingMessages === 12 && s.railWidth === 13 * REM,
    JSON.stringify({ attr: s.attr, stored: s.stored, shown: s.shown, rail: s.rail, floatingMessages: s.floatingMessages, railWidth: s.railWidth }),
  );
  await page.keyboard.press('Escape');

  // Dock again and close: nothing is left open, and nothing is lost.
  await page.click('.field input');
  await page.click('#omnibox-panel button:text-is("Dock")');
  await mounted(page);
  await page.click('[data-scout-dock] button[aria-label="Close Scout"]');
  s = await settled(() => state(page), (v) => !v.shown && !v.floating);
  await page.click('.field input');
  const back = await settled(() => state(page), (v) => v.floatingMessages > 0);
  record(
    'Close puts the column away and keeps the conversation',
    s.attr === null && !s.shown && !s.floating && back.floatingMessages === 12,
    JSON.stringify({ attr: s.attr, shown: s.shown, floating: s.floating, after: back.floatingMessages }),
  );
  await context.close();
}

async function probeNarrowColumn(browser) {
  // 80rem: room for the column, not for the column and the preview pane.
  const { context, page } = await reader(browser, { width: 1280, height: 800 });
  await open(page, '/?days=90');
  const before = await settled(() => state(page), (v) => v.paneOf !== null);
  await page.click('.field input');
  await page.click('#omnibox-panel button:text-is("Dock")');
  let s = await mounted(page);
  const toggle = await page.evaluate(() => {
    const button = document.querySelector('[data-toggle-split]');
    return button ? getComputedStyle(button).display : null;
  });
  const marked = await page.locator('ul[data-views] li[aria-current="true"]').count();
  record(
    'at 80rem the preview pane steps aside for the column',
    before.paneShown && s.attr === 'docked' && s.split === null && !s.paneShown && toggle === 'none' && marked === 0 && s.overflowX <= 0,
    JSON.stringify({ before: before.paneShown, split: s.split, paneShown: s.paneShown, toggle, marked, overflowX: s.overflowX }),
  );
  // The name is the way to the paper's page, with the pane aside as with it showing.
  await page.locator('ul[data-views] li.row a.title').first().click();
  await page.waitForURL('**/papers/**');
  await page.waitForTimeout(500);
  s = await state(page);
  record(
    'with the pane aside a name opens the paper, and the column comes along',
    s.path.startsWith('/papers/') && s.shown && s.messages === 4,
    JSON.stringify({ path: s.path, shown: s.shown, messages: s.messages }),
  );
  await page.goBack();
  await page.waitForURL('**/?days=90');
  await page.waitForTimeout(500);
  await page.click('[data-scout-dock] button[aria-label="Close Scout"]');
  s = await settled(() => state(page), (v) => v.paneOf !== null);
  const stored = await page.evaluate(() => localStorage.getItem('rs-prefs'));
  record(
    'when Scout leaves the pane comes back, and no preference was changed',
    s.attr === null && s.split === 'on' && s.paneShown && s.paneOf !== null && s.rail === null && stored === null,
    JSON.stringify({ split: s.split, paneShown: s.paneShown, paneOf: s.paneOf, rail: s.rail, stored }),
  );

  // A window narrowed past the column's width: the choice is kept, the column is not shown,
  // and the page has its full width back.
  await page.click('.field input');
  await page.click('#omnibox-panel button:text-is("Dock")');
  await mounted(page);
  await page.setViewportSize({ width: 1100, height: 800 });
  s = await settled(() => state(page), (v) => !v.shown);
  record(
    'narrowing the window past 80rem puts the column away without a sheet',
    s.stored === '1' && !s.shown && !s.sheet && s.rail === null && !s.locked && s.overflowX <= 0,
    JSON.stringify({ stored: s.stored, shown: s.shown, sheet: s.sheet, rail: s.rail, overflowX: s.overflowX }),
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  s = await settled(() => state(page), (v) => v.shown && v.rail === 'collapsed');
  record('widening it again brings the column back', s.shown && s.rail === 'collapsed' && s.messages === 4, JSON.stringify({ shown: s.shown, rail: s.rail }));
  await context.close();
}

async function probeTablet(browser) {
  const { context, page, asked } = await reader(browser, { width: 900, height: 1100 }, { conversation: false });
  await open(page, '/?days=90');
  await page.locator('ul[data-views] li.row a.title').first().click();
  await page.waitForURL('**/papers/**');
  await page.waitForTimeout(600);
  const pinned = await page.getAttribute('[data-ask-scout]', 'data-paper-id');
  await page.click('[data-ask-scout]');
  let s = await settled(() => state(page), (v) => v.sheet && v.focus === 'INPUT');
  const welcome = await page.locator('[data-scout-dock] .sd-welcome').count();
  record(
    'below 80rem Ask Scout opens a sheet from the right: a dialog over a locked page',
    s.sheet && s.dialog && s.attr === null && s.stored === null && s.locked && s.focus === 'INPUT' && s.scope !== null && welcome === 1,
    JSON.stringify({ sheet: s.sheet, dialog: s.dialog, attr: s.attr, locked: s.locked, focus: s.focus, scope: s.scope, welcome }),
  );
  await page.waitForTimeout(450); // past the slide in
  const panel = await page.evaluate(() => {
    const box = document.querySelector('[data-scout-dock] .sd-panel').getBoundingClientRect();
    const undock = [...document.querySelectorAll('[data-scout-dock] button')].some((b) => b.textContent.trim() === 'Undock');
    return { left: Math.round(box.left), right: Math.round(box.right), top: Math.round(box.top), bottom: Math.round(box.bottom), undock };
  });
  record(
    'the sheet is the column it would have been, full height, with no Undock',
    panel.right === 900 && panel.right - panel.left === DOCK && panel.top === 0 && panel.bottom === 1100 && !panel.undock,
    JSON.stringify(panel),
  );
  await page.fill('[data-scout-dock] input', 'what is new here');
  await page.keyboard.press('Enter');
  s = await settled(() => state(page), (v) => v.text.includes('A stubbed answer'));
  record(
    'a first question from the sheet is answered there, scoped to the paper',
    s.messages === 2 && asked[0]?.paper_id === pinned && s.threadDisplay === 'flex',
    JSON.stringify({ messages: s.messages, sent: asked[0]?.paper_id, display: s.threadDisplay }),
  );
  // Tab stays inside.
  for (let press = 0; press < 12; press += 1) await page.keyboard.press('Tab');
  const inside = await page.evaluate(() => document.activeElement?.closest('[data-scout-dock]') !== null);
  record('Tab stays inside the sheet', inside, String(inside));
  // A press beside it closes it.
  await page.mouse.click(120, 500);
  s = await settled(() => state(page), (v) => !v.sheet);
  const focusBack = await page.evaluate(() => document.activeElement?.hasAttribute('data-ask-scout') ?? false);
  record(
    'a press beside the sheet closes it, unlocks the page and returns focus',
    !s.sheet && !s.shown && !s.locked && focusBack,
    JSON.stringify({ sheet: s.sheet, shown: s.shown, locked: s.locked, focusBack }),
  );
  await context.close();
}

async function probePhone(browser) {
  const { context, page } = await reader(browser, { width: 390, height: 844 }, { phone: true });
  await open(page, '/?days=90');
  await page
    .waitForFunction(() => performance.getEntriesByType('resource').some((entry) => entry.name.includes('sheet-controller')), null, { timeout: 8000 })
    .catch(() => {});
  await page.waitForTimeout(400);
  await page.locator('[data-open-scout]').tap();
  let s = await settled(() => state(page), (v) => v.sheet && v.messages > 0);
  await page.waitForTimeout(400);
  s = await state(page);
  record(
    'on a phone the bar\'s Scout opens the conversation as a full-height sheet',
    s.sheet && s.dialog && s.locked && s.messages === 4 && s.box[0] === 0 && s.box[1] === 0 && s.box[2] === 390 && s.box[3] === 844 && s.overflowX <= 0,
    JSON.stringify({ sheet: s.sheet, dialog: s.dialog, locked: s.locked, messages: s.messages, box: s.box, overflowX: s.overflowX }),
  );
  const sizes = await page.evaluate(() => {
    const size = (selector) => {
      const box = document.querySelector(selector)?.getBoundingClientRect();
      return box ? [Math.round(box.width), Math.round(box.height)] : null;
    };
    const input = document.querySelector('[data-scout-dock] input');
    return {
      close: size('[data-scout-dock] .sd-close'),
      send: size('[data-scout-dock] .sd-send'),
      font: input ? parseFloat(getComputedStyle(input).fontSize) : 0,
      latest: (() => {
        const body = document.querySelector('[data-scout-dock] .sd-body');
        return body ? Math.round(body.scrollHeight - body.scrollTop - body.clientHeight) : null;
      })(),
    };
  });
  record(
    'its controls are thumb-sized, the field does not zoom, and it opens on the latest exchange',
    sizes.close[0] >= 44 && sizes.close[1] >= 44 && sizes.send[0] >= 38 && sizes.font >= 16 && sizes.latest <= 2,
    JSON.stringify(sizes),
  );
  await page.locator('[data-scout-dock] .sd-close').tap();
  s = await settled(() => state(page), (v) => !v.sheet);
  record('Close puts the sheet away and unlocks the page', !s.sheet && !s.shown && !s.locked, JSON.stringify({ sheet: s.sheet, locked: s.locked }));

  // From the paper sheet: one sheet steps aside for the other.
  await page.locator('ul[data-views] li.row .authors').first().tap();
  await page.waitForSelector('[data-sheet-root].open [data-ask-scout]');
  await page.waitForTimeout(350);
  await page.locator('[data-sheet-root] [data-ask-scout]').tap();
  s = await settled(() => state(page), (v) => v.sheet && v.scope !== null);
  await page.waitForTimeout(500);
  const paperSheet = await page.evaluate(() => document.querySelector('[data-sheet-root]')?.classList.contains('open') ?? false);
  s = await state(page);
  record(
    'Ask Scout in the paper sheet swaps it for Scout\'s, with the paper pinned',
    s.sheet && s.scope !== null && !paperSheet && s.locked,
    JSON.stringify({ sheet: s.sheet, scope: s.scope, paperSheet, locked: s.locked }),
  );
  await page.keyboard.press('Escape');
  s = await settled(() => state(page), (v) => !v.sheet && !v.locked);
  record('Escape closes it and the page scrolls again', !s.sheet && !s.locked, JSON.stringify({ sheet: s.sheet, locked: s.locked }));
  await context.close();
}

async function probeStoredNarrow(browser) {
  // The choice was made on a wide window; this one has no room. Nothing opens by itself.
  const { context, page } = await reader(browser, { width: 390, height: 844 }, { phone: true, docked: true });
  await open(page, '/?days=90');
  const s = await state(page);
  const loaded = await fetched(page, 'scout-dock.');
  record(
    'a stored dock choice opens nothing on a window with no room for it',
    !s.shown && !s.sheet && !s.locked && s.rail === null && !loaded && s.overflowX <= 0,
    JSON.stringify({ attr: s.attr, shown: s.shown, sheet: s.sheet, rail: s.rail, loaded }),
  );
  await context.close();
}

let browser;
try {
  await waitForServer();
  browser = await chromium.launch();
  await probeColumn(browser);
  await probeNarrowColumn(browser);
  await probeTablet(browser);
  await probePhone(browser);
  await probeStoredNarrow(browser);
} catch (error) {
  record('the probe ran to the end', false, error instanceof Error ? error.message.split('\n')[0] : String(error));
} finally {
  await browser?.close();
  server.kill('SIGTERM');
}

const failed = results.filter(([, ok]) => !ok).length;
console.log(`scout-smoke: ${results.length - failed}/${results.length} probes green`);
process.exit(failed > 0 ? 1 : 0);
