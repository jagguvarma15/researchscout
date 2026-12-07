import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { flushEvents } from './events';
import { PREVIEW_SHOWN, ROWS_CHANGED } from './list-events';
import { LAYOUT_EVENT } from './prefs';
import {
  clearPreview,
  initPreviewController,
  previewActive,
  resetPreviewController,
  selectPaper,
} from './preview-controller';

let wide = true;
let fetchMock: ReturnType<typeof vi.fn>;

const IDS = ['arxiv:2611.00001', 'arxiv:2611.00002', 'doi:10.1145/3.4'];

function row(id: string, saved = false, signal = true): string {
  return `
    <li class="row" data-paper-id="${id}">
      <div class="row-head">
        <a class="title" href="/papers/${id}">Title of ${id}</a>
        <span class="save-wrap">
          <button data-save="${id}" aria-pressed="${saved}" aria-label="${saved ? 'Remove from reading list' : 'Save to reading list'}"></button>
        </span>
      </div>
      <p class="tags">
        ${signal ? '<span class="sig"><span class="val">0.42</span></span>' : ''}
        <a class="kw" href="/?keyword=attention">attention</a>
        <button class="dismiss" data-dismiss>Dismiss</button>
      </p>
      <p class="abstract">Abstract of ${id}</p>
    </li>`;
}

function page(rows = IDS.map((id, index) => row(id, index === 1))): string {
  return `
    <input id="field" />
    <div class="split">
      <ul data-views>${rows.join('')}</ul>
      <aside data-preview-pane>
        <p role="status" data-preview-status></p>
        <div data-preview-bar hidden>
          <span data-preview-count></span>
          <button data-preview-prev></button>
          <button data-preview-next></button>
          <button data-preview-close></button>
        </div>
        <div data-preview-body><div data-preview-empty>Pick a paper</div></div>
      </aside>
    </div>`;
}

function fragment(id: string): string {
  return `
    <article class="pv" data-preview-of="${id}">
      <h2 class="pv-title">Preview of ${id}</h2>
      <div data-preview-signal-cell hidden><dd data-preview-signal></dd></div>
      <button data-save="${id}" aria-pressed="false" aria-label="Save to reading list"></button>
    </article>`;
}

function respond(id: string, status = 200): Response {
  return new Response(fragment(id), { status });
}

const body = () => document.querySelector('[data-preview-body]') as HTMLElement;
const currentRow = () => document.querySelector('li[aria-current="true"]') as HTMLElement | null;
const shown = () => body().querySelector('[data-preview-of]')?.getAttribute('data-preview-of');
const param = () => new URL(window.location.href).searchParams.get('p');

async function settle(): Promise<void> {
  // The fetch, its text() and the awaits in between.
  for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Put a page in the document as a navigation would, and let the first selection land. */
async function arrive(html = page(), search = ''): Promise<void> {
  history.replaceState(null, '', `/${search}`);
  document.body.innerHTML = html;
  document.dispatchEvent(new Event('astro:page-load'));
  await settle();
}

function press(target: Element, init: MouseEventInit = {}): MouseEvent {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
  target.dispatchEvent(event);
  return event;
}

function key(target: EventTarget, name: string, init: KeyboardEventInit = {}): void {
  target.dispatchEvent(
    new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init })
  );
}

const title = (id: string) =>
  [...document.querySelectorAll<HTMLAnchorElement>('a.title')].find(
    (link) => link.getAttribute('href') === `/papers/${id}`
  ) as HTMLAnchorElement;

const rowOf = (id: string) => title(id).closest('li') as HTMLElement;

/** A part of the row that is nothing but the row: where a press means "preview this". */
const card = (id: string) => rowOf(id).querySelector('.abstract') as HTMLElement;

const bar = () => document.querySelector('[data-preview-bar]') as HTMLElement;
const tool = (name: 'prev' | 'next' | 'close') =>
  bar().querySelector(`[data-preview-${name}]`) as HTMLElement;
const count = () => bar().querySelector('[data-preview-count]')?.textContent;

