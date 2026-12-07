// The paper sheet: where no preview pane is beside the list - a phone, a tablet, a wide
// window with the pane turned off - a press on a paper's row or card raises that paper over
// the list instead of leaving it: the abstract, Save, the way to the PDF and to the full
// page. The paper's name is not part of that; it is a link and opens the page
// (lib/row-press.ts has the rule, which the pane shares). On a phone the sheet rises from
// the bottom and can be dragged down; on anything wider it comes in from the right. A press
// outside, the Close button, Escape or Back lets go of it.
//
// It is the pane's counterpart and shows the same fragment (lib/paper-fragment.ts),
// announced the same way (rs:preview-shown), so the reading list adds its status, tags and
// note under the paper here exactly as it does in the pane.
//
// The sheet is built here, not rendered by the server, and its styles travel inside this
// module (lib/lazy-styles.ts): nothing of it reaches a reader whose pane is showing, and
// until it has loaded a row press simply does nothing.
//
// Open is a fact of the address: `#paper=<id>`. The entry is added through the client
// router (the `push` handed to initPaperSheet), which is what makes Back close the sheet
// without reloading the list - the router treats a move between two fragments of one page
// as a scroll, not a navigation - and makes a return from the paper's full page land on
// the list with the sheet still up.

import previewStyles from '../styles/preview.css?inline';
import sheetStyles from '../styles/sheet.css?inline';

import { adoptStyles } from './lazy-styles';
import { PREVIEW_SHOWN } from './list-events';
import { prefersReducedMotion } from './motion';
import { notePreviewed } from './opened';
import { lockBodyScroll, trapFocus } from './overlay';
import { adornFragment, failureNote, fetchFragment, heldFragment } from './paper-fragment';
import { LAYOUT_EVENT, PREFS_EVENT } from './prefs';
import { paneShowing, ROWS, rowPress } from './row-press';

// At this width the sheet rises from the bottom and follows a finger; wider, it is a
// panel at the right edge.
const PHONE = '(max-width: 40rem)';
// Where the pane can show; crossing it changes which of the two a row press belongs to.
const WIDE = '(min-width: 80rem)';
const HASH = '#paper=';
// How long the sheet takes to leave; its contents are kept until it has.
const LEAVE_MS = 260;
// A drag further than this, or a quick flick, lets go of the sheet.
const DRAG_CLOSE_PX = 96;
const FLICK_PX_PER_MS = 0.5;

export interface SheetRoutes {
  /** Add a history entry for `hash` on the current page. */
  push(hash: string): void;
}

let routes: SheetRoutes = {
  push(hash) {
    window.location.hash = hash;
  },
};

let started = false;
let current: string | null = null;
let inflight: AbortController | null = null;
let unlock: (() => void) | null = null;
let returnFocus: Element | null = null;
let leaveTimer: ReturnType<typeof setTimeout> | undefined;
let drag: { pointer: number; startY: number; startAt: number; dy: number } | null = null;

function root(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-sheet-root]');
}

