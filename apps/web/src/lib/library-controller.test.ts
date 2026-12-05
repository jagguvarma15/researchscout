import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  applyLibraryEdit,
  initLibraryController,
  libraryEntry,
  libraryIdOf,
  resetLibraryController,
} from './library-controller';
import { PREVIEW_SHOWN, ROWS_CHANGED, SAVE_CHANGED } from './list-events';

const A = 'arxiv:2611.00001';
const B = 'arxiv:2611.00002';
const C = 'doi:10.1145/3.4';

function control(status: string): string {
  return ['to-read', 'reading', 'done']
    .map(
      (key) =>
        `<button type="button" data-set-status="${key}" aria-pressed="${key === status}"></button>`,
    )
    .join('');
}

function row(id: string, status: string, tags: string[] = [], note = ''): string {
  return `
    <li class="row" data-paper-id="${id}">
      <a class="title" href="/papers/${id}">Title of ${id}</a>
      <p class="tags">
        ${tags.map((tag) => `<a class="pill lib-tag" href="/saved?tag=${tag}">${tag}</a>`).join('')}
        <span class="lib-note" title="${note}" ${note ? '' : 'hidden'}></span>
        <span class="lib-tools">
          <span class="lib-status" data-library data-status="${status}"
            data-tags='${JSON.stringify(tags)}' data-note="${note}" data-title="Title of ${id}">
            ${control(status)}
          </span>
          <button class="lib-edit" type="button" data-edit-library></button>
        </span>
      </p>
    </li>`;
}

const TOAST = `
  <div data-library-toast>
    <p role="status" data-library-message></p>
    <button type="button" data-library-undo hidden>Undo</button>
  </div>`;

const TABS = `
  <span data-count-for="to-read">2</span>
  <span data-count-for="reading">1</span>
  <span data-count-for="done">0</span>`;

/** The All tab: three shelves, the empty one hidden, Done a closed details. */
function grouped(): string {
  return `
    ${TABS}
    <div data-library-page data-mode="grouped">
      <section data-status-section="reading">
        <span data-count-for="reading">1</span>
        <ul data-views data-status-list>${row(A, 'reading', ['rl'], 'why')}</ul>
      </section>
      <section data-status-section="to-read">
        <span data-count-for="to-read">2</span>
        <ul data-views data-status-list>${row(B, 'to-read')}${row(C, 'to-read')}</ul>
      </section>
      <details data-status-section="done" hidden>
        <summary>Done <span data-count-for="done">0</span></summary>
        <ul data-views data-status-list></ul>
      </details>
      <div data-library-none hidden></div>
    </div>
    ${TOAST}`;
}

/** The To read tab: one list. */
function filtered(): string {
  return `
    ${TABS}
    <div data-library-page data-mode="filtered" data-filter="to-read">
      <ul data-views data-status-list>${row(B, 'to-read')}${row(C, 'to-read')}</ul>
      <div data-library-none hidden></div>
    </div>
    ${TOAST}`;
}

const rowOf = (id: string) =>
  [...document.querySelectorAll<HTMLElement>('li[data-paper-id]')].find(
    (candidate) => candidate.dataset.paperId === id,
  ) as HTMLElement;
const button = (id: string, status: string, root: ParentNode = rowOf(id)) =>
  root.querySelector(`button[data-set-status="${status}"]`) as HTMLButtonElement;
const pressed = (id: string) =>
  rowOf(id).querySelector('button[aria-pressed="true"]')?.getAttribute('data-set-status');
const shelf = (status: string) =>
  document.querySelector(`[data-status-section="${status}"]`) as HTMLElement;
const shelfIds = (status: string) =>
  [...shelf(status).querySelectorAll<HTMLElement>('li[data-paper-id]')].map(
    (item) => item.dataset.paperId,
  );
const count = (status: string) =>
  [...document.querySelectorAll(`[data-count-for="${status}"]`)].map((node) => node.textContent);
