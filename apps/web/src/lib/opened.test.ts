import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { flushEvents } from './events';
import { markOpened, notePreviewed, tracksOpens } from './opened';

function row(tracked: boolean, opened = false): HTMLElement {
  document.body.innerHTML = `<ul><li class="row${opened ? ' opened' : ''}" data-paper-id="arxiv:1">
    <a class="title" href="/papers/arxiv:1">A paper</a>
    <p class="meta">${tracked ? '<span class="seen">Opened</span>' : ''}<span class="authors">A</span></p>
  </li></ul>`;
  return document.querySelector('li') as HTMLElement;
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('marking a row as opened', () => {
  it('marks a row on a page that tracks opens, once', () => {
    const li = row(true);
    expect(tracksOpens(li)).toBe(true);
    expect(markOpened(li)).toBe(true);
    expect(li.classList.contains('opened')).toBe(true);
    expect(markOpened(li)).toBe(false);
  });

  it('reports a row that was already marked as nothing new', () => {
    const li = row(true, true);
    expect(markOpened(li)).toBe(false);
    expect(li.classList.contains('opened')).toBe(true);
  });

  it('leaves a page that does not track opens alone', () => {
    const li = row(false);
    expect(tracksOpens(li)).toBe(false);
    expect(markOpened(li)).toBe(false);
    expect(li.classList.contains('opened')).toBe(false);
  });

  it('is safe to call with no row', () => {
    expect(tracksOpens(null)).toBe(false);
    expect(markOpened(null)).toBe(false);
  });
});

describe('a paper read without leaving the list', () => {
  const beacon = () => navigator.sendBeacon as unknown as ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubGlobal('navigator', { ...navigator, sendBeacon: vi.fn().mockReturnValue(true) });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is marked and recorded once, with the row\'s place in the list', async () => {
    const li = row(true);
    li.dataset.rank = '4';
    notePreviewed(li, 'arxiv:1');
    notePreviewed(li, 'arxiv:1');
    flushEvents();
    expect(li.classList.contains('opened')).toBe(true);
    expect(beacon()).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(await (beacon().mock.calls[0]?.[1] as Blob).text()) as { events: unknown[] };
    expect(sent.events).toEqual([{ event: 'click', paper_id: 'arxiv:1', rank: 4, surface: 'preview' }]);
  });

  it('is neither on a page that does not track opens', () => {
    const li = row(false);
    notePreviewed(li, 'arxiv:1');
    flushEvents();
    expect(li.classList.contains('opened')).toBe(false);
    expect(beacon()).not.toHaveBeenCalled();
  });
});
