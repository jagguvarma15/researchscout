// The split view's behaviour: with the preview pane showing, a press on a paper's row or
// card selects it and loads that paper into the pane. The paper's name is not part of
// that: it is a link, and opens the paper's page (lib/row-press.ts has the rule, which the
// sheet shares).
//
// Around the selection: j and k move it, s saves it, e dismisses it, o or Enter opens it
// in full, Escape closes the preview; the bar at the top of the pane says where in the
// list it is and has the same moves as buttons.
//
// Plain markup on both sides - the rows are PaperRow's, the pane is SplitView.astro's -
// and one set of document listeners here, the same shape as the save and layout
// controllers. This module is imported only when the split view is on and the window is
// wide enough (see loadPreviewWhenNeeded in layout-controller.ts), so it costs a reader
// who never uses it nothing.
//
// What goes into the pane is the paper's fragment (lib/paper-fragment.ts, which the sheet
// shares): HTML this site's own server rendered, escaped there like any page.

import previewStyles from '../styles/preview.css?inline';

import { adoptStyles } from './lazy-styles';
import { PREVIEW_SHOWN, ROWS_CHANGED } from './list-events';
import { notePreviewed } from './opened';
import {
  adornFragment,
  clearFragments,
  failureNote,
  fetchFragment,
  fragmentOnItsWay,
  heldFragment,
  prefetchFragment,
} from './paper-fragment';
import { LAYOUT_EVENT, PREFS_EVENT } from './prefs';
import { paneShowing, ROWS, rowPress } from './row-press';

// Below this the pane is not shown and a row press raises the sheet instead.
const WIDE = '(min-width: 80rem)';
const PARAM = 'p';
// A fetch faster than this never shows the dimmed state.
const BUSY_AFTER_MS = 160;
// How long the pointer rests on a row before its paper is fetched ahead of a press.
const HOVER_MS = 120;

let started = false;
let current: string | null = null;
let inflight: AbortController | null = null;
let busyTimer: ReturnType<typeof setTimeout> | undefined;
// What the pane held before anything was selected, to put back when the preview closes.
let emptyState: Element | null = null;
let hoverTimer: ReturnType<typeof setTimeout> | undefined;
let hovered: string | null = null;

function pane(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-preview-pane]');
}

function body(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-preview-body]');
}