function rest(target: Element): void {
  const event = new MouseEvent('pointerover', { bubbles: true });
  Object.defineProperty(event, 'pointerType', { value: 'mouse' });
  target.dispatchEvent(event);
}

function stubMatchMedia() {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation(() => ({ matches: wide, addEventListener: vi.fn() }))
  );
}

beforeAll(() => {
  stubMatchMedia();
  Element.prototype.scrollIntoView = vi.fn();
  document.body.innerHTML = '';
  initPreviewController();
});

beforeEach(() => {
  wide = true;
  stubMatchMedia();
  fetchMock = vi.fn().mockImplementation((url: string) => {
    const id = decodeURI(String(url)).replace('/partials/paper/', '');
    return Promise.resolve(respond(id));
  });
  vi.stubGlobal('fetch', fetchMock);
  resetPreviewController();
  document.documentElement.setAttribute('data-split', 'on');
  document.documentElement.style.overflow = '';
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute('data-split');
});

describe('when the pane is showing', () => {
  it('needs the preference, the width and a pane on the page', async () => {
    await arrive();
    expect(previewActive()).toBe(true);
    wide = false;
    expect(previewActive()).toBe(false);
    wide = true;
    document.documentElement.removeAttribute('data-split');
    expect(previewActive()).toBe(false);
    document.documentElement.setAttribute('data-split', 'on');
    document.querySelector('[data-preview-pane]')?.remove();
    expect(previewActive()).toBe(false);
  });

  it('opens on the first row without touching the address', async () => {
    await arrive();
    expect(currentRow()?.dataset.paperId).toBe(IDS[0]);
    expect(shown()).toBe(IDS[0]);
    expect(param()).toBeNull();
  });

  it('opens on the paper the address names when that paper is in the list', async () => {
    await arrive(page(), `?p=${encodeURIComponent(IDS[2])}`);
    expect(shown()).toBe(IDS[2]);
    expect(currentRow()?.dataset.paperId).toBe(IDS[2]);
  });

  it('ignores a named paper that is not on this page', async () => {
    await arrive(page(), '?p=arxiv:1.1');
    expect(shown()).toBe(IDS[0]);
  });
});

