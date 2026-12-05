// One listener for the reading list (pages/saved.astro): the status buttons on every row
// and in the preview pane, the counts on the tabs and sections, where a row goes when its
// status changes, and Undo. The paper page uses it too, for the one paper it is about.
//
// The rows are plain markup (components/LibraryStatus.astro holds a row's status, tags and
// note in data attributes) and this module is the only script that changes them, the same
// shape as the save and layout controllers. Only those two pages import it.
//
// On the paper page there is no row. The record lives in the page's reading-list card
// ([data-library-card], which is also its [data-library-page] and [data-library-for]), and
// the card shows or hides as the page's save button is pressed.
//
// Where a changed row goes depends on what the page is showing:
// - grouped (the All tab): the row moves to the top of its new section;
// - filtered (a status tab): the row no longer belongs on the page and collapses out. It
//   is hidden rather than removed, so Undo puts it back exactly where it was.

import {
  isStatus,
  moveCount,
  movedMessage,
  parseTags,
  STATUS_LABEL,
  type Status,
} from './library';
import { PREVIEW_SHOWN, ROWS_CHANGED, SAVE_CHANGED } from './list-events';
import { prefersReducedMotion } from './motion';

const ROW = 'li[data-paper-id]';
const TOAST_MS = 8000;
const COLLAPSE_MS = 400;

export interface LibraryEntry {
  id: string;
  title: string;
  status: Status;
  tags: string[];
  note: string | null;
}

interface Origin {
  parent: Element;
  next: Element | null;
}

interface Undo {
  id: string;
  to: Status;
  origin: Origin | null;
}

let started = false;
let undo: Undo | null = null;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
const busy = new Set<string>();
const leaving = new WeakMap<Element, ReturnType<typeof setTimeout>>();

function page(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-library-page]');
}

function rowFor(id: string): HTMLElement | null {
  // Compared in code: ids carry colons, dots and slashes that a selector would need escaped.
  const scope = page();
  if (!scope) return null;
  return (
    [...scope.querySelectorAll<HTMLElement>(ROW)].find((row) => row.dataset.paperId === id) ?? null
  );
}

function mirrorsFor(id: string): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[data-library-for]')].filter(
    (block) => block.dataset.libraryFor === id,
  );
}

function cardFor(id: string): HTMLElement | null {
  return mirrorsFor(id).find((block) => block.hasAttribute('data-library-card')) ?? null;
}

function holderFor(id: string): HTMLElement | null {
  const row = rowFor(id);
  if (row) return row.querySelector<HTMLElement>('[data-library]');
  // A page about one paper has no row: its reading-list card keeps the record itself.
  return cardFor(id)?.querySelector<HTMLElement>('[data-library]') ?? null;
}

/** The paper a control or an edit button belongs to, in a row or in the preview pane. */
export function libraryIdOf(target: Element): string | null {
  return (
    target.closest<HTMLElement>('[data-library-for]')?.dataset.libraryFor ??
    target.closest<HTMLElement>(ROW)?.dataset.paperId ??
    null
  );
}

/** What the reader keeps with a paper on this page, or null when it is not on it. */
export function libraryEntry(id: string): LibraryEntry | null {
  const holder = holderFor(id);
  if (!holder) return null;
  const status = holder.dataset.status;
  return {
    id,
    title: holder.dataset.title ?? '',
    status: isStatus(status) ? status : 'to-read',
    tags: parseTags(holder.dataset.tags),
    note: holder.dataset.note ? holder.dataset.note : null,
  };
}

function isRendered(element: Element): boolean {
  return !element.closest('[hidden]') && !element.closest('details:not([open])');
}

function notifyRows(): void {
  document.dispatchEvent(new CustomEvent(ROWS_CHANGED));
}

// --- the message and Undo -----------------------------------------------------------

function toastParts() {
  const toast = document.querySelector<HTMLElement>('[data-library-toast]');
  return {
    toast,
    message: toast?.querySelector<HTMLElement>('[data-library-message]') ?? null,
    button: toast?.querySelector<HTMLButtonElement>('[data-library-undo]') ?? null,
  };
}

function hideToast(): void {
  clearTimeout(toastTimer);
  undo = null;
  const { toast, message, button } = toastParts();
  if (message) message.textContent = '';
  // Not the hidden attribute: a live region inside a hidden element is not one, and the
  // next message would go unheard. The stylesheet fades the box; the button, which could
  // otherwise be tabbed to while invisible, is what gets hidden.
  if (button) button.hidden = true;
  if (toast) delete toast.dataset.open;
}