/** True when the pane is on screen: the preference, the width and a list that has one. */
export function previewActive(): boolean {
  return paneShowing();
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

/** The bar at the top of the pane: where the selection is in the list, and whether it can move. */
function updateBar(): void {
  const bar = document.querySelector<HTMLElement>('[data-preview-bar]');
  if (!bar) return;
  const list = rows();
  const at = current === null ? -1 : list.findIndex((row) => row.dataset.paperId === current);
  bar.hidden = at === -1;
  if (at === -1) return;
  const count = bar.querySelector('[data-preview-count]');
  if (count) count.textContent = `${at + 1} of ${list.length}`;
  // aria-disabled, not disabled: a button that goes inert under the reader's finger drops
  // the keyboard's focus on the body.
  bar.querySelector('[data-preview-prev]')?.setAttribute('aria-disabled', String(at === 0));
  bar.querySelector('[data-preview-next]')?.setAttribute('aria-disabled', String(at === list.length - 1));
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

  // The fragment is the same for every reader; the row knows whether this one saved it,
  // and has the meter that reads relative to this list.
  adornFragment(target, rowFor(id));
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
  target.replaceChildren(failureNote(id));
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
  updateBar();
  if (options.url) setUrl(id);
  if (options.scroll) rowFor(id)?.scrollIntoView({ block: 'nearest' });

  // Fetched ahead while the pointer rested on the row: wait for that request rather than
  // sending the same one again.
  const coming = fragmentOnItsWay(id);
  if (coming !== undefined && heldFragment(id) === undefined) {
    setBusy(true);
    await coming;
    if (current !== id) return;
  }
  const held = heldFragment(id);
  if (held !== undefined) {
    setBusy(false);
    show(id, held);
    return;
  }
  const controller = new AbortController();
  inflight = controller;
  setBusy(true);
  try {
    const html = await fetchFragment(id, controller.signal);
    // A newer selection replaced this one while it was in the air.
    if (controller.signal.aborted || current !== id) return;
    // A paper that is gone still comes with a sentence worth showing; null is a failure.
    if (html !== null) show(id, html);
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
  updateBar();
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
  if (!row || !id || id === current) return;
  notePreviewed(row, id);
  void selectPaper(id, { url: true, scroll: true });
  // The one after it in the same direction is the likeliest next stop.
  const beyond = list[list.indexOf(row) + step]?.dataset.paperId;
  if (beyond) prefetchFragment(beyond);
}

/** Open the selected paper's page, as a press on its name does. */
function openSelected(): void {
  if (current === null) return;
  const link = rowFor(current)?.querySelector<HTMLAnchorElement>('a.title');
  // A real press on the link, so the router, the title morph and the click beacon all
  // behave as they do for a pointer.
  if (link) link.click();
  else window.location.assign(`/papers/${current}`);
}

/**
 * The selected row is leaving the list (dismissed): move on to the one after it, or the
 * one before at the end of the list, so working down a list never empties the pane.
 */
function moveOnFrom(row: HTMLElement): void {
  const list = rows();
  const at = list.indexOf(row);
  const next = (list[at + 1] ?? list[at - 1])?.dataset.paperId;
  if (next) void selectPaper(next, { url: true });
  else clearPreview({ url: true });
}

/** Bring the pane in line with the page: on arrival, on a toggle, on a resize. */
function sync(): void {
  if (!previewActive()) {
    current = null;
    mark(null);
    updateBar();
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
  if (!previewActive()) return;
  if (current === null || rowFor(current)) {
    // The selection kept its row, but its place in the list may have moved.
    updateBar();
    return;
  }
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
  if (!previewActive()) return;
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  const tool = target.closest<HTMLElement>('[data-preview-prev], [data-preview-next], [data-preview-close]');
  if (tool) {
    if (tool.getAttribute('aria-disabled') === 'true') return;
    if (tool.hasAttribute('data-preview-close')) clearPreview({ url: true });
    else move(tool.hasAttribute('data-preview-next') ? 1 : -1);
    return;
  }
  const dismissed = target.closest('[data-dismiss]')?.closest<HTMLElement>(ROWS);
  if (dismissed) {
    // Runs before the page's own listener takes the row out, while its place is known.
    if (dismissed.dataset.paperId === current) moveOnFrom(dismissed);
    return;
  }
  const press = rowPress(event);
  if (!press || press.id === current) return;
  notePreviewed(press.row, press.id);
  void selectPaper(press.id, { url: true });
}

function onPointerOver(event: PointerEvent): void {
  // A finger does not hover; what it rests on it is about to press.
  if (event.pointerType !== 'mouse' || !previewActive()) return;
  const target = event.target instanceof Element ? event.target : null;
  const id = target?.closest<HTMLElement>(ROWS)?.dataset.paperId ?? null;
  if (id === hovered) return;
  hovered = id;
  clearTimeout(hoverTimer);
  if (id === null || id === current) return;
  hoverTimer = setTimeout(() => prefetchFragment(id), HOVER_MS);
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
  // selected paper in full, as o does everywhere.
  const onControl = event.target instanceof Element && event.target.closest('a, button, summary') !== null;
  if (event.key === 'o' || (event.key === 'Enter' && !onControl)) {
    event.preventDefault();
    openSelected();
    return;
  }
  // Save and dismiss press the row's own buttons, so everything that follows a pointer's
  // press - the request, the toast, the undo notice - follows the key too.
  const own = event.key === 's' ? 'button[data-save]' : event.key === 'e' ? '[data-dismiss]' : null;
  if (own === null) return;
  const button = rowFor(current)?.querySelector<HTMLElement>(own);
  if (!button) return;
  event.preventDefault();
  button.click();
}

/** Start the controller. Safe to call more than once; only the first call does anything. */
export function initPreviewController(): void {
  if (started) return;
  started = true;
  adoptStyles('preview', previewStyles);
  // Capture, so a Dismiss press is seen before the page's own listener takes the row out.
  document.addEventListener('click', onClick, { capture: true });
  document.addEventListener('keydown', onKeydown);
  document.addEventListener('pointerover', onPointerOver);
  document.addEventListener('astro:page-load', onPageLoad);
  document.addEventListener(PREFS_EVENT, sync);
  // Scout's docked column takes the pane's place on a window too narrow for both.
  document.addEventListener(LAYOUT_EVENT, sync);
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
  hovered = null;
  clearFragments();
  clearTimeout(busyTimer);
  clearTimeout(hoverTimer);
}
