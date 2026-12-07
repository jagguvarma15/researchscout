// Probe what the feed knows about the reader against the built site: the "new since your
// last visit" count and dots, the Opened mark and its switch, and the first-run card. All
// of it depends on cookies, stored preferences or presses, so none shows in a screenshot
// at rest.
//
// Run after `pnpm build`, with the API up:
//   node scripts/feed-smoke.mjs
// Exits 1 on any FAIL. It reads the account and writes as little as it can: beacons, the
// set-up save and every preference sync are answered by the probe itself and never reach
// the API. Two things can touch the account, and both are put back or harmless: if the
// account has interests they are cleared for the first-run probes and restored at the end,
// pass or fail; and if nothing on the first page was ever opened, one click event is
// recorded for its third paper so the server-rendered mark has something to show.

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('..', import.meta.url));
const PORT = 4397;
const BASE = `http://127.0.0.1:${PORT}`;
const HOST = '127.0.0.1';
const MINUTE = 60_000;

const results = [];
function record(name, ok, note = '') {
  results.push([name, ok, note]);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${note ? ` - ${note}` : ''}`);
}

try {
  await fetch(BASE, { redirect: 'manual' });
  console.error(`feed-smoke: something already answers on ${BASE} - kill it first (lsof -ti :${PORT})`);
  process.exit(1);
} catch {
  // nothing listening - good
}

const server = spawn('node', ['dist/server/entry.mjs'], {
  cwd: root,
  env: {
    ...process.env,
    HOST,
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

async function settled(read, done, timeout = 4000) {
  const deadline = Date.now() + timeout;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    value = await read();
  }
  return value;
}

const api = (page, path, init) =>
  page.evaluate(
    async ([url, options]) => {
      const response = await fetch(url, options);
      return { ok: response.ok, status: response.status, body: await response.json().catch(() => null) };
    },
    [path, init ?? {}],
  );

const cookie = (name, value) => ({ name, value: encodeURIComponent(value), domain: HOST, path: '/' });

/**
 * A fresh browser context for one reader. `last` is when their previous visit ended; it
 * has to be more than half an hour ago for the request to count as a new visit.
 */
async function reader(browser, { width = 1440, height = 900, last = null, zone = 'America/New_York', prefs, setupDone = true } = {}) {
  const context = await browser.newContext({ viewport: { width, height } });
  const cookies = [];
  if (last !== null) cookies.push(cookie('rs-visit', JSON.stringify({ last })));
  if (zone) cookies.push(cookie('rs-tz', zone));
  if (setupDone) cookies.push(cookie('rs-setup', 'done'));
  if (cookies.length > 0) await context.addCookies(cookies);
  // Preferences stay in this browser. A seed carries no `at` stamp, so it is never sent,
  // and a change the probe makes through the page (a layout in the set-up card) is
  // answered here: the local account is shared with every other smoke, and a stamped copy
  // left on it would be the layout they all open in.
  await context.route('**/api/me', (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
      : route.continue(),
  );
  if (prefs) {
    await context.addInitScript(
      (value) => localStorage.setItem('rs-prefs', value),
      JSON.stringify({ v: 2, ...prefs }),
    );
  }
  const page = await context.newPage();
  return { context, page };
}

const open = (page, path) => page.goto(`${BASE}${path}`, { waitUntil: 'load' });

const feedState = (page) =>
  page.evaluate(() => ({
    pill: document.querySelector('.new-since')?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
    pillHref: document.querySelector('.new-since')?.getAttribute('href') ?? null,
    total: Number((document.querySelector('.list-total')?.textContent ?? '').replace(/\D/g, '')),
    fresh: [...document.querySelectorAll('li.row.fresh')].map((row) => row.dataset.paperId),
    rows: [...document.querySelectorAll('li.row[data-paper-id]')].map((row) => row.dataset.paperId),
    chips: [...document.querySelectorAll('.chips .chip')].map((chip) => chip.textContent.trim()),
  }));

async function probeNew(browser, items) {
  const arrivals = items.map((item) => Date.parse(item.arrived_at)).filter(Number.isFinite);
  if (arrivals.length === 0) {
    record('the API reports when papers arrived', false, 'no arrived_at on the first page');
    return;
  }
  // Just before the newest arrival on the first page: at least one paper is new.
  const since = Math.max(...arrivals) - 1000;
  const expected = items.filter((item) => Date.parse(item.arrived_at) > since).map((item) => item.id);

  const back = await reader(browser, { last: since });
  await open(back.page, '/');
  const state = await feedState(back.page);
  const count = Number((state.pill ?? '').match(/^(\d+) new since/)?.[1] ?? 0);
  record(
    'a returning reader is told how many papers are new, named by day in their own time zone',
    count >= expected.length &&
      /new since (yesterday|\w+day|[A-Z][a-z]{2} \d{1,2}|\d{1,2}:\d{2} [AP]M)$/.test(state.pill ?? ''),
    JSON.stringify({ pill: state.pill }),
  );
  record(
    'exactly the papers that arrived since carry the dot',
    JSON.stringify(state.fresh) === JSON.stringify(state.rows.filter((id) => expected.includes(id))) &&
      state.fresh.length > 0,
    `${state.fresh.length} of ${state.rows.length} rows`,
  );

  await back.page.locator('.new-since').click();
  const narrowed = await settled(
    () => feedState(back.page),
    (value) => value.chips.some((chip) => chip.startsWith('New since')),
  );
  record(
    'the count links to just those papers, as a filter that can be taken off',
    new URL(back.page.url()).searchParams.get('new') === '1' &&
      narrowed.total === count &&
      narrowed.pill === null &&
      narrowed.chips.some((chip) => chip.startsWith('New since')),
    JSON.stringify({ total: narrowed.total, count, chips: narrowed.chips }),
  );
  // The comparison point holds for the whole visit: a second page still knows.
  await open(back.page, '/');
  const again = await feedState(back.page);
  record('the count is still there on the next page of the same visit', again.pill === state.pill, String(again.pill));
  await back.context.close();

  const unzoned = await reader(browser, { last: since, zone: null });
  await open(unzoned.page, '/');
  const plain = await feedState(unzoned.page);
  record(
    'without a time zone the day is not guessed',
    /new since your last visit$/.test(plain.pill ?? ''),
    String(plain.pill),
  );
  await unzoned.context.close();

  // Here forty minutes ago, and nothing in a local corpus arrived in the last forty minutes.
  const recent = await reader(browser, { last: Date.now() - 40 * MINUTE });
  await open(recent.page, '/');
  const quiet = await feedState(recent.page);
  record('nothing is called new when nothing arrived since', quiet.pill === null && quiet.fresh.length === 0);
  await open(recent.page, '/?new=1');
  const none = await feedState(recent.page);
  record(
    'asking for the new papers then shows an empty list, not everything',
    none.rows.length === 0 && none.chips.some((chip) => chip.startsWith('New since')),
    JSON.stringify({ rows: none.rows.length, chips: none.chips }),
  );
  await recent.context.close();

  const first = await reader(browser, {});
  await open(first.page, '/?new=1');
  const fresh = await feedState(first.page);
  const visit = (await first.context.cookies()).find((entry) => entry.name === 'rs-visit');
  record(
    'a first visit marks nothing, ignores ?new=1 and starts the clock',
    fresh.pill === null && fresh.fresh.length === 0 && fresh.rows.length > 0 && visit !== undefined && visit.httpOnly,
    JSON.stringify({ rows: fresh.rows.length, cookie: visit?.value }),
  );
  await first.context.close();
}

const rowLook = (page, id) =>
  page.evaluate((paperId) => {
    const row = [...document.querySelectorAll('li.row[data-paper-id]')].find(
      (candidate) => candidate.dataset.paperId === paperId,
    );
    if (!row) return null;
    const title = row.querySelector('.title');
    const seen = row.querySelector('.seen');
    return {
      opened: row.classList.contains('opened'),
      current: row.getAttribute('aria-current') === 'true',
      color: getComputedStyle(title).color,
      mark: seen ? getComputedStyle(seen).display !== 'none' : null,
    };
  }, id);

async function probeOpened(browser, keeper, items) {
  const seen = new Set((await api(keeper, '/api/me/seen/ids')).body?.ids ?? []);
  // Not the first row: with the preview pane on it is the selected one, which keeps its
  // full title on purpose.
  let target = items.slice(1).find((item) => seen.has(item.id))?.id ?? null;
  if (target === null) {
    target = items[2].id;
    await api(keeper, '/api/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ events: [{ event: 'click', paper_id: target, surface: 'smoke' }] }),
    });
  }
  const untouched = items.slice(1).find((item) => !seen.has(item.id) && item.id !== target)?.id;

  const on = await reader(browser, {});
  await open(on.page, '/');
  const marked = await rowLook(on.page, target);
  const plain = untouched ? await rowLook(on.page, untouched) : null;
  record(
    'a paper the reader opened is marked Opened and its title steps back',
    marked?.opened === true && marked.mark === true && plain !== null && plain.mark === false && marked.color !== plain.color,
    JSON.stringify({ marked, plain }),
  );
  await on.context.close();

  const off = await reader(browser, { prefs: { opened: 'off' } });
  await open(off.page, '/');
  const quiet = await rowLook(off.page, target);
  const other = untouched ? await rowLook(off.page, untouched) : null;
  record(
    'with the setting off the same row looks like any other',
    quiet?.opened === true && quiet.mark === false && other !== null && quiet.color === other.color,
    JSON.stringify({ quiet, other }),
  );
  await off.context.close();

  const table = await reader(browser, { prefs: { view: 'table', split: 'off' } });
  await open(table.page, '/');
  const tick = await table.page.evaluate((paperId) => {
    const row = [...document.querySelectorAll('li.row[data-paper-id]')].find(
      (candidate) => candidate.dataset.paperId === paperId,
    );
    const before = getComputedStyle(row.querySelector('.title'), '::before');
    const seenBox = row.querySelector('.seen').getBoundingClientRect();
    return { drawn: before.content !== 'none' && before.borderBottomWidth !== '0px', clipped: seenBox.width <= 1 };
  }, target);
  record('in the table the mark is a drawn tick and the word is kept for screen readers', tick.drawn && tick.clipped, JSON.stringify(tick));
  await table.context.close();

  if (!untouched) {
    record('a row to open by keyboard exists', false, 'every row on the first page was already opened');
    return;
  }
  // Presses: beacons are answered here so the account's trail is left as it was.
  const keys = await reader(browser, {});
  const beacons = [];
  // A beacon's body is a Blob the probe cannot read back; refusing it makes the logger
  // fall back to an ordinary request with the same JSON.
  await keys.context.addInitScript(() => {
    navigator.sendBeacon = () => false;
  });
  await keys.page.route('**/api/events', (route) => {
    beacons.push(...(JSON.parse(route.request().postData() ?? '{}').events ?? []));
    return route.fulfill({ status: 202, contentType: 'application/json', body: '{"stored":0}' });
  });
  await open(keys.page, '/');
  await keys.page.waitForSelector('li.row[aria-current="true"]');
  const firstId = items[0].id;
  const startedOpened = (await rowLook(keys.page, firstId))?.opened;
  record(
    'the paper the pane opens on by itself is not counted as opened',
    startedOpened === seen.has(firstId) || firstId === target,
    JSON.stringify({ startedOpened }),
  );
  const order = await keys.page.evaluate(() =>
    [...document.querySelectorAll('li.row[data-paper-id]')].map((row) => row.dataset.paperId),
  );
  const steps = order.indexOf(untouched);
  for (let step = 0; step < steps; step += 1) await keys.page.keyboard.press('j');
  const landed = await settled(
    () => rowLook(keys.page, untouched),
    (value) => value?.opened === true && value.current,
  );
  record(
    'moving to a paper with the keyboard marks it at once; the one being read keeps its title',
    landed?.opened === true && landed.current && landed.mark === true,
    JSON.stringify(landed),
  );
  const fullColor = landed?.color;
  await keys.page.keyboard.press('k');
  // The title's colour eases, so wait for where it ends up rather than reading mid-way.
  const left = await settled(
    () => rowLook(keys.page, untouched),
    (value) => value?.current === false && value.color === 'rgb(93, 101, 112)',
  );
  record(
    'once the reader moves on, its title steps back',
    left?.current === false && left.color !== fullColor,
    JSON.stringify(left),
  );
  // The logger sends on a short timer; give it that long.
  const logged = await settled(
    () => beacons.filter((event) => event.event === 'click' && event.surface === 'preview'),
    (value) => value.some((event) => event.paper_id === untouched),
    5000,
  );
  record(
    'keyboard moves are recorded as opens from the preview',
    logged.some((event) => event.paper_id === untouched),
    `${logged.length} preview clicks`,
  );
  await keys.context.close();
}

const card = (page) =>
  page.evaluate(() => {
    const root = document.querySelector('[data-setup]');
    if (!root) return null;
    return {
      pressed: [...root.querySelectorAll('[data-setup-field][aria-pressed="true"]')].map((b) => b.dataset.setupField),
      topics: [...root.querySelectorAll('[data-topic]')].map((chip) => chip.dataset.topic),
      save: root.querySelector('[data-setup-save]').disabled,
      tally: root.querySelector('[data-setup-count]').textContent.trim(),
      preset: root.querySelector('[data-setup-preset][aria-pressed="true"]')?.dataset.setupPreset ?? null,
    };
  });

async function probeSetup(browser, savedCount) {
  // An established account on a browser that was never asked: no card, and the answer is
  // remembered so the next render does not ask the API again.
  const fresh = await reader(browser, { setupDone: false });
  await open(fresh.page, '/');
  const shown = (await card(fresh.page)) !== null;
  const remembered = (await fresh.context.cookies()).some((entry) => entry.name === 'rs-setup' && entry.value === 'done');
  record(
    savedCount > 0
      ? 'an account with a reading list is not asked to set up, and the browser remembers'
      : 'an account with nothing saved and no interests gets the card',
    savedCount > 0 ? !shown && remembered : shown,
    JSON.stringify({ shown, remembered, savedCount }),
  );
  await fresh.context.close();

  const asked = await reader(browser, {});
  const puts = [];
  await asked.page.route('**/api/me/interests', (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    puts.push(JSON.parse(route.request().postData() ?? '{}'));
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(puts.at(-1)) });
  });
  await open(asked.page, '/?setup=1');
  const start = await card(asked.page);
  record(
    'a link can ask for the card by name, with nothing chosen and nothing to save',
    start !== null && start.save === true && start.pressed.length === 0 && start.preset === 'classic',
    JSON.stringify(start),
  );
  if (start === null) {
    await asked.context.close();
    return;
  }

  await asked.page.locator('[data-setup-field]').first().click();
  await asked.page.fill('#setup-topic', 'agent evaluation');
  await asked.page.keyboard.press('Enter');
  const chosen = await settled(() => card(asked.page), (value) => value?.topics.length === 1);
  record(
    'a field and a typed topic are both chosen, and adding the topic stays on the page',
    chosen?.pressed.length === 1 &&
      chosen.topics[0] === 'agent evaluation' &&
      chosen.save === false &&
      chosen.tally === '1 field, 1 topic' &&
      new URL(asked.page.url()).searchParams.get('setup') === '1',
    JSON.stringify({ chosen, url: asked.page.url() }),
  );

  await asked.page.locator('[data-setup-preset="dense"]').click();
  const dense = await settled(
    () => asked.page.evaluate(() => document.documentElement.getAttribute('data-view')),
    (value) => value === 'table',
  );
  await asked.page.locator('[data-setup-preset="classic"]').click();
  const classic = await settled(
    () => asked.page.evaluate(() => document.documentElement.getAttribute('data-view')),
    (value) => value === null,
  );
  record('a layout applies to the page behind the card at once, and back', dense === 'table' && classic === null);

  await asked.page.locator('[data-setup-save]').click();
  await asked.page.waitForURL(`${BASE}/for-you`, { timeout: 8000 }).catch(() => {});
  const done = (await asked.context.cookies()).some((entry) => entry.name === 'rs-setup' && entry.value === 'done');
  record(
    'saving sends the choices as interests and opens For you',
    new URL(asked.page.url()).pathname === '/for-you' &&
      puts.length === 1 &&
      puts[0].interests?.length === 2 &&
      puts[0].interests[1] === 'agent evaluation' &&
      done,
    JSON.stringify({ url: asked.page.url(), puts }),
  );
  await asked.context.close();

  const skipper = await reader(browser, { setupDone: false });
  await open(skipper.page, '/?setup=1');
  if ((await card(skipper.page)) !== null) {
    await skipper.page.locator('[data-setup-skip]').click();
    const gone = await settled(() => card(skipper.page), (value) => value === null);
    const kept = (await skipper.context.cookies()).some((entry) => entry.name === 'rs-setup' && entry.value === 'done');
    const focus = await skipper.page.evaluate(() => document.activeElement?.id);
    record(
      'Not now takes the card away, moves focus to the page and is remembered',
      gone === null && kept && focus === 'main' && !new URL(skipper.page.url()).searchParams.has('setup'),
      JSON.stringify({ kept, focus, url: skipper.page.url() }),
    );
  } else {
    record('Not now takes the card away, moves focus to the page and is remembered', false, 'no card to dismiss');
  }
  await skipper.context.close();

  const phone = await reader(browser, { width: 390, height: 844, last: Date.now() - 400 * 24 * 60 * MINUTE });
  await open(phone.page, '/?setup=1');
  const narrow = await phone.page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    title: document.querySelector('.list-title').getBoundingClientRect().height,
    pill: document.querySelector('.new-since')?.getBoundingClientRect().height ?? null,
    field: document.querySelector('[data-setup-field]')?.getBoundingClientRect().height ?? null,
  }));
  record(
    'on a phone the card and the heading fit the screen and the controls are finger-sized',
    narrow.overflow === 0 && narrow.title < 40 && (narrow.pill === null || narrow.pill >= 28) && (narrow.field ?? 0) >= 32,
    JSON.stringify(narrow),
  );
  await phone.context.close();
}

const headState = (page) =>
  page.evaluate(() => ({
    picks: [...document.querySelectorAll('.pick summary')].map((summary) =>
      summary.textContent.replace(/\s+/g, ' ').trim(),
    ),
    open: [...document.querySelectorAll('.pick')].map((pick) => pick.open),
    chips: [...document.querySelectorAll('.chips .chip')].map((chip) => chip.textContent.trim()),
    chipsInToolbar: document.querySelector('.toolbar .chips') !== null,
    count: document.querySelector('.filter-count')?.textContent?.trim() ?? null,
    query: Object.fromEntries(new URLSearchParams(location.search)),
  }));

// The two menus beside the heading: how far back the list looks and what order it is in.
// Each choice is a link to the list as rendered with one setting changed, so nothing else
// the reader had set - in the address or in their saved defaults - is lost on the way.
async function probeHeading(browser) {
  const plain = await reader(browser, {});
  await open(plain.page, '/?topic=nlp&days=30&page=2');
  const before = await headState(plain.page);
  record(
    'the heading names the window and the order the list is showing',
    before.picks[0] === 'Last 30 days' && before.picks[1] === 'Newest',
    JSON.stringify(before.picks),
  );
  record(
    'the window and the order are not repeated as chips, and the chips sit in the toolbar',
    before.chipsInToolbar &&
      before.chips.length > 0 &&
      !before.chips.some((chip) => /^Last \d+ days|^Sorted|Most cited|Newest/.test(chip)),
    JSON.stringify(before.chips),
  );
  record('a window in the address still counts as a filter in use', before.count === '2', String(before.count));

  await plain.page.locator('.pick summary').nth(1).click();
  await plain.page.locator('.pick summary').nth(0).click();
  const swapped = await headState(plain.page);
  record(
    'opening one menu closes the other',
    swapped.open[0] === true && swapped.open[1] === false,
    JSON.stringify(swapped.open),
  );
  await plain.page.keyboard.press('Escape');
  const escaped = await headState(plain.page);
  await plain.page.locator('.pick summary').nth(1).click();
  await plain.page.locator('h1').first().click();
  const outside = await headState(plain.page);
  record(
    'Escape and a press outside both close an open menu',
    escaped.open.every((value) => !value) && outside.open.every((value) => !value),
    JSON.stringify({ escaped: escaped.open, outside: outside.open }),
  );

  await plain.page.locator('.pick summary').nth(1).click();
  await plain.page.locator('.pick-menu a', { hasText: 'Most cited' }).click();
  await plain.page.waitForURL(/sort=citations/, { timeout: 8000 }).catch(() => {});
  const sorted = await headState(plain.page);
  record(
    'choosing an order keeps the topic and the window and goes back to the first page',
    sorted.query.sort === 'citations' &&
      sorted.query.topic === 'nlp' &&
      sorted.query.days === '30' &&
      sorted.query.page === undefined &&
      sorted.picks[1] === 'Most cited',
    JSON.stringify({ query: sorted.query, picks: sorted.picks }),
  );
  await plain.page.locator('.pick summary').nth(0).click();
  await plain.page.locator('.pick-menu a', { hasText: 'Last 90 days' }).click();
  await plain.page.waitForURL(/days=90/, { timeout: 8000 }).catch(() => {});
  const widened = await headState(plain.page);
  record(
    'choosing a window keeps the topic and the order',
    widened.query.days === '90' && widened.query.sort === 'citations' && widened.query.topic === 'nlp',
    JSON.stringify(widened.query),
  );
  await plain.context.close();

  // A reader whose saved defaults shape the bare feed: the menus show those defaults, and a
  // choice spells the rest out, since an address that names a filter no longer gets them.
  const kept = await reader(browser, {});
  await kept.context.addCookies([
    cookie('rs-feed-defaults', encodeURIComponent(JSON.stringify({ sort: 'citations', days: '30', topic: '' }))),
  ]);
  await open(kept.page, '/');
  const defaults = await headState(kept.page);
  record(
    'saved defaults show in the heading on the bare feed',
    defaults.picks[0] === 'Last 30 days' && defaults.picks[1] === 'Most cited',
    JSON.stringify(defaults.picks),
  );
  await kept.page.locator('.pick summary').nth(0).click();
  await kept.page.locator('.pick-menu a', { hasText: 'Last 7 days' }).click();
  await kept.page.waitForURL(/days=7/, { timeout: 8000 }).catch(() => {});
  const narrowed = await headState(kept.page);
  record(
    'choosing a window keeps the saved order',
    narrowed.query.days === '7' && narrowed.query.sort === 'citations' && narrowed.picks[1] === 'Most cited',
    JSON.stringify({ query: narrowed.query, picks: narrowed.picks }),
  );
  await open(kept.page, '/');
  await kept.page.locator('.pick summary').nth(1).click();
  await kept.page.locator('.pick-menu a', { hasText: 'Newest' }).click();
  await kept.page.waitForURL(/\?/, { timeout: 8000 }).catch(() => {});
  const newest = await headState(kept.page);
  record(
    'choosing Newest over a saved order gives Newest, with the saved window kept',
    newest.picks[1] === 'Newest' && newest.picks[0] === 'Last 30 days' && newest.query.days === '30',
    JSON.stringify({ query: newest.query, picks: newest.picks }),
  );
  await kept.context.close();

  const phone = await reader(browser, { width: 390, height: 844 });
  await open(phone.page, '/?days=30');
  await phone.page.locator('.pick summary').nth(1).click();
  const box = await phone.page.evaluate(() => {
    const menu = document.querySelector('.pick[open] .pick-menu')?.getBoundingClientRect();
    return menu
      ? { left: Math.round(menu.left), right: Math.round(menu.right), wide: document.documentElement.scrollWidth }
      : null;
  });
  record(
    'on a phone an open menu stays inside the screen',
    box !== null && box.left >= 0 && box.right <= 390 && box.wide <= 390,
    JSON.stringify(box),
  );
  await phone.context.close();
}

let browser;
let keeper = null;
let interests = null;
const putInterests = (page, list) =>
  api(page, '/api/me/interests', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ interests: list }),
  });
try {
  await waitForServer();
  browser = await chromium.launch();
  // One page kept open for the whole run, to read the account through and to restore it.
  const context = await browser.newContext();
  await context.addCookies([cookie('rs-setup', 'done')]);
  keeper = await context.newPage();
  await keeper.goto(`${BASE}/about`, { waitUntil: 'load' });
  const feed = await api(keeper, '/api/papers?limit=20&days=7');
  const items = feed.body?.items ?? [];
  if (items.length < 5) throw new Error('need a week of papers in the local corpus to run');
  const saved = (await api(keeper, '/api/me/saved/ids')).body?.ids ?? [];
  const held = (await api(keeper, '/api/me/interests')).body?.interests ?? [];
  if (held.length > 0) {
    interests = held;
    await putInterests(keeper, []);
  }
  await probeNew(browser, items);
  await probeOpened(browser, keeper, items);
  await probeSetup(browser, saved.length);
  await probeHeading(browser);
} catch (error) {
  record('probe run', false, error instanceof Error ? error.message : String(error));
} finally {
  if (keeper && interests !== null) await putInterests(keeper, interests).catch(() => {});
  await browser?.close();
  server.kill('SIGTERM');
}

const failures = results.filter(([, ok]) => !ok).length;
console.log(
  failures === 0
    ? `feed-smoke: ${results.length}/${results.length} probes green`
    : `feed-smoke: ${failures} of ${results.length} probes FAILED`,
);
process.exit(failures === 0 ? 0 : 1);