const message = () => document.querySelector('[data-library-message]')?.textContent ?? '';
const toast = () => document.querySelector('[data-library-toast]') as HTMLElement;
const undoButton = () => document.querySelector('[data-library-undo]') as HTMLButtonElement;

// The press awaits the request and then repaints; a macrotask later all of that has run.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function respond(ok: boolean) {
  const mock = vi.fn().mockResolvedValue({ ok });
  vi.stubGlobal('fetch', mock);
  return mock;
}

beforeAll(() => {
  initLibraryController();
});

beforeEach(() => {
  resetLibraryController();
  // The collapse is an animation; these tests are about where a row ends up.
  document.documentElement.dataset.motion = 'reduced';
  document.body.innerHTML = grouped();
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.motion;
});

describe('what the page knows about a paper', () => {
  it('is read from its row', () => {
    expect(libraryEntry(A)).toEqual({
      id: A,
      title: `Title of ${A}`,
      status: 'reading',
      tags: ['rl'],
      note: 'why',
    });
    expect(libraryEntry(B)?.note).toBeNull();
    expect(libraryEntry('arxiv:0000.00000')).toBeNull();
  });

  it('finds the paper a control belongs to', () => {
    expect(libraryIdOf(button(B, 'done'))).toBe(B);
    expect(libraryIdOf(document.body)).toBeNull();
  });
});

describe('pressing a status on the All tab', () => {
  it('sends the change, lights the new button and moves the row to the top of its shelf', async () => {
    const fetchMock = respond(true);
    button(C, 'reading').click();
    await settle();

    expect(fetchMock).toHaveBeenCalledWith(`/api/papers/${C}/save`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'reading' }),
    });
    expect(pressed(C)).toBe('reading');
    expect(libraryEntry(C)?.status).toBe('reading');
    expect(shelfIds('reading')).toEqual([C, A]);
    expect(shelfIds('to-read')).toEqual([B]);
  });

  it('moves every count for the two statuses, on the tabs and on the shelves', async () => {
    respond(true);
    button(C, 'reading').click();
    await settle();
    expect(count('to-read')).toEqual(['1', '1']);
    expect(count('reading')).toEqual(['2', '2']);
    expect(count('done')).toEqual(['0', '0']);
  });

  it('shows a shelf that was empty and hides one that became empty', async () => {
    respond(true);
    expect(shelf('done').hidden).toBe(true);
    button(A, 'done').click();
    await settle();
    expect(shelf('done').hidden).toBe(false);
    expect(shelf('reading').hidden).toBe(true);
    expect(shelfIds('done')).toEqual([A]);
  });

  it('says what happened and offers a way back', async () => {
    respond(true);
    button(B, 'done').click();
    await settle();
    expect(message()).toBe(`Moved to Done: Title of ${B}`);
    expect(toast().dataset.open).toBe('');
    expect(undoButton().hidden).toBe(false);
  });

  it('tells the preview pane its rows changed', async () => {
    respond(true);
    const heard = vi.fn();
    document.addEventListener(ROWS_CHANGED, heard);
    button(B, 'reading').click();
    await settle();
    document.removeEventListener(ROWS_CHANGED, heard);
    expect(heard).toHaveBeenCalled();
  });

  it('does nothing for the status the paper already has', async () => {
    const fetchMock = respond(true);
    button(A, 'reading').click();
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(message()).toBe('');
  });

  it('leaves everything where it was when the request fails, and says so', async () => {
    respond(false);
    button(C, 'done').click();
    await settle();
    expect(pressed(C)).toBe('to-read');
    expect(shelfIds('to-read')).toEqual([B, C]);
    expect(count('to-read')).toEqual(['2', '2']);
    expect(message()).toBe('Could not move this to Done - try again');
    expect(undoButton().hidden).toBe(true);
    expect(button(C, 'done').disabled).toBe(false);
  });

  it('holds the buttons while the request is in the air, so a second press cannot race it', async () => {
    let release: (value: { ok: boolean }) => void = () => {};
    const fetchMock = vi.fn().mockReturnValue(new Promise((resolve) => (release = resolve)));
    vi.stubGlobal('fetch', fetchMock);
    button(C, 'reading').click();
    await Promise.resolve();
    expect(button(C, 'done').disabled).toBe(true);
    button(C, 'done').click();
    release({ ok: true });
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(pressed(C)).toBe('reading');
  });
});