function part(name: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-sheet-root] [data-sheet-${name}]`);
}

function rows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(ROWS)].filter(
    (row) => !row.closest('[hidden]') && !row.closest('details:not([open])'),
  );
}

function rowFor(id: string): HTMLElement | null {
  // Compared in code: ids carry colons, dots and slashes that a selector would need escaped.
  return rows().find((row) => row.dataset.paperId === id) ?? null;
}

/** True where a row press raises the sheet: a page with a list and no pane showing beside it. */
export function sheetActive(): boolean {
  return document.querySelector('ul[data-views]') !== null && !paneShowing();
}

// The row the sheet was raised from is marked like the pane's selection, so the list
// behind the veil shows which paper this is.
function mark(id: string | null): void {
  for (const row of rows()) {
    if (row.dataset.paperId === id) row.setAttribute('aria-current', 'true');
    else row.removeAttribute('aria-current');
  }
}

/** The paper the sheet is showing, or null while it is down. */
export function sheetPaper(): string | null {
  return current;
}

/** The paper the address names, or null. */
function named(): string | null {
  const hash = window.location.hash;
  if (!hash.startsWith(HASH)) return null;
  try {
    return decodeURIComponent(hash.slice(HASH.length)) || null;
  } catch {
    return null;
  }
}

function element(tag: string, className: string, data: string): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  node.setAttribute(`data-sheet-${data}`, '');
  return node;
}

function closeIcon(): SVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', 'M18 6 6 18M6 6l12 12');
  svg.append(path);
  return svg;
}

/** The sheet's own markup, made on first use and again after a navigation swept it away. */
function ensure(): HTMLElement {
  const existing = root();
  if (existing) return existing;
  const made = document.createElement('div');
  made.setAttribute('data-sheet-root', '');
  made.hidden = true;

  const backdrop = element('div', 'sheet-backdrop backdrop-veil', 'backdrop');
  const sheet = element('div', 'sheet', 'panel');
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');
  sheet.setAttribute('aria-label', 'Paper');
  sheet.tabIndex = -1;

  const grip = element('div', 'sheet-grip', 'grip');
  const handle = document.createElement('span');
  handle.className = 'sheet-handle';
  handle.setAttribute('aria-hidden', 'true');
  const close = element('button', 'sheet-close btn btn-ghost btn-icon', 'close');
  close.setAttribute('type', 'button');
  close.setAttribute('aria-label', 'Close');
  close.append(closeIcon());
  grip.append(handle, close);

  // Present and empty from the start: a live region has to exist before its text changes.
  const status = element('p', 'sheet-status', 'status');
  status.setAttribute('role', 'status');
  const body = element('div', 'sheet-body', 'body');

  sheet.append(grip, status, body);
  made.append(backdrop, sheet);
  document.body.append(made);
  return made;
}

function skeleton(): HTMLElement {
  const lines = document.createElement('div');
  lines.className = 'sheet-skeleton';
  lines.setAttribute('aria-hidden', 'true');
  for (const kind of ['title', 'title short', 'line', 'line', 'line', 'line short']) {
    const line = document.createElement('span');
    line.className = `sk ${kind}`;
    lines.append(line);
  }
  return lines;
}

function fill(id: string, html: string): void {
  const body = part('body');
  const panel = part('panel');
  if (!body || !panel) return;
  body.innerHTML = html;
  body.scrollTop = 0;
  // The fragment is the same for every reader; the row knows whether this one saved it,
  // and has the meter that reads relative to this list.
  adornFragment(body, rowFor(id));
  const title = body.querySelector('.pv-title')?.textContent?.trim();
  panel.setAttribute('aria-label', title || 'Paper');
  const status = part('status');
  if (status) status.textContent = title ? `Showing ${title}` : '';
  // For a page that keeps more with a paper than this fragment knows (the reading list
  // adds the reader's status, tags and note under it).
  document.dispatchEvent(new CustomEvent(PREVIEW_SHOWN, { detail: { id } }));
}

async function load(id: string): Promise<void> {
  inflight?.abort();
  inflight = null;
  const body = part('body');
  const panel = part('panel');
  if (!body || !panel) return;
  const held = heldFragment(id);
  if (held !== undefined) {
    fill(id, held);
    return;
  }
  body.replaceChildren(skeleton());
  panel.setAttribute('aria-busy', 'true');
  const controller = new AbortController();
  inflight = controller;
  try {
    const html = await fetchFragment(id, controller.signal);
    // The sheet was let go of, or moved to another paper, while this was in the air.
    if (controller.signal.aborted || current !== id) return;
    if (html !== null) fill(id, html);
    else body.replaceChildren(failureNote(id));
  } catch {
    if (controller.signal.aborted || current !== id) return;
    body.replaceChildren(failureNote(id));
  } finally {
    if (inflight === controller) {
      inflight = null;
      panel.removeAttribute('aria-busy');
    }
  }
}

function raise(id: string): void {
  const container = ensure();
  const panel = part('panel');
  clearTimeout(leaveTimer);
  if (current === null) {
    returnFocus = document.activeElement;
    unlock = lockBodyScroll();
    container.hidden = false;
    // Read a layout value so the closed position is committed before the open one is
    // asked for; without it the sheet would appear in place instead of rising.
    void container.offsetWidth;
    container.classList.add('open');
  }
  current = id;
  mark(id);
  panel?.focus({ preventScroll: true });
  void load(id);
}

/** Take the sheet down. The address is the caller's business. */
function lower(): void {
  if (current === null) return;
  inflight?.abort();
  inflight = null;
  current = null;
  mark(null);
  drag = null;
  unlock?.();
  unlock = null;
  const container = root();
  const panel = part('panel');
  panel?.classList.remove('dragging');
  panel?.style.removeProperty('transform');
  container?.classList.remove('open');
  const gone = (): void => {
    // Raised again before it finished leaving: it is not gone.
    if (current !== null || !container) return;
    container.hidden = true;
    part('body')?.replaceChildren();
    const status = part('status');
    if (status) status.textContent = '';
  };
  clearTimeout(leaveTimer);
  if (prefersReducedMotion()) gone();
  else leaveTimer = setTimeout(gone, LEAVE_MS);
  if (returnFocus instanceof HTMLElement && returnFocus.isConnected) {
    returnFocus.focus({ preventScroll: true });
  }
  returnFocus = null;
}

/** Raise the sheet on a paper in the list, as a press on its row does. */
export function openSheet(id: string): void {
  if (!sheetActive() || !rowFor(id)) return;
  raise(id);
  if (named() !== id) routes.push(HASH + encodeURIComponent(id));
}

/** Let go of the sheet, as the Close button does. */
export function closeSheet(): void {
  if (current === null) return;
  const inAddress = named() !== null;
  lower();
  if (!inAddress) return;
  // The entry the sheet added is the one to step back over. A page that was opened
  // straight onto a sheet has nothing behind it, so there the address is only tidied.
  const index: unknown = (history.state as { index?: unknown } | null)?.index;
  if (typeof index === 'number' && index > 0) {
    history.back();
  } else {
    history.replaceState(history.state, '', window.location.pathname + window.location.search);
  }
}

/** Bring the sheet in line with the address: after Back or Forward, and on arrival. */
function sync(): void {
  const id = named();
  if (id !== null && sheetActive() && rowFor(id)) {
    if (current !== id) raise(id);
  } else {
    lower();
  }
}

function onClick(event: MouseEvent): void {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  if (current !== null) {
    if (target.closest('[data-sheet-close], [data-sheet-backdrop]')) {
      event.preventDefault();
      closeSheet();
      return;
    }
    // Scout's sheet opens over the page, not over this one: step aside and let the press
    // go on to the search box, which is listening for it.
    if (target.closest('[data-sheet-panel] [data-ask-scout]')) {
      closeSheet();
      return;
    }
  }
  if (!sheetActive()) return;
  const press = rowPress(event);
  if (!press) return;
  notePreviewed(press.row, press.id);
  openSheet(press.id);
}

function onKeydown(event: KeyboardEvent): void {
  if (current === null) return;
  const panel = part('panel');
  // A dialog opened from inside the sheet (the reading list's editor) has the keyboard
  // while it is up; its keys are not this sheet's.
  if (!panel || !(event.target instanceof Node) || !panel.contains(event.target)) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    closeSheet();
    return;
  }
  trapFocus(panel, event);
}

function onPointerDown(event: PointerEvent): void {
  // Only the bottom sheet is dragged away; the side panel has nowhere to be dragged to.
  if (current === null || drag !== null || !window.matchMedia(PHONE).matches) return;
  const target = event.target instanceof Element ? event.target : null;
  if (!target?.closest('[data-sheet-grip]') || target.closest('[data-sheet-close]')) return;
  drag = { pointer: event.pointerId, startY: event.clientY, startAt: event.timeStamp, dy: 0 };
  part('panel')?.classList.add('dragging');
}

function onPointerMove(event: PointerEvent): void {
  if (drag === null || event.pointerId !== drag.pointer) return;
  // Down only: there is nowhere further up for it to go.
  drag.dy = Math.max(0, event.clientY - drag.startY);
  part('panel')?.style.setProperty('transform', `translateY(${drag.dy}px)`);
}

function onPointerUp(event: PointerEvent): void {
  if (drag === null || event.pointerId !== drag.pointer) return;
  const { dy, startAt } = drag;
  drag = null;
  const panel = part('panel');
  panel?.classList.remove('dragging');
  const speed = dy / Math.max(1, event.timeStamp - startAt);
  if (event.type !== 'pointercancel' && (dy > DRAG_CLOSE_PX || (dy > 24 && speed > FLICK_PX_PER_MS))) {
    closeSheet();
  } else {
    // Back to rest, with the sheet's own transition now that .dragging is off.
    panel?.style.removeProperty('transform');
  }
}

/** A navigation is about to replace the page, and the sheet's markup with it. */
function onBeforeSwap(): void {
  inflight?.abort();
  inflight = null;
  clearTimeout(leaveTimer);
  current = null;
  drag = null;
  returnFocus = null;
  unlock?.();
  unlock = null;
}

/** Start the sheet. Safe to call more than once; only the first call does anything. */
export function initPaperSheet(using?: SheetRoutes): void {
  if (started) return;
  started = true;
  if (using) routes = using;
  // The fragment's own styles first, then the sheet's, which adjust them.
  adoptStyles('preview', previewStyles);
  adoptStyles('sheet', sheetStyles);
  // Capture, so a press on Close or the veil is handled before anything under it.
  document.addEventListener('click', onClick, { capture: true });
  document.addEventListener('keydown', onKeydown);
  document.addEventListener('pointerdown', onPointerDown);
  document.addEventListener('pointermove', onPointerMove);
  document.addEventListener('pointerup', onPointerUp);
  document.addEventListener('pointercancel', onPointerUp);
  document.addEventListener('astro:before-swap', onBeforeSwap);
  document.addEventListener('astro:page-load', sync);
  window.addEventListener('popstate', sync);
  window.addEventListener('hashchange', sync);
  // The pane arriving - the window widened, Preview turned on, Scout undocked - takes
  // over from a sheet that is up.
  window.matchMedia(WIDE).addEventListener('change', sync);
  document.addEventListener(PREFS_EVENT, sync);
  document.addEventListener(LAYOUT_EVENT, sync);
  // The page-load that brought this module in has already fired.
  sync();
}

/** Forget everything. For tests, which share one document. */
export function resetPaperSheet(): void {
  onBeforeSwap();
  root()?.remove();
}
