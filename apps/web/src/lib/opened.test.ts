import { beforeEach, describe, expect, it } from 'vitest';

import { markOpened, tracksOpens } from './opened';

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
