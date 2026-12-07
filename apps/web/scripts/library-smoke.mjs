// Probe the reading list against the built site: the status buttons on a row and in the
// preview pane, where a row goes when its status changes, the counts on the tabs and
// shelves, Undo, the tags-and-note editor, the keyboard stepping over the closed Done
// shelf, and the table's status column - and the same paper's card on its own page, which
// shows and hides with the page's save button. None of this shows in a screenshot at rest.
//
// Run after `pnpm build`, with the API up:
//   node scripts/library-smoke.mjs
// Exits 1 on any FAIL. It saves three papers of its own under a tag made for the run,
// works only on the list narrowed to that tag - so whatever else the account has saved is
// neither counted nor touched - and removes them again at the end, pass or fail.

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('..', import.meta.url));
const PORT = 4392;
const BASE = `http://127.0.0.1:${PORT}`;

const results = [];
function record(name, ok, note = '') {
  results.push([name, ok, note]);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${note ? ` - ${note}` : ''}`);
}

try {
  await fetch(BASE, { redirect: 'manual' });
  console.error(`library-smoke: something already answers on ${BASE} - kill it first (lsof -ti :${PORT})`);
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


const TAG = `smoke-${Date.now().toString(36)}`;
const LIST = `${BASE}/saved?tag=${TAG}`;

const api = (page, path, init) =>
  page.evaluate(
    async ([url, options]) => {
      const response = await fetch(url, options);
      return { ok: response.ok, status: response.status, body: await response.json().catch(() => null) };
    },
    [path, init ?? {}],
  );

const patchSave = (page, id, body) =>
  api(page, `/api/papers/${id}/save`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

async function seed(page) {
  const [feed, saved] = await Promise.all([
    api(page, '/api/papers?limit=40&days=365'),
    api(page, '/api/me/saved/ids'),
  ]);
  const taken = new Set(saved.body?.ids ?? []);
  const ids = (feed.body?.items ?? []).map((item) => item.id).filter((id) => !taken.has(id)).slice(0, 3);
  if (ids.length < 3) throw new Error('need three unsaved papers in the local corpus to run');
  // Saved in reverse so the default order (recently saved first) is ids[0], [1], [2].
  for (const id of [...ids].reverse()) await api(page, `/api/papers/${id}/save`, { method: 'POST' });
  await patchSave(page, ids[0], { status: 'reading', tags: [TAG] });
  await patchSave(page, ids[1], { status: 'to-read', tags: [TAG] });
  await patchSave(page, ids[2], { status: 'to-read', tags: [TAG] });
  return ids;
}

async function cleanup(page, ids) {
  for (const id of ids) await api(page, `/api/papers/${id}/save`, { method: 'DELETE' });
  await api(page, '/api/me', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prefs: null }),
  });
}

/** What the page shows, by paper id. Ids are compared in code, never put in a selector. */
const state = (page) =>
  page.evaluate(() => {
    const rows = [...document.querySelectorAll('li[data-paper-id]')];
    const shelfOf = (row) => row.closest('[data-status-section]')?.dataset.statusSection ?? null;
    const counts = {};
    for (const node of document.querySelectorAll('.tabs [data-count-for]')) {
      counts[node.dataset.countFor] = Number(node.textContent);
    }
    const shelfCounts = {};
    for (const node of document.querySelectorAll('[data-status-section] [data-count-for]')) {
      shelfCounts[node.dataset.countFor] = Number(node.textContent);
    }
    const block = document.querySelector('[data-preview-pane] [data-library-for]');
    return {
      order: rows.map((row) => row.dataset.paperId),
      shelves: Object.fromEntries(rows.map((row) => [row.dataset.paperId, shelfOf(row)])),
      hidden: rows.filter((row) => row.hidden).map((row) => row.dataset.paperId),
      status: Object.fromEntries(
        rows.map((row) => [
          row.dataset.paperId,
          row.querySelector('.lib-status [aria-pressed="true"]')?.dataset.setStatus ?? null,
        ]),
      ),
      counts,
      shelfCounts,
      doneShelf: (() => {
        const shelf = document.querySelector('[data-status-section="done"]');
        return shelf ? { hidden: shelf.hidden, open: shelf.open } : null;
      })(),
      message: document.querySelector('[data-library-message]')?.textContent ?? '',
      toastOpen: document.querySelector('[data-library-toast]')?.hasAttribute('data-open') ?? false,
      undo: !(document.querySelector('[data-library-undo]')?.hidden ?? true),
      shown: document.querySelector('[data-preview-of]')?.dataset.previewOf ?? null,
      current: document.querySelector('li[aria-current="true"]')?.dataset.paperId ?? null,
      pane: block
        ? {
            for: block.dataset.libraryFor,
            status: block.querySelector('[aria-pressed="true"]')?.dataset.setStatus ?? null,
            tags: [...block.querySelectorAll('.lib-tag')].map((tag) => tag.textContent),
            note: block.querySelector('.pv-library-note')?.textContent ?? null,
          }
        : null,
      none: !(document.querySelector('[data-library-none]')?.hidden ?? true),
      focus: document.activeElement?.getAttribute('data-library-undo') !== null ? 'undo' : document.activeElement?.tagName,
    };
  });

/** The row for a paper, as a locator, without building a selector from its id. */
const rowOf = (page, id) => page.locator('li[data-paper-id]').filter({ has: page.locator(`a.title[href="/papers/${id}"]`) });

const stored = async (page) => {
  const list = await api(page, `/api/me/saved?tag=${TAG}`);
  return Object.fromEntries((list.body?.items ?? []).map((item) => [item.id, item]));
};

async function probeGrouped(browser, ids) {
  const [reading, first, second] = ids;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.goto(LIST, { waitUntil: 'load' });

  const arrived = await settled(() => state(page), (value) => value.pane !== null);
  record(
    'the All tab is three shelves with their counts, and Done is not shown while it is empty',
    arrived.shelves[reading] === 'reading' && arrived.shelves[first] === 'to-read' &&
      arrived.shelves[second] === 'to-read' && arrived.counts['to-read'] === 2 &&
      arrived.counts.reading === 1 && arrived.counts.done === 0 &&
      arrived.shelfCounts['to-read'] === 2 && arrived.doneShelf?.hidden === true,
    JSON.stringify({ shelves: arrived.shelves, counts: arrived.counts, done: arrived.doneShelf }),
  );
  record(
    'the pane opens on the first paper with its status and tags under the actions',
    arrived.shown === reading && arrived.pane?.for === reading && arrived.pane.status === 'reading' &&
      arrived.pane.tags.includes(TAG),
    JSON.stringify(arrived.pane),
  );

  // A status press on a row: the paper goes to its new shelf and everything follows.
  await rowOf(page, first).locator('[data-set-status="done"]').click();
  const moved = await settled(() => state(page), (value) => value.shelves[first] === 'done');
  const afterMove = await stored(page);
  record(
    'marking a paper Done moves it to the Done shelf and the counts follow',
    moved.shelves[first] === 'done' && moved.status[first] === 'done' &&
      moved.counts['to-read'] === 1 && moved.counts.done === 1 && moved.shelfCounts.done === 1 &&
      moved.doneShelf?.hidden === false && moved.doneShelf.open === false,
    JSON.stringify({ shelves: moved.shelves, counts: moved.counts, done: moved.doneShelf }),
  );
  record(
    'the change is stored, announced, and offered back',
    afterMove[first]?.status === 'done' && moved.toastOpen && moved.undo &&
      moved.message.startsWith('Moved to Done') && moved.focus === 'undo',
    `stored ${afterMove[first]?.status}, message "${moved.message}", focus ${moved.focus}`,
  );

  // The Done shelf is closed: the keyboard walks past what is inside it.
  await page.locator('main h1').click();
  await page.keyboard.press('j');
  const stepped = await settled(() => state(page), (value) => value.shown === second);
  record(
    'j steps from the Reading shelf to the next visible paper, past the closed Done shelf',
    stepped.shown === second && stepped.current === second,
    `shown ${stepped.shown}, expected ${second}`,
  );

  await page.locator('[data-library-undo]').click();
  const undone = await settled(() => state(page), (value) => value.shelves[first] === 'to-read');
  const afterUndo = await stored(page);
  record(
    'Undo puts the paper back where it was, in the list and in the account',
    undone.shelves[first] === 'to-read' && undone.order.indexOf(first) < undone.order.indexOf(second) &&
      undone.counts['to-read'] === 2 && undone.counts.done === 0 && undone.doneShelf?.hidden === true &&
      afterUndo[first]?.status === 'to-read' && !undone.undo,
    JSON.stringify({ order: undone.order, counts: undone.counts, stored: afterUndo[first]?.status }),
  );

  // The same control under the previewed paper.
  await rowOf(page, second).click({ position: { x: 6, y: 6 } });
  await settled(() => state(page), (value) => value.pane?.for === second);
  await page.locator('[data-preview-pane] [data-library-for] [data-set-status="reading"]').click();
  const fromPane = await settled(() => state(page), (value) => value.shelves[second] === 'reading');
  record(
    'a status pressed in the pane moves the row and stays lit in both places',
    fromPane.shelves[second] === 'reading' && fromPane.status[second] === 'reading' &&
      fromPane.pane?.status === 'reading' && fromPane.shown === second &&
      fromPane.order[0] === second,
    JSON.stringify({ shelves: fromPane.shelves, pane: fromPane.pane, order: fromPane.order }),
  );
  await patchSave(page, second, { status: 'to-read' });

  // The editor: one dialog for the page, opened from a row.
  await page.goto(LIST, { waitUntil: 'load' });
  await settled(() => state(page), (value) => value.pane !== null);
  await rowOf(page, first).locator('[data-edit-library]').click();
  await page.locator('.library-card').waitFor({ state: 'visible', timeout: 8000 });
  const focused = await page.evaluate(() => document.activeElement?.tagName);
  await page.keyboard.press('Escape');
  await page.locator('.library-card').waitFor({ state: 'hidden', timeout: 4000 });
  const backOn = await page.evaluate(() => document.activeElement?.hasAttribute('data-edit-library') ?? false);
  record(
    'the edit button opens the editor on its tags field, and Escape closes it and hands focus back',
    focused === 'INPUT' && backOn,
    `focused ${focused}, focus returned: ${backOn}`,
  );

  await rowOf(page, first).locator('[data-edit-library]').click();
  await page.locator('.library-card').waitFor({ state: 'visible', timeout: 8000 });
  await page.locator('.library-card input').fill(`${TAG}, smoke extra`);
  await page.locator('.library-card textarea').fill('Read section 3 <b>first</b>');
  await page.locator('.library-card button[type="submit"]').click();
  await page.locator('.library-card').waitFor({ state: 'hidden', timeout: 6000 });
  const edited = await page.evaluate((href) => {
    const row = [...document.querySelectorAll('li[data-paper-id]')].find((item) =>
      item.querySelector(`a.title[href="${href}"]`),
    );
    const mark = row?.querySelector('.lib-note');
    return {
      chips: [...(row?.querySelectorAll('.lib-tag') ?? [])].map((chip) => chip.textContent),
      note: mark ? { hidden: mark.hidden, title: mark.title } : null,
      bold: row?.querySelector('b') !== null,
      message: document.querySelector('[data-library-message]')?.textContent ?? '',
    };
  }, `/papers/${first}`);
  const afterEdit = await stored(page);
  record(
    'saving the editor stores the tags and note and shows them on the row, as text',
    edited.chips.includes('smoke extra') && edited.note?.hidden === false &&
      edited.note.title === 'Read section 3 <b>first</b>' && !edited.bold &&
      afterEdit[first]?.note === 'Read section 3 <b>first</b>' &&
      afterEdit[first]?.tags.includes('smoke extra') && edited.message === 'Saved your tags and note',
    JSON.stringify({ edited, stored: { tags: afterEdit[first]?.tags, note: afterEdit[first]?.note } }),
  );
  await rowOf(page, first).click({ position: { x: 6, y: 6 } });
  const paneNote = await settled(() => state(page), (value) => value.pane?.for === first);
  record(
    'the pane shows the same tags and the whole note',
    paneNote.pane?.note === 'Read section 3 <b>first</b>' && paneNote.pane.tags.includes('smoke extra'),
    JSON.stringify(paneNote.pane),
  );
  await patchSave(page, first, { tags: [TAG], note: null });
  await context.close();
}

async function probeFiltered(browser, ids) {
  const [, first, second] = ids;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.goto(`${LIST}&status=to-read`, { waitUntil: 'load' });
  const arrived = await settled(() => state(page), (value) => value.shown !== null);
  record(
    'a status tab is one list of that status, previewing its first paper',
    arrived.order.length === 2 && arrived.shown === first && arrived.counts['to-read'] === 2,
    JSON.stringify({ order: arrived.order, shown: arrived.shown }),
  );

  await rowOf(page, first).locator('[data-set-status="reading"]').click();
  const gone = await settled(() => state(page), (value) => value.hidden.includes(first) && value.shown === second, 6000);
  record(
    'a paper that leaves the tab collapses out, and the pane moves on to the next one',
    gone.hidden.includes(first) && gone.shown === second && gone.counts['to-read'] === 1 &&
      gone.counts.reading === 2 && gone.undo,
    JSON.stringify({ hidden: gone.hidden, shown: gone.shown, counts: gone.counts }),
  );

  await page.locator('[data-library-undo]').click();
  const back = await settled(() => state(page), (value) => !value.hidden.includes(first));
  record(
    'Undo brings it back in the same place',
    back.hidden.length === 0 && back.order[0] === first && back.counts['to-read'] === 2,
    JSON.stringify({ hidden: back.hidden, order: back.order, counts: back.counts }),
  );

  await rowOf(page, first).locator('[data-set-status="done"]').click();
  await settled(() => state(page), (value) => value.hidden.includes(first), 6000);
  await rowOf(page, second).locator('[data-set-status="done"]').click();
  const empty = await settled(() => state(page), (value) => value.none, 6000);
  record(
    'when the last paper leaves, the tab says there is nothing left and the pane closes',
    empty.none && empty.hidden.length === 2 && empty.shown === null,
    JSON.stringify({ none: empty.none, hidden: empty.hidden, shown: empty.shown }),
  );
  await patchSave(page, first, { status: 'to-read' });
  await patchSave(page, second, { status: 'to-read' });
  await context.close();
}

async function probeLayouts(browser) {
  // The table: a status column that lines up, under a label, with the names in tooltips.
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.addInitScript(() =>
    localStorage.setItem('rs-prefs', JSON.stringify({ v: 2, view: 'table', split: 'off' })),
  );
  const page = await context.newPage();
  await page.goto(LIST, { waitUntil: 'load' });
  await page.waitForTimeout(400);
  const table = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('ul[data-views] li.row')];
    const lefts = new Set(rows.map((row) => Math.round(row.querySelector('.lib-status').getBoundingClientRect().left)));
    const label = document.querySelector('.table-head .c-status');
    const control = rows[0]?.querySelector('.lib-status');
    return {
      rows: rows.length,
      columns: lefts.size,
      labelShown: label ? getComputedStyle(label).display !== 'none' : false,
      labelLeft: label ? Math.round(label.getBoundingClientRect().left) : null,
      controlLeft: control ? Math.round(control.getBoundingClientRect().left) : null,
      names: control ? getComputedStyle(control.querySelector('.lbl')).display : null,
      tallest: Math.max(...rows.map((row) => Math.round(row.getBoundingClientRect().height))),
      named: [...(control?.querySelectorAll('button') ?? [])].every((button) => button.getAttribute('aria-label')),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  record(
    'the table has a Status column: one line per paper, controls aligned under the label',
    table.rows === 3 && table.columns === 1 && table.labelShown &&
      Math.abs(table.labelLeft - table.controlLeft) <= 2 && table.names === 'none' && table.named &&
      table.tallest < 56 && table.overflow === 0,
    JSON.stringify(table),
  );
  await context.close();

  // A phone: no pane, no sideways scroll, buttons a finger can hit.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const small = await phone.newPage();
  await small.goto(LIST, { waitUntil: 'load' });
  await small.waitForTimeout(400);
  const narrow = await small.evaluate(() => {
    const button = document.querySelector('.lib-status button');
    return {
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      height: button ? Math.round(button.getBoundingClientRect().height) : 0,
      pane: getComputedStyle(document.querySelector('[data-preview-pane]')).display,
      h1: document.querySelectorAll('h1').length,
      title: document.title,
    };
  });
  record(
    'on a phone the list fits the screen, the status buttons are finger-sized and there is no pane',
    narrow.overflow === 0 && narrow.height >= 32 && narrow.pane === 'none' && narrow.h1 === 1 &&
      narrow.title.includes('Reading list'),
    JSON.stringify(narrow),
  );
  await phone.close();
}

// The paper page: the reading-list card is the same record the list shows, driven by the
// same controller, and it follows the page's save button. Run last - it removes a paper
// and saves it again, which drops the tag the other probes find their rows by.
async function probePaperPage(browser, ids) {
  const id = ids[1];
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.goto(`${BASE}/papers/${id}`, { waitUntil: 'load' });
  await page.waitForTimeout(400);

  const card = () =>
    page.evaluate(() => {
      const box = document.querySelector('[data-library-card]');
      if (!box) return null;
      return {
        shown: !box.hidden && getComputedStyle(box).display !== 'none',
        status: box.querySelector('button[aria-pressed="true"]')?.dataset.setStatus ?? null,
        tags: [...box.querySelectorAll('[data-library-tags] .lib-tag')].map((chip) => chip.textContent.trim()),
        tagsShown: !box.querySelector('[data-library-tags]').hidden,
        note: box.querySelector('[data-library-note]').hidden
          ? null
          : box.querySelector('[data-library-note]').textContent.trim(),
        noteMarkup: box.querySelector('[data-library-note] b') !== null,
        edit: box.querySelector('[data-edit-library]').textContent.trim(),
        message: document.querySelector('[data-library-message]')?.textContent ?? '',
        saved: document.querySelector('.actions button[data-save]')?.getAttribute('aria-pressed') ?? null,
      };
    });
  const stored = async () => (await api(page, `/api/me/saved/paper/${id}`)).body;

  const before = await stored();
  const first = await card();
  record(
    'the paper page shows the paper\'s place in the reading list: its status and its tags',
    first !== null && first.shown && first.saved === 'true' && first.status === before?.status &&
      JSON.stringify(first.tags) === JSON.stringify(before?.tags ?? []),
    JSON.stringify({ first, before }),
  );

  // A status the paper does not have yet, pressed in the card.
  const to = before?.status === 'done' ? 'reading' : 'done';
  await page.locator(`[data-library-card] button[data-set-status="${to}"]`).click();
  const moved = await settled(card, (value) => value?.status === to);
  const afterMove = await stored();
  record(
    'pressing a status in the card stores it and says so, with an Undo',
    moved?.status === to && afterMove?.status === to && moved.message.startsWith('Moved to') &&
      (await page.locator('[data-library-undo]').isVisible()),
    JSON.stringify({ card: moved?.status, stored: afterMove?.status, message: moved?.message }),
  );

  // The editor is the reading list's own, loaded on the first press of the button.
  await page.locator('[data-library-card] [data-edit-library]').click();
  await page.locator('.library-card').waitFor({ state: 'visible', timeout: 8000 });
  await page.locator('.library-card input').fill(`${TAG}, paper page`);
  await page.locator('.library-card textarea').fill('From the page <b>itself</b>');
  await page.locator('.library-card button[type="submit"]').click();
  await page.locator('.library-card').waitFor({ state: 'hidden', timeout: 6000 });
  const edited = await card();
  const afterEdit = await stored();
  record(
    'the editor opens from the card and the card shows what it saved, the note as text',
    JSON.stringify(edited?.tags) === JSON.stringify([TAG, 'paper page']) &&
      edited.note === 'From the page <b>itself</b>' && !edited.noteMarkup &&
      edited.edit === 'Edit tags and note' && afterEdit?.note === 'From the page <b>itself</b>',
    JSON.stringify({ edited, stored: afterEdit?.tags }),
  );

  // Removing the paper takes the card away; saving it again brings back an empty one.
  await page.locator('.actions button[data-save]').click();
  const removed = await settled(card, (value) => value?.shown === false);
  await page.locator('.actions button[data-save]').click();
  const again = await settled(card, (value) => value?.shown === true);
  const afterAgain = await stored();
  record(
    'the card goes when the paper is removed and comes back empty when it is saved again',
    removed?.shown === false && removed.saved === 'false' && again?.shown === true &&
      again.status === 'to-read' && again.tags.length === 0 && again.note === null &&
      again.edit === 'Add tags or a note' && afterAgain?.saved === true && afterAgain.status === 'to-read',
    JSON.stringify({ removed: removed?.shown, again, stored: afterAgain }),
  );

  // A reload agrees with what the page was showing.
  await page.reload({ waitUntil: 'load' });
  const reloaded = await card();
  record(
    'a reload renders the same card from the server',
    reloaded?.shown === true && reloaded.status === 'to-read' && reloaded.tags.length === 0,
    JSON.stringify(reloaded),
  );

  // Related work: full rows, and one list at a time when there is more than one.
  const related = await page.evaluate(() => {
    const tabs = [...document.querySelectorAll('[data-rel-tab]')];
    const shown = () =>
      [...document.querySelectorAll('[data-rel-panel]')].filter(
        (panel) => getComputedStyle(panel).display !== 'none',
      ).length;
    const atLoad = shown();
    if (tabs.length > 1) tabs[1].click();
    const rows = [...document.querySelectorAll('[data-rel-panel] li[data-paper-id]')];
    const visible = rows.filter((row) => row.getClientRects().length > 0);
    return {
      tabs: tabs.length,
      panels: document.querySelectorAll('[data-rel-panel]').length,
      atLoad,
      afterPress: shown(),
      selected: tabs.findIndex((tab) => tab.getAttribute('aria-selected') === 'true'),
      rows: rows.length,
      withSave: visible.filter((row) => row.querySelector('button[data-save]')).length,
      withAbstract: visible.filter(
        (row) => getComputedStyle(row.querySelector('.abstract')).display !== 'none',
      ).length,
      visible: visible.length,
    };
  });
  record(
    'related papers are full rows with a save button, one list at a time',
    related.panels === 0 ||
      (related.atLoad === 1 && related.afterPress === 1 && related.visible > 0 &&
        related.withSave === related.visible && related.withAbstract === 0 &&
        (related.tabs < 2 || related.selected === 1)),
    related.panels === 0 ? 'this paper has no related work stored' : JSON.stringify(related),
  );
  await context.close();

  // A phone: the card and the related rows fit the screen.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const small = await phone.newPage();
  await small.goto(`${BASE}/papers/${id}`, { waitUntil: 'load' });
  await small.waitForTimeout(400);
  const narrow = await small.evaluate(() => {
    const button = document.querySelector('[data-library-card] .lib-status button');
    const strip = document.querySelector('[role="tablist"]');
    return {
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      height: button ? Math.round(button.getBoundingClientRect().height) : 0,
      stripLines: strip
        ? new Set([...strip.querySelectorAll('[data-rel-tab]')].map((tab) => Math.round(tab.getBoundingClientRect().top))).size
        : 1,
      h1: document.querySelectorAll('h1').length,
    };
  });
  record(
    'on a phone the paper page fits the screen, the status buttons are finger-sized and the tabs share one line',
    narrow.overflow === 0 && narrow.height >= 32 && narrow.stripLines === 1 && narrow.h1 === 1,
    JSON.stringify(narrow),
  );
  await phone.close();
}

let browser;
let ids = [];
let keeper = null;
try {
  await waitForServer();
  browser = await chromium.launch();
  // One page kept open for the whole run, to seed through and to clean up through.
  const context = await browser.newContext();
  keeper = await context.newPage();
  await keeper.goto(`${BASE}/about`, { waitUntil: 'load' });
  ids = await seed(keeper);
  await probeGrouped(browser, ids);
  await probeFiltered(browser, ids);
  await probeLayouts(browser);
  await probePaperPage(browser, ids);
} catch (error) {
  record('probe run', false, error instanceof Error ? error.message : String(error));
} finally {
  if (keeper && ids.length > 0) await cleanup(keeper, ids).catch(() => {});
  await browser?.close();
  server.kill('SIGTERM');
}

const failures = results.filter(([, ok]) => !ok).length;
console.log(
  failures === 0
    ? `library-smoke: ${results.length}/${results.length} probes green`
    : `library-smoke: ${failures} of ${results.length} probes FAILED`,
);
process.exit(failures === 0 ? 0 : 1);