describe('Undo', () => {
  it('sends the old status and puts the row back exactly where it was', async () => {
    const fetchMock = respond(true);
    button(B, 'done').click();
    await settle();
    expect(shelfIds('to-read')).toEqual([C]);

    undoButton().click();
    await settle();
    expect(fetchMock).toHaveBeenLastCalledWith(
      `/api/papers/${B}/save`,
      expect.objectContaining({ body: JSON.stringify({ status: 'to-read' }) }),
    );
    expect(shelfIds('to-read')).toEqual([B, C]);
    expect(shelf('done').hidden).toBe(true);
    expect(count('to-read')).toEqual(['2', '2']);
    expect(pressed(B)).toBe('to-read');
  });

  it('is offered once: after it, the message has no second Undo', async () => {
    respond(true);
    button(B, 'done').click();
    await settle();
    undoButton().click();
    await settle();
    expect(message()).toBe(`Moved to To read: Title of ${B}`);
    expect(undoButton().hidden).toBe(true);
  });

  it('is forgotten when a new page arrives', async () => {
    const fetchMock = respond(true);
    button(B, 'done').click();
    await settle();
    document.dispatchEvent(new Event('astro:page-load'));
    expect(message()).toBe('');
    expect(toast().dataset.open).toBeUndefined();
    undoButton().click();
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('pressing a status on a status tab', () => {
  beforeEach(() => {
    document.body.innerHTML = filtered();
  });

  it('takes the row off the page, since it no longer matches the tab', async () => {
    respond(true);
    button(B, 'reading').click();
    await settle();
    expect(rowOf(B).hidden).toBe(true);
    expect(rowOf(C).hidden).toBe(false);
    expect(count('to-read')).toEqual(['1']);
    expect(count('reading')).toEqual(['2']);
  });

  it('brings it back in place on Undo', async () => {
    respond(true);
    button(B, 'reading').click();
    await settle();
    undoButton().click();
    await settle();
    expect(rowOf(B).hidden).toBe(false);
    expect([...document.querySelectorAll('li[data-paper-id]')].map((item) => (item as HTMLElement).dataset.paperId)).toEqual([B, C]);
  });

  it('says so when the last row has gone', async () => {
    respond(true);
    const none = document.querySelector('[data-library-none]') as HTMLElement;
    button(B, 'done').click();
    await settle();
    expect(none.hidden).toBe(true);
    button(C, 'done').click();
    await settle();
    expect(none.hidden).toBe(false);
  });
});

describe('under a previewed paper', () => {
  function showInPane(id: string): HTMLElement {
    const pane = document.createElement('div');
    pane.setAttribute('data-preview-body', '');
    pane.innerHTML = `<article data-preview-of="${id}"><p class="pv-abstract">Abstract</p></article>`;
    document.body.append(pane);
    document.dispatchEvent(new CustomEvent(PREVIEW_SHOWN, { detail: { id } }));
    return pane.querySelector('[data-library-for]') as HTMLElement;
  }

  it('shows the status, the tags and the note the row holds', () => {
    const block = showInPane(A);
    expect(block.dataset.libraryFor).toBe(A);
    expect(block.querySelector('[aria-pressed="true"]')?.getAttribute('data-set-status')).toBe('reading');
    expect([...block.querySelectorAll('.lib-tag')].map((tag) => tag.textContent)).toEqual(['rl']);
    expect(block.querySelector('.pv-library-note')?.textContent).toBe('why');
    expect(block.querySelector('[data-edit-library]')?.textContent).toBe('Edit tags and note');
    // The record stays on the row: a second holder would make the paper ambiguous.
    expect(block.querySelector('[data-library]')).toBeNull();
  });

  it('offers to add tags or a note where there are none', () => {
    const block = showInPane(B);
    expect(block.querySelector('.pv-library-tags')).toBeNull();
    expect(block.querySelector('.pv-library-note')).toBeNull();
    expect(block.querySelector('[data-edit-library]')?.textContent).toBe('Add tags or a note');
  });

  it('writes a note as text, never as markup', () => {
    rowOf(B).querySelector<HTMLElement>('[data-library]')!.dataset.note = '<img src=x onerror=alert(1)>';
    const block = showInPane(B);
    expect(block.querySelector('img')).toBeNull();
    expect(block.querySelector('.pv-library-note')?.textContent).toBe('<img src=x onerror=alert(1)>');
  });

  it('changes the status from the pane and keeps the row in step', async () => {
    respond(true);
    const block = showInPane(B);
    button(B, 'done', block).click();
    await settle();
    expect(pressed(B)).toBe('done');
    expect(block.querySelector('[aria-pressed="true"]')?.getAttribute('data-set-status')).toBe('done');
    expect(libraryIdOf(block.querySelector('[data-edit-library]') as Element)).toBe(B);
  });

  it('adds nothing for a paper that is not on the list', () => {
    const pane = document.createElement('div');
    pane.innerHTML = '<article data-preview-of="arxiv:9999.00001"></article>';
    document.body.append(pane);
    document.dispatchEvent(new CustomEvent(PREVIEW_SHOWN, { detail: { id: 'arxiv:9999.00001' } }));
    expect(pane.querySelector('[data-library-for]')).toBeNull();
  });
});

describe('after the editor saves', () => {
  it('rewrites the row: its record, its tag chips and its note mark', () => {
    applyLibraryEdit(B, { tags: ['vision', 'to discuss'], note: 'read section 3' });
    expect(libraryEntry(B)).toMatchObject({ tags: ['vision', 'to discuss'], note: 'read section 3' });
    const chips = [...rowOf(B).querySelectorAll<HTMLAnchorElement>('.lib-tag')];
    expect(chips.map((chip) => chip.textContent)).toEqual(['vision', 'to discuss']);
    expect(chips[1].getAttribute('href')).toBe('/saved?tag=to%20discuss');
    const mark = rowOf(B).querySelector('.lib-note') as HTMLElement;
    expect(mark.hidden).toBe(false);
    expect(mark.title).toBe('read section 3');
    // Chips sit before the note mark and the controls, as the server renders them.
    expect(chips[1].nextElementSibling).toBe(mark);
  });

  it('clears what was removed', () => {
    applyLibraryEdit(A, { tags: [], note: null });
    expect(rowOf(A).querySelectorAll('.lib-tag')).toHaveLength(0);
    expect((rowOf(A).querySelector('.lib-note') as HTMLElement).hidden).toBe(true);
    expect(libraryEntry(A)).toMatchObject({ tags: [], note: null });
  });

  it('says it was saved, with nothing to undo', () => {
    applyLibraryEdit(A, { tags: ['rl'], note: null });
    expect(message()).toBe('Saved your tags and note');
    expect(undoButton().hidden).toBe(true);
  });
});

// The paper page: no row, one card that is the record, the control and the page scope.
describe('on the paper page', () => {
  const P = 'doi:10.1145/9.9';

  function card(options: { saved?: boolean; status?: string; tags?: string[]; note?: string } = {}) {
    const { saved = true, status = 'reading', tags = ['rl'], note = 'why' } = options;
    return `
      <section data-library-page data-library-card data-library-for="${P}" ${saved ? '' : 'hidden'}>
        <span class="lib-status" data-library data-status="${status}"
          data-tags='${JSON.stringify(tags)}' data-note="${note}" data-title="A paper">
          ${control(status)}
        </span>
        <p data-library-tags ${tags.length ? '' : 'hidden'}>
          ${tags.map((tag) => `<a class="pill lib-tag" href="/saved?tag=${tag}">${tag}</a>`).join('')}
        </p>
        <p data-library-note ${note ? '' : 'hidden'}>${note}</p>
        <button type="button" data-edit-library>Edit tags and note</button>
      </section>
      ${TOAST}`;
  }
  const theCard = () => document.querySelector('[data-library-card]') as HTMLElement;
  const cardPressed = () =>
    theCard().querySelector('button[aria-pressed="true"]')?.getAttribute('data-set-status');
  const say = (saved: boolean) =>
    document.dispatchEvent(new CustomEvent(SAVE_CHANGED, { detail: { id: P, saved } }));

  it('reads the record from the card, and knows which paper its buttons belong to', () => {
    document.body.innerHTML = card();
    expect(libraryEntry(P)).toEqual({
      id: P,
      title: 'A paper',
      status: 'reading',
      tags: ['rl'],
      note: 'why',
    });
    expect(libraryIdOf(button(P, 'done', theCard()))).toBe(P);
    expect(libraryIdOf(theCard().querySelector('[data-edit-library]') as Element)).toBe(P);
  });

  it('changes the status from the card and offers the way back', async () => {
    document.body.innerHTML = card();
    const fetchMock = respond(true);
    button(P, 'done', theCard()).click();
    await settle();
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/papers/${P}/save`,
      expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ status: 'done' }) }),
    );
    expect(cardPressed()).toBe('done');
    expect(libraryEntry(P)?.status).toBe('done');
    expect(message()).toBe('Moved to Done: A paper');

    undoButton().click();
    await settle();
    expect(cardPressed()).toBe('reading');
    expect(document.activeElement).toBe(button(P, 'reading', theCard()));
  });

  it('shows what the editor saved: the chips, the note, and what the button offers next', () => {
    document.body.innerHTML = card({ tags: [], note: '' });
    applyLibraryEdit(P, { tags: ['vision', 'to discuss'], note: '<b>read</b> section 3' });
    const tags = theCard().querySelector('[data-library-tags]') as HTMLElement;
    const note = theCard().querySelector('[data-library-note]') as HTMLElement;
    expect(tags.hidden).toBe(false);
    expect([...tags.querySelectorAll('a')].map((chip) => chip.getAttribute('href'))).toEqual([
      '/saved?tag=vision',
      '/saved?tag=to%20discuss',
    ]);
    expect(note.hidden).toBe(false);
    // Text, never markup.
    expect(note.textContent).toBe('<b>read</b> section 3');
    expect(note.querySelector('b')).toBeNull();
    expect(theCard().querySelector('[data-edit-library]')?.textContent).toBe('Edit tags and note');

    applyLibraryEdit(P, { tags: [], note: null });
    expect(tags.hidden).toBe(true);
    expect(note.hidden).toBe(true);
    expect(theCard().querySelector('[data-edit-library]')?.textContent).toBe('Add tags or a note');
  });

  it('appears when the paper is saved from the page', () => {
    document.body.innerHTML = card({ saved: false, status: 'to-read', tags: [], note: '' });
    say(true);
    expect(theCard().hidden).toBe(false);
    expect(cardPressed()).toBe('to-read');
  });

  it('goes when the paper is removed, and comes back empty: removing deleted what was kept', () => {
    document.body.innerHTML = card({ status: 'done', tags: ['rl'], note: 'why' });
    say(false);
    expect(theCard().hidden).toBe(true);
    say(true);
    expect(theCard().hidden).toBe(false);
    expect(libraryEntry(P)).toMatchObject({ status: 'to-read', tags: [], note: null });
    expect(cardPressed()).toBe('to-read');
    expect(theCard().querySelectorAll('.lib-tag')).toHaveLength(0);
    expect((theCard().querySelector('[data-library-note]') as HTMLElement).hidden).toBe(true);
  });

  it('ignores a save made for some other paper', () => {
    document.body.innerHTML = card({ saved: false });
    document.dispatchEvent(new CustomEvent(SAVE_CHANGED, { detail: { id: A, saved: true } }));
    expect(theCard().hidden).toBe(true);
  });
});