/** Say something in the page's status line, with an Undo when there is one to offer. */
export function announce(text: string, offer: Undo | null = null): void {
  const { toast, message, button } = toastParts();
  clearTimeout(toastTimer);
  undo = offer;
  if (!toast || !message) return;
  message.textContent = text;
  if (button) button.hidden = offer === null;
  toast.dataset.open = '';
  toastTimer = setTimeout(hideToast, TOAST_MS);
}

// --- painting -----------------------------------------------------------------------

function controlsFor(id: string): HTMLElement[] {
  const holder = holderFor(id);
  const mirrored = mirrorsFor(id).flatMap((block) => [
    ...block.querySelectorAll<HTMLElement>('.lib-status'),
  ]);
  // A card's own control is both the holder and inside a mirror: once is enough.
  return [...new Set(holder ? [holder, ...mirrored] : mirrored)];
}

function paint(id: string, status: Status): void {
  const holder = holderFor(id);
  if (holder) holder.dataset.status = status;
  for (const control of controlsFor(id)) {
    for (const button of control.querySelectorAll<HTMLButtonElement>('button[data-set-status]')) {
      button.setAttribute('aria-pressed', button.dataset.setStatus === status ? 'true' : 'false');
    }
  }
}

function setDisabled(id: string, disabled: boolean): void {
  for (const control of controlsFor(id)) {
    for (const button of control.querySelectorAll<HTMLButtonElement>('button[data-set-status]')) {
      button.disabled = disabled;
    }
  }
}

function readCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const node of document.querySelectorAll<HTMLElement>('[data-count-for]')) {
    const value = Number.parseInt(node.textContent ?? '', 10);
    if (node.dataset.countFor && Number.isFinite(value)) counts[node.dataset.countFor] = value;
  }
  return counts;
}

function writeCounts(counts: Record<string, number>): void {
  for (const node of document.querySelectorAll<HTMLElement>('[data-count-for]')) {
    const value = counts[node.dataset.countFor ?? ''];
    if (value !== undefined) node.textContent = String(value);
  }
}

// --- placing a row ------------------------------------------------------------------

function refreshSections(scope: HTMLElement): void {
  for (const section of scope.querySelectorAll<HTMLElement>('[data-status-section]')) {
    section.hidden = section.querySelector(`[data-status-list] > ${ROW}`) === null;
  }
}

function refreshEmptied(scope: HTMLElement): void {
  const note = scope.querySelector<HTMLElement>('[data-library-none]');
  if (!note) return;
  note.hidden = [...scope.querySelectorAll<HTMLElement>(ROW)].some((row) => !row.hidden);
}

function settle(row: HTMLElement): void {
  clearTimeout(leaving.get(row));
  leaving.delete(row);
  row.classList.remove('going');
  row.style.removeProperty('height');
}

function leave(row: HTMLElement, scope: HTMLElement): void {
  const finish = () => {
    settle(row);
    row.hidden = true;
    refreshEmptied(scope);
    notifyRows();
  };
  if (prefersReducedMotion()) {
    finish();
    return;
  }
  // The dismiss collapse the feed uses (PaperRow's .going rules): a fixed height is what
  // lets the height transition to nothing.
  row.style.height = `${row.offsetHeight}px`;
  requestAnimationFrame(() => {
    row.classList.add('going');
    row.style.height = '0px';
  });
  leaving.set(row, setTimeout(finish, COLLAPSE_MS));
}

/**
 * Put the row where its new status belongs. Returns where it was, when it moved, so Undo
 * can put it back in the same place rather than at the top of its old section.
 */
function place(row: HTMLElement, to: Status, back: Origin | null): Origin | null {
  const scope = page();
  if (!scope) return null;
  if (scope.dataset.mode === 'grouped') {
    const list = scope.querySelector<HTMLElement>(
      `[data-status-section="${to}"] [data-status-list]`,
    );
    if (!list) return null;
    const origin: Origin | null = row.parentElement
      ? { parent: row.parentElement, next: row.nextElementSibling }
      : null;
    if (back && back.parent === list && back.parent.isConnected) {
      list.insertBefore(row, back.next?.parentElement === list ? back.next : null);
    } else {
      list.prepend(row);
    }
    refreshSections(scope);
    notifyRows();
    return origin;
  }
  const filter = scope.dataset.filter;
  if (!isStatus(filter)) return null;
  if (to === filter) {
    settle(row);
    row.hidden = false;
    refreshEmptied(scope);
    notifyRows();
  } else {
    leave(row, scope);
  }
  return null;
}

