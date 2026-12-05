// One listener for every save button on the page (components/SaveButton.astro).
//
// The buttons are plain markup with their state in aria-pressed. This module toggles them
// through the same-origin proxy, keeps two buttons for the same paper in step (the feed row
// and the reading-list preview above it), reports a failure in the button's own status
// region, and remembers recent toggles so a page that was rendered before the toggle -
// a browser-cached copy, a restored back/forward page, a fragment injected later - shows
// the state the reader left, not the one the server saw.

import { SAVE_CHANGED } from './list-events';

const MEMORY_KEY = 'rs-save-memory';
// How long a toggle outranks what the server rendered. Longer than the brief private cache
// on paper pages (15 seconds) with room to spare, and short enough that a change made in
// another tab or on another device is believed again almost at once.
const MEMORY_TTL_MS = 30_000;
const FAILURE_MS = 4000;

const SAVE_LABEL = 'Save to reading list';
const UNSAVE_LABEL = 'Remove from reading list';

type Memory = Map<string, { saved: boolean; at: number }>;

const memory: Memory = new Map();
const failureTimers = new WeakMap<Element, ReturnType<typeof setTimeout>>();
let started = false;

function loadMemory(): void {
  try {
    const raw = sessionStorage.getItem(MEMORY_KEY);
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
    for (const [id, entry] of Object.entries(parsed)) {
      if (!Array.isArray(entry) || typeof entry[1] !== 'number') continue;
      memory.set(id, { saved: entry[0] === 1, at: entry[1] });
    }
  } catch {
    // Private mode, a full quota, or a hand-edited value: start without a memory.
  }
}

function storeMemory(): void {
  try {
    const plain: Record<string, [0 | 1, number]> = {};
    for (const [id, entry] of memory) plain[id] = [entry.saved ? 1 : 0, entry.at];
    sessionStorage.setItem(MEMORY_KEY, JSON.stringify(plain));
  } catch {
    // The in-memory copy still covers this page and every soft navigation from it.
  }
}

function prune(now: number): void {
  for (const [id, entry] of memory) {
    if (now - entry.at > MEMORY_TTL_MS) memory.delete(id);
  }
}

function buttonsFor(paperId: string, root: ParentNode = document): HTMLButtonElement[] {
  // Compared in code rather than built into a selector: paper ids carry colons, dots and
  // slashes, and one that needed escaping would silently match nothing.
  return [...root.querySelectorAll<HTMLButtonElement>('button[data-save]')].filter(
    (button) => button.dataset.save === paperId,
  );
}

function isSaved(button: HTMLButtonElement): boolean {
  return button.getAttribute('aria-pressed') === 'true';
}

function paint(button: HTMLButtonElement, saved: boolean): void {
  const label = saved ? UNSAVE_LABEL : SAVE_LABEL;
  button.setAttribute('aria-pressed', saved ? 'true' : 'false');
  button.setAttribute('aria-label', label);
  button.title = label;
}

// For whatever else on the page shows a paper's place in the reading list (the card on the
// paper page): it follows the buttons rather than asking the server again.
function notify(id: string, saved: boolean): void {
  document.dispatchEvent(new CustomEvent(SAVE_CHANGED, { detail: { id, saved } }));
}

function statusOf(button: HTMLButtonElement): HTMLElement | null {
  return button.parentElement?.querySelector<HTMLElement>('[data-save-status]') ?? null;
}

function showFailure(button: HTMLButtonElement): void {
  const status = statusOf(button);
  if (!status) return;
  clearTimeout(failureTimers.get(status));
  status.textContent = 'Save failed - try again';
  // Cleared so a stale warning never outlives its moment.
  failureTimers.set(
    status,
    setTimeout(() => {
      status.textContent = '';
    }, FAILURE_MS),
  );
}

function clearFailure(button: HTMLButtonElement): void {
  const status = statusOf(button);
  if (!status) return;
  clearTimeout(failureTimers.get(status));
  status.textContent = '';
}

/**
 * Bring every save button under `root` in line with toggles made in the last few seconds.
 * Runs after each navigation; call it yourself after injecting markup that has buttons.
 */
export function reconcileSaveButtons(root: ParentNode = document): void {
  prune(Date.now());
  if (memory.size === 0) return;
  for (const button of root.querySelectorAll<HTMLButtonElement>('button[data-save]')) {
    const id = button.dataset.save ?? '';
    const entry = memory.get(id);
    if (entry && entry.saved !== isSaved(button)) {
      paint(button, entry.saved);
      notify(id, entry.saved);
    }
  }
}

async function toggle(button: HTMLButtonElement): Promise<void> {
  const paperId = button.dataset.save;
  if (!paperId || button.disabled) return;
  const next = !isSaved(button);
  const twins = buttonsFor(paperId);
  for (const twin of twins) twin.disabled = true;
  clearFailure(button);

  let ok = false;
  try {
    const response = await fetch(`/api/papers/${paperId}/save`, {
      method: next ? 'POST' : 'DELETE',
    });
    ok = response.ok;
  } catch {
    ok = false;
  }

  // Looked up again: a navigation during the request may have replaced the buttons.
  for (const twin of new Set([...twins, ...buttonsFor(paperId)])) {
    twin.disabled = false;
    if (ok) paint(twin, next);
  }
  if (!ok) {
    showFailure(button);
    return;
  }
  const now = Date.now();
  prune(now);
  memory.set(paperId, { saved: next, at: now });
  storeMemory();
  notify(paperId, next);
  // The pop belongs to the button that was pressed, and only when it saved something.
  if (next) button.classList.add('pop');
}

/** Start the controller. Safe to call more than once; only the first call does anything. */
export function initSaveController(): void {
  if (started) return;
  started = true;
  loadMemory();

  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target.closest('button[data-save]') : null;
    if (target instanceof HTMLButtonElement) void toggle(target);
  });
  document.addEventListener('animationend', (event) => {
    const target = event.target instanceof Element ? event.target.closest('button[data-save]') : null;
    target?.classList.remove('pop');
  });
  // The first load, every soft navigation, and a page restored from the back/forward cache.
  document.addEventListener('astro:page-load', () => reconcileSaveButtons());
  window.addEventListener('pageshow', () => reconcileSaveButtons());
}

/** Forget every remembered toggle. For tests, which share one document. */
export function forgetSaveMemory(): void {
  memory.clear();
}