describe('a press on a row', () => {
  it('selects the row, loads its fragment and records it in the address', async () => {
    await arrive();
    press(card(IDS[1]));
    await settle();
    expect(fetchMock).toHaveBeenLastCalledWith(
      `/partials/paper/${IDS[1]}`,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    expect(currentRow()?.dataset.paperId).toBe(IDS[1]);
    expect(document.querySelectorAll('li[aria-current]').length).toBe(1);
    expect(shown()).toBe(IDS[1]);
    expect(param()).toBe(IDS[1]);
    expect(document.querySelector('[data-preview-status]')?.textContent).toBe(
      `Previewing Preview of ${IDS[1]}`
    );
  });

  it('is the whole row: its edge and its byline select as well as its abstract', async () => {
    await arrive();
    press(rowOf(IDS[2]));
    await settle();
    expect(shown()).toBe(IDS[2]);
    press(rowOf(IDS[1]).querySelector('.tags') as HTMLElement);
    await settle();
    expect(shown()).toBe(IDS[1]);
  });

  it('leaves the name a link: a press on it is not claimed and selects nothing', async () => {
    await arrive();
    let claimed = true;
    // jsdom follows an unprevented link press; stop it after the controller has looked.
    title(IDS[1]).addEventListener(
      'click',
      (e) => {
        claimed = e.defaultPrevented;
        e.preventDefault();
      },
      { once: true }
    );
    press(title(IDS[1]));
    await settle();
    expect(claimed).toBe(false);
    expect(shown()).toBe(IDS[0]);
    expect(param()).toBeNull();
  });

  it('leaves the row\'s own controls to themselves', async () => {
    await arrive();
    const other = rowOf(IDS[2]);
    const keyword = other.querySelector('a.kw') as HTMLElement;
    keyword.addEventListener('click', (e) => e.preventDefault(), { once: true });
    press(keyword);
    press(other.querySelector('button[data-save]') as HTMLElement);
    await settle();
    expect(shown()).toBe(IDS[0]);
    expect(currentRow()?.dataset.paperId).toBe(IDS[0]);
  });

  it('gives the pane the saved state and the meter of the row', async () => {
    await arrive();
    press(card(IDS[1]));
    await settle();
    const save = body().querySelector('button[data-save]');
    expect(save?.getAttribute('aria-pressed')).toBe('true');
    expect(save?.getAttribute('aria-label')).toBe('Remove from reading list');
    expect(body().querySelector('[data-preview-signal] .sig .val')?.textContent).toBe('0.42');
    expect(body().querySelector('[data-preview-signal-cell]')?.hasAttribute('hidden')).toBe(false);
  });

  it('leaves the signal cell hidden for a row with no meter', async () => {
    await arrive(page([row(IDS[0], false, false)]));
    expect(body().querySelector('[data-preview-signal-cell]')?.hasAttribute('hidden')).toBe(true);
  });

  it('is not a modified press, which means "somewhere else"', async () => {
    await arrive();
    for (const init of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { button: 1 }]) {
      press(card(IDS[2]), init);
    }
    await settle();
    expect(shown()).toBe(IDS[0]);
  });

  it('is not the end of a text selection inside the row', async () => {
    await arrive();
    const text = card(IDS[2]).firstChild as Text;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 8);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    press(card(IDS[2]));
    await settle();
    expect(shown()).toBe(IDS[0]);
    window.getSelection()?.removeAllRanges();
    press(card(IDS[2]));
    await settle();
    expect(shown()).toBe(IDS[2]);
  });

  it('does nothing while the pane is not showing', async () => {
    await arrive();
    const calls = fetchMock.mock.calls.length;
    wide = false;
    press(card(IDS[1]));
    await settle();
    expect(fetchMock.mock.calls.length).toBe(calls);
    expect(param()).toBeNull();
  });

  it('does not refetch a paper it already holds', async () => {
    await arrive();
    press(card(IDS[1]));
    await settle();
    press(card(IDS[0]));
    await settle();
    expect(shown()).toBe(IDS[0]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('shows only the latest of two quick selections', async () => {
    await arrive();
    let release: (response: Response) => void = () => {};
    fetchMock.mockImplementationOnce(
      () => new Promise<Response>((resolve) => (release = resolve))
    );
    press(card(IDS[1]));
    press(card(IDS[2]));
    await settle();
    release(respond(IDS[1]));
    await settle();
    expect(shown()).toBe(IDS[2]);
    expect(currentRow()?.dataset.paperId).toBe(IDS[2]);
  });

  it('says so, with a way onward, when the fragment cannot be loaded', async () => {
    await arrive();
    fetchMock.mockResolvedValueOnce(new Response('', { status: 502 }));
    press(card(IDS[1]));
    await settle();
    expect(body().querySelector('.pv-failed a')?.getAttribute('href')).toBe(`/papers/${IDS[1]}`);
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    press(card(IDS[2]));
    await settle();
    expect(body().querySelector('.pv-failed a')?.getAttribute('href')).toBe(`/papers/${IDS[2]}`);
  });

  it('shows what the server says for a paper that is gone', async () => {
    await arrive();
    fetchMock.mockResolvedValueOnce(
      new Response('<p class="pv-missing">Nothing is stored</p>', { status: 404 })
    );
    press(card(IDS[1]));
    await settle();
    expect(body().querySelector('.pv-missing')).not.toBeNull();
  });
});

describe('the bar at the top of the pane', () => {
  it('is hidden until a paper is selected and says where in the list that paper is', async () => {
    await arrive(page([]));
    expect(bar().hidden).toBe(true);
    await arrive();
    expect(bar().hidden).toBe(false);
    expect(count()).toBe('1 of 3');
    press(card(IDS[2]));
    await settle();
    expect(count()).toBe('3 of 3');
  });

  it('moves the selection with its buttons, and marks the ends', async () => {
    await arrive();
    expect(tool('prev').getAttribute('aria-disabled')).toBe('true');
    expect(tool('next').getAttribute('aria-disabled')).toBe('false');
    press(tool('next'));
    press(tool('next'));
    await settle();
    expect(shown()).toBe(IDS[2]);
    expect(param()).toBe(IDS[2]);
    expect(tool('next').getAttribute('aria-disabled')).toBe('true');
    // At the end the button is spent: a press on it goes nowhere.
    press(tool('next'));
    await settle();
    expect(shown()).toBe(IDS[2]);
    press(tool('prev'));
    await settle();
    expect(shown()).toBe(IDS[1]);
  });

  it('closes the preview from its button, as Escape does', async () => {
    await arrive();
    press(card(IDS[1]));
    await settle();
    press(tool('close'));
    expect(currentRow()).toBeNull();
    expect(bar().hidden).toBe(true);
    expect(param()).toBeNull();
    expect(body().querySelector('[data-preview-empty]')).not.toBeNull();
  });

  it('keeps its count true when rows leave the list', async () => {
    await arrive();
    press(card(IDS[2]));
    await settle();
    rowOf(IDS[0]).hidden = true;
    document.dispatchEvent(new CustomEvent(ROWS_CHANGED));
    expect(count()).toBe('2 of 2');
  });
});

describe('loading ahead', () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it('fetches the paper a pointer rests on, so the press needs no request', async () => {
    await arrive();
    rest(card(IDS[1]));
    await wait(160);
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // Fetched, not shown: nothing was chosen.
    expect(shown()).toBe(IDS[0]);
    press(card(IDS[1]));
    await settle();
    expect(shown()).toBe(IDS[1]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not fetch for a pointer that only passes over', async () => {
    await arrive();
    rest(card(IDS[1]));
    rest(document.body);
    await wait(160);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('waits for a request already on its way instead of sending it again', async () => {
    await arrive();
    let release: (response: Response) => void = () => {};
    fetchMock.mockImplementationOnce(
      () => new Promise<Response>((resolve) => (release = resolve))
    );
    rest(card(IDS[2]));
    await wait(160);
    press(card(IDS[2]));
    await settle();
    expect(shown()).toBe(IDS[0]);
    release(respond(IDS[2]));
    await settle();
    expect(shown()).toBe(IDS[2]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('fetches the row after the one a key lands on', async () => {
    await arrive();
    key(document.body, 'j');
    await settle();
    expect(shown()).toBe(IDS[1]);
    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual(
      IDS.map((id) => `/partials/paper/${id}`)
    );
  });

  it('is skipped for a reader who asked their browser to save data', async () => {
    vi.stubGlobal('navigator', { ...navigator, connection: { saveData: true } });
    await arrive();
    rest(card(IDS[1]));
    await wait(160);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('the keyboard', () => {
  it('moves down and up the list with j and k and stops at the ends', async () => {
    await arrive();
    key(document.body, 'j');
    await settle();
    expect(shown()).toBe(IDS[1]);
    expect(param()).toBe(IDS[1]);
    key(document.body, 'j');
    key(document.body, 'j');
    await settle();
    expect(shown()).toBe(IDS[2]);
    key(document.body, 'k');
    await settle();
    expect(shown()).toBe(IDS[1]);
    key(document.body, 'k');
    key(document.body, 'k');
    await settle();
    expect(shown()).toBe(IDS[0]);
  });

  it('stays out of the way while typing, with a modifier, or under an open panel', async () => {
    await arrive();
    key(document.getElementById('field') as HTMLElement, 'j');
    key(document.body, 'j', { metaKey: true });
    document.documentElement.style.overflow = 'hidden';
    key(document.body, 'j');
    key(document.body, 'Escape');
    await settle();
    expect(shown()).toBe(IDS[0]);
    expect(currentRow()?.dataset.paperId).toBe(IDS[0]);
  });

  it('closes the preview on Escape and puts the resting text back', async () => {
    await arrive();
    press(card(IDS[1]));
    await settle();
    key(document.body, 'Escape');
    expect(currentRow()).toBeNull();
    expect(body().querySelector('[data-preview-empty]')).not.toBeNull();
    expect(shown()).toBeUndefined();
    expect(param()).toBeNull();
  });

  it('opens the selected paper in full on Enter or o, as a real press on its name', async () => {
    await arrive();
    press(card(IDS[1]));
    await settle();
    for (const name of ['Enter', 'o']) {
      let navigated = false;
      title(IDS[1]).addEventListener(
        'click',
        (e) => {
          navigated = !e.defaultPrevented;
          e.preventDefault();
        },
        { once: true }
      );
      key(document.body, name);
      expect(navigated).toBe(true);
    }
  });

  it('saves the selected paper on s, through the row\'s own button', async () => {
    await arrive();
    press(card(IDS[1]));
    await settle();
    let pressed = 0;
    rowOf(IDS[1]).querySelector('button[data-save]')?.addEventListener('click', () => (pressed += 1));
    key(document.body, 's');
    expect(pressed).toBe(1);
    // The press was on a button, not on the row: the selection stays where it was.
    expect(shown()).toBe(IDS[1]);
  });

  it('dismisses the selected paper on e and moves on', async () => {
    await arrive();
    let pressed = 0;
    rowOf(IDS[0]).querySelector('[data-dismiss]')?.addEventListener('click', () => (pressed += 1));
    key(document.body, 'e');
    await settle();
    expect(pressed).toBe(1);
    expect(shown()).toBe(IDS[1]);
  });

  it('leaves s, e and o alone while typing or with nothing selected', async () => {
    await arrive();
    let pressed = 0;
    for (const button of document.querySelectorAll('button[data-save], [data-dismiss]')) {
      button.addEventListener('click', () => (pressed += 1));
    }
    const field = document.getElementById('field') as HTMLElement;
    for (const name of ['s', 'e', 'o']) key(field, name);
    clearPreview();
    for (const name of ['s', 'e', 'o']) key(document.body, name);
    expect(pressed).toBe(0);
  });

  it('leaves Enter on a focused control to that control', async () => {
    await arrive();
    let pressed = false;
    title(IDS[0]).addEventListener('click', () => (pressed = true), { once: true });
    key(document.querySelector('[data-dismiss]') as HTMLElement, 'Enter');
    expect(pressed).toBe(false);
  });
});

describe('leaving a selection', () => {
  it('moves on to the next row when the selected row is dismissed', async () => {
    await arrive();
    press(currentRow()?.querySelector('[data-dismiss]') as HTMLElement);
    await settle();
    expect(shown()).toBe(IDS[1]);
    expect(param()).toBe(IDS[1]);
  });

  it('moves back to the row before when the last row is dismissed', async () => {
    await arrive();
    press(card(IDS[2]));
    await settle();
    press(currentRow()?.querySelector('[data-dismiss]') as HTMLElement);
    await settle();
    expect(shown()).toBe(IDS[1]);
  });

  it('closes the preview when the only row is dismissed', async () => {
    await arrive(page([row(IDS[0])]));
    press(currentRow()?.querySelector('[data-dismiss]') as HTMLElement);
    expect(currentRow()).toBeNull();
    expect(body().querySelector('[data-preview-empty]')).not.toBeNull();
  });

  it('keeps the preview when another row is dismissed', async () => {
    await arrive();
    press(document.querySelectorAll('[data-dismiss]')[2] as HTMLElement);
    expect(shown()).toBe(IDS[0]);
  });

  it('keeps the paper on screen through an unrelated preference change', async () => {
    await arrive();
    press(card(IDS[2]));
    await settle();
    const calls = fetchMock.mock.calls.length;
    history.replaceState(null, '', '/');
    document.dispatchEvent(new CustomEvent('rs:prefschange'));
    await settle();
    expect(shown()).toBe(IDS[2]);
    expect(fetchMock.mock.calls.length).toBe(calls);
  });

  it('unmarks the row when the split view is turned off', async () => {
    await arrive();
    document.documentElement.removeAttribute('data-split');
    document.dispatchEvent(new CustomEvent('rs:prefschange'));
    expect(currentRow()).toBeNull();
  });

  it('starts over on a new page', async () => {
    await arrive();
    press(card(IDS[2]));
    await settle();
    await arrive(page([row('arxiv:2612.00009')]));
    expect(shown()).toBe('arxiv:2612.00009');
    expect(currentRow()?.dataset.paperId).toBe('arxiv:2612.00009');
  });
});

describe('the exported calls', () => {
  it('selectPaper does nothing while the pane is not showing', async () => {
    await arrive();
    const calls = fetchMock.mock.calls.length;
    wide = false;
    await selectPaper(IDS[2], { url: true });
    expect(fetchMock.mock.calls.length).toBe(calls);
    expect(param()).toBeNull();
  });

  it('clearPreview leaves the address alone unless asked', async () => {
    await arrive();
    press(card(IDS[1]));
    await settle();
    clearPreview();
    expect(param()).toBe(IDS[1]);
    clearPreview({ url: true });
    expect(param()).toBeNull();
  });
});

describe('rows a reader cannot see', () => {
  const shelves = () => `
    <div class="split">
      <section><ul data-views>${row(IDS[0])}</ul></section>
      <details><summary>Done</summary><ul data-views>${row(IDS[1])}</ul></details>
      <ul data-views>${row(IDS[2])}</ul>
      <aside data-preview-pane>
        <p role="status" data-preview-status></p>
        <div data-preview-body><div data-preview-empty>Pick a paper</div></div>
      </aside>
    </div>`;

  it('are stepped over by j and k: a hidden row, and one inside a closed section', async () => {
    await arrive(shelves());
    expect(shown()).toBe(IDS[0]);
    key(document.body, 'j');
    await settle();
    expect(shown()).toBe(IDS[2]);
    key(document.body, 'k');
    await settle();
    expect(shown()).toBe(IDS[0]);
  });

  it('become rows again when their section is opened', async () => {
    await arrive(shelves());
    (document.querySelector('details') as HTMLDetailsElement).open = true;
    key(document.body, 'j');
    await settle();
    expect(shown()).toBe(IDS[1]);
  });

  it('are not opened first on arrival', async () => {
    const rows = IDS.map((id) => row(id));
    await arrive(page(rows).replace('<li class="row"', '<li class="row" hidden'));
    expect(shown()).toBe(IDS[1]);
  });
});

describe('when a script changes the rows', () => {
  it('moves on to the first paper still showing if the selected row was hidden', async () => {
    await arrive();
    expect(shown()).toBe(IDS[0]);
    (currentRow() as HTMLElement).hidden = true;
    document.dispatchEvent(new CustomEvent(ROWS_CHANGED));
    await settle();
    expect(shown()).toBe(IDS[1]);
    expect(param()).toBe(IDS[1]);
  });

  it('closes the preview when no row is left', async () => {
    await arrive(page([row(IDS[0])]));
    (currentRow() as HTMLElement).hidden = true;
    document.dispatchEvent(new CustomEvent(ROWS_CHANGED));
    await settle();
    expect(shown()).toBeUndefined();
    expect(body().textContent).toContain('Pick a paper');
  });

  it('leaves a selection alone while its row is still there, and a closed preview closed', async () => {
    await arrive();
    press(card(IDS[2]));
    await settle();
    const calls = fetchMock.mock.calls.length;
    document.dispatchEvent(new CustomEvent(ROWS_CHANGED));
    await settle();
    expect(shown()).toBe(IDS[2]);
    expect(fetchMock.mock.calls.length).toBe(calls);

    clearPreview({ url: true });
    document.dispatchEvent(new CustomEvent(ROWS_CHANGED));
    await settle();
    expect(shown()).toBeUndefined();
  });
});

describe('telling the page what the pane shows', () => {
  it('announces each paper it puts in the pane, by id', async () => {
    const seen: string[] = [];
    const listen = (event: Event) => seen.push((event as CustomEvent<{ id: string }>).detail.id);
    document.addEventListener(PREVIEW_SHOWN, listen);
    try {
      await arrive();
      press(card(IDS[2]));
      await settle();
    } finally {
      document.removeEventListener(PREVIEW_SHOWN, listen);
    }
    expect(seen).toEqual([IDS[0], IDS[2]]);
  });
});

describe('a list with nothing in it', () => {
  it('stops showing loading lines, since no first paper is coming', async () => {
    const empty = page([]).replace(
      '<div data-preview-empty>',
      '<div data-preview-skeleton></div><div data-preview-empty>',
    );
    await arrive(empty);
    expect(body().querySelector('[data-preview-skeleton]')).toBeNull();
    expect(body().querySelector('[data-preview-empty]')).not.toBeNull();
  });
});

describe('reading in the pane counts as opening', () => {
  // A page that tracks opens renders the hidden mark in every row; one that does not
  // (signed out) has none, and nothing is marked or recorded there.
  const tracked = (id: string, rank: number) =>
    row(id).replace(
      '<li class="row"',
      `<li class="row" data-rank="${rank}"`,
    ).replace('<p class="tags">', '<p class="meta"><span class="seen">Opened</span></p><p class="tags">');
  const beacons = () =>
    (navigator.sendBeacon as unknown as ReturnType<typeof vi.fn>).mock.calls.length;

  beforeEach(() => {
    vi.stubGlobal('navigator', { ...navigator, sendBeacon: vi.fn().mockReturnValue(true) });
  });

  it('marks the row a keyboard move lands on and records it once', async () => {
    await arrive(page(IDS.map((id, index) => tracked(id, index))));
    const second = document.querySelectorAll('li')[1] as HTMLElement;
    // Arriving opens the first row on its own; nobody chose it.
    expect(document.querySelector('li.opened')).toBeNull();

    key(document.body, 'j');
    await settle();
    expect(second.classList.contains('opened')).toBe(true);
    key(document.body, 'k');
    key(document.body, 'j');
    await settle();
    flushEvents();
    expect(beacons()).toBe(1);
    const sent = (navigator.sendBeacon as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    const body = JSON.parse(await (sent[1] as Blob).text()) as { events: unknown[] };
    // Down to the second, back up to the first, down again: two papers, one event each.
    expect(body.events).toEqual([
      { event: 'click', paper_id: IDS[1], rank: 1, surface: 'preview' },
      { event: 'click', paper_id: IDS[0], rank: 0, surface: 'preview' },
    ]);
  });

  it('marks the row a press selects, and records it as read in the preview', async () => {
    await arrive(page(IDS.map((id, index) => tracked(id, index))));
    press(card(IDS[2]));
    await settle();
    expect(rowOf(IDS[2]).classList.contains('opened')).toBe(true);
    flushEvents();
    const sent = (navigator.sendBeacon as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    const body = JSON.parse(await (sent[1] as Blob).text()) as { events: unknown[] };
    expect(body.events).toEqual([{ event: 'click', paper_id: IDS[2], rank: 2, surface: 'preview' }]);
  });

  it('marks and records nothing on a page that does not track opens', async () => {
    await arrive();
    key(document.body, 'j');
    await settle();
    flushEvents();
    expect(document.querySelector('li.opened')).toBeNull();
    expect(beacons()).toBe(0);
  });
});

describe('beside a docked Scout', () => {
  it('lets go of its row when the layout takes the pane away, and picks one again after', async () => {
    await arrive();
    expect(shown()).toBe(IDS[0]);
    expect(currentRow()?.dataset.paperId).toBe(IDS[0]);

    // Scout docked on a window with no room for both: the layout drops the pane.
    document.documentElement.removeAttribute('data-split');
    document.dispatchEvent(new Event(LAYOUT_EVENT));
    await settle();
    expect(previewActive()).toBe(false);
    expect(currentRow()).toBeNull();

    // Undocked: the pane is back and must not sit there empty-handed.
    document.documentElement.setAttribute('data-split', 'on');
    document.dispatchEvent(new Event(LAYOUT_EVENT));
    await settle();
    expect(previewActive()).toBe(true);
    expect(currentRow()?.dataset.paperId).toBe(IDS[0]);
    expect(shown()).toBe(IDS[0]);
  });

  it('leaves a paper already showing alone when the layout changes around it', async () => {
    await arrive();
    key(document.body, 'j');
    await settle();
    expect(shown()).toBe(IDS[1]);
    const fetched = fetchMock.mock.calls.length;

    document.dispatchEvent(new Event(LAYOUT_EVENT));
    await settle();
    expect(shown()).toBe(IDS[1]);
    expect(fetchMock.mock.calls.length).toBe(fetched);
  });
});
