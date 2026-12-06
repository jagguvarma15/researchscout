// The split view's behaviour: with the preview pane showing, a press on a paper's title
// selects the row and loads that paper into the pane instead of leaving the list.
//
// Plain markup on both sides - the rows are PaperRow's, the pane is SplitView.astro's -
// and one set of document listeners here, the same shape as the save and layout
// controllers. This module is imported only when the split view is on and the window is
// wide enough (see loadPreviewWhenNeeded in layout-controller.ts), so it costs a reader
// who never uses it nothing.
//
// What goes into the pane is HTML this site's own server rendered for the paper
// (/partials/paper/<id>), with titles and abstracts escaped there like on any page.

import '../styles/preview.css';

import { logEvent } from './events';
import { PREVIEW_SHOWN, ROWS_CHANGED } from './list-events';
import { markOpened } from './opened';
import { PREFS_EVENT } from './prefs';
import { reconcileSaveButtons } from './save-controller';

// Below this the pane is not shown and titles are ordinary links again.
const WIDE = '(min-width: 80rem)';
const ROWS = 'ul[data-views] li[data-paper-id]';
const PARAM = 'p';
// Enough to move back and forth over a screenful without refetching.
const CACHE_MAX = 12;
// A fetch faster than this never shows the dimmed state.
const BUSY_AFTER_MS = 160;

const cache = new Map<string, string>();
let started = false;
let current: string | null = null;
let inflight: AbortController | null = null;
let busyTimer: ReturnType<typeof setTimeout> | undefined;
// What the pane held before anything was selected, to put back when the preview closes.
let emptyState: Element | null = null;
// Set while Enter replays a press on the selected title, so that press navigates.
let opening = false;

function pane(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-preview-pane]');
}

function body(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-preview-body]');
}

/** True when the pane is on screen: the preference, the width and a list that has one. */
export function previewActive(): boolean {
  return (
    document.documentElement.dataset.split === 'on' &&
    window.matchMedia(WIDE).matches &&
    pane() !== null
  );
}

// Rows a reader cannot see are not rows to select: one a script hid (the reading list hides
// a paper that left the tab it was on) or one inside a closed section (its Done group).
function rows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(ROWS)].filter(
    (row) => !row.closest('[hidden]') && !row.closest('details:not([open])'),
  );
}

function rowFor(id: string): HTMLElement | null {
  // Compared in code: ids carry colons, dots and slashes that a selector would need escaped.
  return rows().find((row) => row.dataset.paperId === id) ?? null;
}