// --- changing a status --------------------------------------------------------------

async function patch(id: string, body: Record<string, unknown>): Promise<boolean> {
  try {
    const response = await fetch(`/api/papers/${id}/save`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** Change a paper's reading status. `back` is set when this is an Undo. */
export async function setStatus(
  id: string,
  to: Status,
  options: { back?: Origin | null; undoable?: boolean; pressed?: HTMLElement | null } = {},
): Promise<void> {
  const entry = libraryEntry(id);
  if (!entry || entry.status === to || busy.has(id)) return;
  const from = entry.status;
  busy.add(id);
  setDisabled(id, true);
  const ok = await patch(id, { status: to });
  busy.delete(id);
  setDisabled(id, false);
  if (!ok) {
    announce(`Could not move this to ${STATUS_LABEL[to]} - try again`);
    return;
  }

  paint(id, to);
  writeCounts(moveCount(readCounts(), from, to));
  const row = rowFor(id);
  const origin = row ? place(row, to, options.back ?? null) : null;
  const undoable = options.undoable ?? true;
  announce(movedMessage(entry.title, to), undoable ? { id, to: from, origin } : null);

  // Moving a node drops the focus it held, and a row that left the page took its buttons
  // with it: hand the focus to something that is still there.
  const pressed = options.pressed;
  if (pressed?.isConnected && isRendered(pressed)) {
    const twin = pressed.closest('.lib-status')?.querySelector<HTMLElement>('[aria-pressed="true"]');
    (twin ?? pressed).focus({ preventScroll: true });
  } else if (pressed && undoable) {
    toastParts().button?.focus({ preventScroll: true });
  }
}

// --- tags and note ------------------------------------------------------------------

function tagLink(tag: string): HTMLAnchorElement {
  const link = document.createElement('a');
  link.className = 'pill lib-tag';
  link.href = `/saved?tag=${encodeURIComponent(tag)}`;
  link.textContent = tag;
  return link;
}

function renderRow(id: string): void {
  const row = rowFor(id);
  const entry = libraryEntry(id);
  const holder = holderFor(id);
  if (!row || !entry || !holder) return;
  for (const stale of row.querySelectorAll('.lib-tag')) stale.remove();
  // Before the note mark, which is where the server put them: chips, mark, controls.
  const anchor = row.querySelector('.lib-note') ?? holder.closest('.lib-tools') ?? holder;
  for (const tag of entry.tags) anchor.before(tagLink(tag));
  const mark = row.querySelector<HTMLElement>('.lib-note');
  if (mark) {
    mark.hidden = entry.note === null;
    mark.title = entry.note ?? '';
  }
}

/** Build the reading-list block under a previewed paper from the row's own record. */
function renderPane(id: string): void {
  const article = [...document.querySelectorAll<HTMLElement>('[data-preview-of]')].find(
    (candidate) => candidate.dataset.previewOf === id,
  );
  if (!article) return;
  for (const stale of article.querySelectorAll('[data-library-for]')) stale.remove();
  const entry = libraryEntry(id);
  const holder = holderFor(id);
  if (!entry || !holder) return;

  const block = document.createElement('section');
  block.className = 'pv-library';
  block.dataset.libraryFor = id;

  const heading = document.createElement('h3');
  heading.className = 'pv-library-title';
  heading.textContent = 'In your reading list';
  block.append(heading);

  // The row's control, copied with its icons and its scope; the record stays on the row.
  const control = holder.cloneNode(true) as HTMLElement;
  for (const name of ['data-library', 'data-status', 'data-tags', 'data-note', 'data-title']) {
    control.removeAttribute(name);
  }
  for (const button of control.querySelectorAll<HTMLButtonElement>('button')) button.disabled = false;
  block.append(control);

  if (entry.tags.length > 0) {
    const tags = document.createElement('p');
    tags.className = 'pv-library-tags';
    tags.append(...entry.tags.map(tagLink));
    block.append(tags);
  }
  if (entry.note) {
    const note = document.createElement('p');
    note.className = 'pv-library-note';
    note.textContent = entry.note;
    block.append(note);
  }
  const edit = document.createElement('button');
  edit.type = 'button';
  edit.className = 'btn btn-ghost pv-library-edit';
  edit.dataset.editLibrary = '';
  edit.textContent = editLabel(entry);
  block.append(edit);

  // Beside the other things a reader does with the paper, not under a long abstract.
  const actions = article.querySelector('.pv-actions');
  if (actions) actions.after(block);
  else article.append(block);
}

function editLabel(entry: LibraryEntry): string {
  return entry.tags.length > 0 || entry.note ? 'Edit tags and note' : 'Add tags or a note';
}

/** Bring the paper page's reading-list card in line with the record it holds. */
function renderCard(id: string): void {
  const card = cardFor(id);
  const entry = libraryEntry(id);
  if (!card || !entry) return;
  const tags = card.querySelector<HTMLElement>('[data-library-tags]');
  if (tags) {
    tags.replaceChildren(...entry.tags.map(tagLink));
    tags.hidden = entry.tags.length === 0;
  }
  const note = card.querySelector<HTMLElement>('[data-library-note]');
  if (note) {
    note.textContent = entry.note ?? '';
    note.hidden = entry.note === null;
  }
  const edit = card.querySelector<HTMLElement>('[data-edit-library]');
  if (edit) edit.textContent = editLabel(entry);
}

/** The editor saved: bring the row and the preview pane in line with what was stored. */
export function applyLibraryEdit(id: string, change: { tags: string[]; note: string | null }): void {
  const holder = holderFor(id);
  if (!holder) return;
  holder.dataset.tags = JSON.stringify(change.tags);
  holder.dataset.note = change.note ?? '';
  renderRow(id);
  renderPane(id);
  renderCard(id);
  announce('Saved your tags and note');
}

/**
 * The page's save button changed for the paper a card is about. Removing a paper deletes
 * what was kept with it, so a card that comes back starts from an empty record.
 */
function onSaveChanged(event: Event): void {
  const detail = (event as CustomEvent<{ id?: string; saved?: boolean }>).detail;
  if (typeof detail?.id !== 'string') return;
  const card = cardFor(detail.id);
  if (!card) return;
  if (!detail.saved) {
    const holder = holderFor(detail.id);
    if (holder) {
      holder.dataset.tags = '[]';
      holder.dataset.note = '';
    }
    paint(detail.id, 'to-read');
    renderCard(detail.id);
    if (undo?.id === detail.id) hideToast();
  }
  card.hidden = !detail.saved;
}

// --- listeners ----------------------------------------------------------------------

function onClick(event: MouseEvent): void {
  if (!page()) return;
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;

  if (target.closest('[data-library-undo]')) {
    const offer = undo;
    if (!offer) return;
    hideToast();
    void setStatus(offer.id, offer.to, { back: offer.origin, undoable: false }).then(() => {
      (rowFor(offer.id) ?? cardFor(offer.id))
        ?.querySelector<HTMLElement>('.lib-status [aria-pressed="true"]')
        ?.focus({ preventScroll: true });
    });
    return;
  }

  const button = target.closest<HTMLButtonElement>('button[data-set-status]');
  if (!button) return;
  const id = libraryIdOf(button);
  const to = button.dataset.setStatus;
  if (id && isStatus(to)) void setStatus(id, to, { pressed: button });
}

function onPreviewShown(event: Event): void {
  if (!page()) return;
  const id = (event as CustomEvent<{ id?: string }>).detail?.id;
  if (typeof id === 'string') renderPane(id);
}

/** Start the controller. Safe to call more than once; only the first call does anything. */
export function initLibraryController(): void {
  if (started) return;
  started = true;
  document.addEventListener('click', onClick);
  document.addEventListener(PREVIEW_SHOWN, onPreviewShown);
  document.addEventListener(SAVE_CHANGED, onSaveChanged);
  // A new page has its own rows and its own message line; an Undo from the last one would
  // point at a row that is gone.
  document.addEventListener('astro:page-load', hideToast);
}

/** Forget everything. For tests, which share one document. */
export function resetLibraryController(): void {
  clearTimeout(toastTimer);
  undo = null;
  busy.clear();
}
