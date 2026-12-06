// One paper as a piece of markup, for wherever it is shown without leaving the list: the
// preview pane beside the list on a wide window (lib/preview-controller.ts) and the sheet
// over it on a phone (lib/paper-sheet.ts).
//
// The markup is HTML this site's own server rendered for the paper (/partials/paper/<id>),
// with titles and abstracts escaped there like on any page. It is the same for every
// reader, so what only the page knows - whether this reader saved the paper, and its meter
// relative to the list it is in - is carried over from the row.

import { reconcileSaveButtons } from './save-controller';

// Enough to move back and forth over a screenful without refetching.
const CACHE_MAX = 12;

const cache = new Map<string, string>();

function remember(id: string, html: string): void {
  cache.delete(id);
  cache.set(id, html);
  if (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

/** The fragment for a paper already fetched on this page load, without a request. */
export function heldFragment(id: string): string | undefined {
  return cache.get(id);
}

/**
 * Fetch a paper's fragment. `html` is what to show: the paper, or for one that is gone the
 * sentence the server sends with its 404. Null means the request failed and there is
 * nothing worth showing. Throws only what fetch throws, an abort included.
 */
export async function fetchFragment(id: string, signal: AbortSignal): Promise<string | null> {
  const response = await fetch(`/partials/paper/${id}`, { signal });
  const html = await response.text();
  if (response.ok) remember(id, html);
  return response.ok || response.status === 404 ? html : null;
}

/** Bring a fragment just put into `target` in line with the row it was opened from. */
export function adornFragment(target: HTMLElement, row: HTMLElement | null): void {
  const rowSave = row?.querySelector<HTMLButtonElement>('button[data-save]');
  const ownSave = target.querySelector<HTMLButtonElement>('button[data-save]');
  if (rowSave && ownSave) {
    for (const name of ['aria-pressed', 'aria-label', 'title']) {
      const value = rowSave.getAttribute(name);
      if (value !== null) ownSave.setAttribute(name, value);
    }
  }
  reconcileSaveButtons(target);
  // The meter reads relative to the list, so the row's own is the honest one to show.
  const meter = row?.querySelector('.sig');
  const slot = target.querySelector('[data-preview-signal]');
  if (meter && slot) {
    slot.replaceChildren(meter.cloneNode(true));
    target.querySelector('[data-preview-signal-cell]')?.removeAttribute('hidden');
  }
}

/** What to show in place of a paper whose fragment could not be loaded. */
export function failureNote(id: string): HTMLElement {
  const note = document.createElement('p');
  note.className = 'pv-failed';
  const link = document.createElement('a');
  link.href = `/papers/${id}`;
  link.textContent = 'Open the full page';
  note.append('The preview could not be loaded. ', link, '.');
  return note;
}

/** Forget every fragment. For tests, which share one module. */
export function clearFragments(): void {
  cache.clear();
}