function remember(id: string, html: string): void {
  cache.delete(id);
  cache.set(id, html);
  if (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

function setUrl(id: string | null): void {
  const url = new URL(window.location.href);
  if (id === null) url.searchParams.delete(PARAM);
  else url.searchParams.set(PARAM, id);
  // The router keeps its scroll and index bookkeeping in history.state; hand it back.
  history.replaceState(history.state, '', url);
}

function mark(id: string | null): void {
  for (const row of rows()) {
    if (row.dataset.paperId === id) row.setAttribute('aria-current', 'true');
    else row.removeAttribute('aria-current');
  }
}

function setBusy(busy: boolean): void {
  clearTimeout(busyTimer);
  const target = body();
  if (!target) return;
  if (busy) {
    busyTimer = setTimeout(() => target.classList.add('loading'), BUSY_AFTER_MS);
  } else {
    target.classList.remove('loading');
  }
  pane()?.setAttribute('aria-busy', String(busy));
}

function show(id: string, html: string): void {
  const target = body();
  if (!target) return;
  if (emptyState === null) emptyState = target.querySelector('[data-preview-empty]');
  target.innerHTML = html;
  const container = pane();
  if (container) container.scrollTop = 0;

  const row = rowFor(id);
  // The fragment is the same for every reader; the row knows whether this one saved it.
  const rowSave = row?.querySelector<HTMLButtonElement>('button[data-save]');
  const paneSave = target.querySelector<HTMLButtonElement>('button[data-save]');
  if (rowSave && paneSave) {
    for (const name of ['aria-pressed', 'aria-label', 'title']) {
      const value = rowSave.getAttribute(name);
      if (value !== null) paneSave.setAttribute(name, value);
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
  const status = document.querySelector<HTMLElement>('[data-preview-status]');
  const title = target.querySelector('.pv-title')?.textContent?.trim();
  if (status) status.textContent = title ? `Previewing ${title}` : '';
  // For a page that keeps more with a paper than this fragment knows (the reading list
  // adds the reader's status, tags and note under it).
  document.dispatchEvent(new CustomEvent(PREVIEW_SHOWN, { detail: { id } }));
}

function showFailure(id: string): void {
  const target = body();
  if (!target) return;
  if (emptyState === null) emptyState = target.querySelector('[data-preview-empty]');
  const note = document.createElement('p');
  note.className = 'pv-failed';
  const link = document.createElement('a');
  link.href = `/papers/${id}`;
  link.textContent = 'Open the full page';
  note.append('The preview could not be loaded. ', link, '.');
  target.replaceChildren(note);
}

export interface SelectOptions {
  /** Write ?p= so a reload or a shared link comes back to this paper. */
  url?: boolean;
  /** Keep the row on screen; for keyboard moves, which can walk off the viewport. */
  scroll?: boolean;
}

/** Select a paper: mark its row and load it into the pane. */
export async function selectPaper(id: string, options: SelectOptions = {}): Promise<void> {
  if (!previewActive()) return;
  inflight?.abort();
  current = id;
  mark(id);
  if (options.url) setUrl(id);
  if (options.scroll) rowFor(id)?.scrollIntoView({ block: 'nearest' });

  const held = cache.get(id);
  if (held !== undefined) {
    setBusy(false);
    show(id, held);
    return;
  }
  const controller = new AbortController();
  inflight = controller;
  setBusy(true);
  try {
    const response = await fetch(`/partials/paper/${id}`, { signal: controller.signal });
    const html = await response.text();
    // A newer selection replaced this one while it was in the air.
    if (controller.signal.aborted || current !== id) return;
    if (response.ok) remember(id, html);
    // A 404 still carries a sentence worth showing; anything else is a failure.
    if (response.ok || response.status === 404) show(id, html);
    else showFailure(id);
  } catch {
    if (controller.signal.aborted || current !== id) return;
    showFailure(id);
  } finally {
    if (inflight === controller) {
      inflight = null;
      setBusy(false);
    }
  }
}

/** Close the preview: nothing selected, the pane back to its resting text. */
export function clearPreview(options: { url?: boolean } = {}): void {
  inflight?.abort();
  inflight = null;
  current = null;
  mark(null);
  setBusy(false);
  if (options.url) setUrl(null);
  const target = body();
  if (target && emptyState) target.replaceChildren(emptyState);
  const status = document.querySelector<HTMLElement>('[data-preview-status]');
  if (status) status.textContent = '';
}

function move(step: 1 | -1): void {
  const list = rows();
  if (list.length === 0) return;
  const at = list.findIndex((row) => row.dataset.paperId === current);
  const next = at === -1 ? (step === 1 ? 0 : list.length - 1) : at + step;
  const row = list[Math.min(Math.max(next, 0), list.length - 1)];
  const id = row?.dataset.paperId;
  if (!id || id === current) return;
  // Reading a paper in the pane is opening it. A press on a title is logged by the page's
  // own telemetry like any other click; a keyboard move has no click to log, so it is
  // recorded here - and only on a page that tracks opens, which a signed-out one does not.
  if (markOpened(row)) {
    const rank = Number(row.dataset.rank);
    logEvent({
      event: 'click',
      paper_id: id,
      rank: row.dataset.rank !== undefined && Number.isInteger(rank) ? rank : undefined,
      surface: 'preview',
    });
  }
  void selectPaper(id, { url: true, scroll: true });
}

/** Bring the pane in line with the page: on arrival, on a toggle, on a resize. */
function sync(): void {
  if (!previewActive()) {
    current = null;
    mark(null);
    return;
  }
  // Already showing a paper that is still in the list: a preference change elsewhere
  // (the accent, the density) is no reason to reload it.
  if (current !== null && rowFor(current) && body()?.querySelector('[data-preview-of]')) return;
  const list = rows();
  const asked = new URL(window.location.href).searchParams.get(PARAM);
  // A link that names a paper on this page wins; otherwise the first row, so the pane
  // never opens empty. A name that is not in the list is ignored - the pager carries the
  // parameter to pages the paper is not on. Neither writes the URL: nothing was chosen yet.
  const id = (asked !== null && rowFor(asked) ? asked : null) ?? list[0]?.dataset.paperId;
  if (id) void selectPaper(id);
  // A list with nothing in it has no first paper coming: stop promising one.
  else body()?.querySelector('[data-preview-skeleton]')?.remove();
}

/**
 * A script moved or hid rows. Only a selection that lost its row needs anything: the pane
 * moves on to the first paper still showing, or closes when none is. A reader who closed
 * the preview is left alone.
 */
function onRowsChanged(): void {
  if (!previewActive() || current === null || rowFor(current)) return;
  const first = rows()[0]?.dataset.paperId;
  if (first) void selectPaper(first, { url: true });
  else clearPreview({ url: true });
}

/** A navigation brought a new page, and with it a new, empty pane. */
function onPageLoad(): void {
  inflight?.abort();
  inflight = null;
  current = null;
  emptyState = body()?.querySelector('[data-preview-empty]') ?? null;
  sync();
}

function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.isContentEditable)
  );
}

// Every overlay on the site locks the page scroll while it is open (lib/overlay.ts), which
// makes this the one place to ask whether a panel, drawer or reader owns the keyboard.
function overlayOpen(): boolean {
  return document.documentElement.style.overflow === 'hidden';
}

function onClick(event: MouseEvent): void {
  if (opening || !previewActive()) return;
  // A modified or middle click means "open this somewhere else"; let it.
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return;
  }
  const target = event.target instanceof Element ? event.target : null;
  const row = target?.closest<HTMLElement>(ROWS);
  if (!row) return;
  if (target?.closest('[data-dismiss]')) {
    // The row is about to leave the list; do not go on previewing it.
    if (row.dataset.paperId === current) clearPreview({ url: true });
    return;
  }
  if (!target?.closest('a.title')) return;
  const id = row.dataset.paperId;
  if (!id) return;
  // Before the client router sees it: this press selects, it does not navigate.
  event.preventDefault();
  void selectPaper(id, { url: true });
}

function onKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
  if (!previewActive() || isTyping(event.target) || overlayOpen()) return;
  if (event.key === 'j' || event.key === 'k') {
    event.preventDefault();
    move(event.key === 'j' ? 1 : -1);
    return;
  }
  if (current === null) return;
  if (event.key === 'Escape') {
    clearPreview({ url: true });
    return;
  }
  // Enter on a focused link or button is that control's own; anywhere else it opens the
  // selected paper in full.
  if (event.key === 'Enter' && !(event.target instanceof Element && event.target.closest('a, button, summary'))) {
    event.preventDefault();
    const link = rowFor(current)?.querySelector<HTMLAnchorElement>('a.title');
    if (!link) {
      window.location.assign(`/papers/${current}`);
      return;
    }
    // A real press on the link, so the router, the title morph and the click beacon all
    // behave as they do for a pointer - with this module standing aside for it.
    opening = true;
    try {
      link.click();
    } finally {
      opening = false;
    }
  }
}

/** Start the controller. Safe to call more than once; only the first call does anything. */
export function initPreviewController(): void {
  if (started) return;
  started = true;
  // Capture, so the press is claimed before the client router's own listener runs.
  document.addEventListener('click', onClick, { capture: true });
  document.addEventListener('keydown', onKeydown);
  document.addEventListener('astro:page-load', onPageLoad);
  document.addEventListener(PREFS_EVENT, sync);
  document.addEventListener(ROWS_CHANGED, onRowsChanged);
  window.matchMedia(WIDE).addEventListener('change', sync);
  // The page-load that brought this module in has already fired.
  onPageLoad();
}

/** Forget everything. For tests, which share one document. */
export function resetPreviewController(): void {
  inflight?.abort();
  inflight = null;
  current = null;
  emptyState = null;
  opening = false;
  cache.clear();
  clearTimeout(busyTimer);
}
