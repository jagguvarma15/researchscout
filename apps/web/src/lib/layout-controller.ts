// One listener for the layout controls that are plain markup: the view switch in a list's
// toolbar ([data-set-view]), its preview toggle ([data-toggle-split]) and the rail's
// collapse button ([data-toggle-rail]), plus the "[" shortcut. The look itself is CSS keyed on html attributes that the pre-paint script
// has already set, so a control is right before this module runs; what this adds is the
// press, and the aria-pressed state a stylesheet cannot write.

import {
  DOCK_COLUMN,
  LAYOUT_EVENT,
  PREFS_EVENT,
  updatePrefs,
  withViewTransition,
  type View,
} from './prefs';

// The rail is a column only above this width; below it is a drawer with nothing to collapse.
const WIDE = '(min-width: 64.01rem)';
// The preview pane needs this much room beside a list; narrower and there is no pane.
const SPLIT_WIDE = '(min-width: 80rem)';

let started = false;

function currentView(): 'list' | View {
  const view = document.documentElement.dataset.view;
  return view === 'cards' || view === 'table' ? view : 'list';
}

function railCollapsed(): boolean {
  return document.documentElement.dataset.rail === 'collapsed';
}

function splitOn(): boolean {
  return document.documentElement.dataset.split === 'on';
}

let previewRequested = false;

/**
 * Bring in the preview pane's code the first time the pane is actually on screen: the
 * preference on, the window wide enough, and a list on the page that has one. Everyone
 * else never downloads it.
 */
export function loadPreviewWhenNeeded(): void {
  if (previewRequested || !splitOn() || !window.matchMedia(SPLIT_WIDE).matches) return;
  if (document.querySelector('[data-preview-pane]') === null) return;
  previewRequested = true;
  void import('./preview-controller')
    .then((module) => module.initPreviewController())
    .catch(() => {
      // A failed chunk load leaves titles as ordinary links; try again on the next page.
      // The pane stops promising a paper that is not coming.
      previewRequested = false;
      document.querySelector('[data-preview-skeleton]')?.remove();
    });
}

/** Close every open menu but the one a press landed in. True when one was closed. */
function closeMenus(except: EventTarget | null, refocus = false): boolean {
  let closed = false;
  for (const menu of document.querySelectorAll<HTMLDetailsElement>('details[data-menu][open]')) {
    if (except instanceof Node && menu.contains(except)) continue;
    // Escape leaves the keyboard where the menu was opened from.
    if (refocus && menu.contains(document.activeElement)) menu.querySelector('summary')?.focus();
    menu.open = false;
    closed = true;
  }
  return closed;
}

/** Bring every layout control on the page in line with the attributes on <html>. */
export function syncLayoutControls(root: ParentNode = document): void {
  const view = currentView();
  for (const button of root.querySelectorAll<HTMLElement>('[data-set-view]')) {
    button.setAttribute('aria-pressed', String(button.dataset.setView === view));
  }
  const collapsed = railCollapsed();
  const label = collapsed ? 'Expand the side rail' : 'Collapse the side rail';
  for (const button of root.querySelectorAll<HTMLElement>('[data-toggle-rail]')) {
    button.setAttribute('aria-pressed', String(collapsed));
    button.setAttribute('aria-label', label);
    button.title = `${label} ([)`;
  }
  const split = splitOn();
  for (const button of root.querySelectorAll<HTMLElement>('[data-toggle-split]')) {
    button.setAttribute('aria-pressed', String(split));
  }
}

export function setView(view: 'list' | View): void {
  if (view === currentView()) return;
  // The rows keep their places in the document and only their arrangement changes, so the
  // cross-fade reads as the list re-forming rather than a page change.
  withViewTransition(() => {
    updatePrefs({ view: view === 'list' ? null : view });
  });
}

export function toggleRail(): void {
  // Beside Scout's docked column the rail is icons because the column needs the room, not
  // because the reader chose it: there is nothing of theirs to toggle, and reading the
  // attribute here would quietly throw away the choice they did make.
  const root = document.documentElement;
  if (root.dataset.scout === 'docked' && window.matchMedia(DOCK_COLUMN).matches) return;
  updatePrefs({ rail: railCollapsed() ? null : 'collapsed' });
}

export function toggleSplit(): void {
  withViewTransition(() => {
    updatePrefs({ split: splitOn() ? 'off' : null });
  });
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

/** Start the controller. Safe to call more than once; only the first call does anything. */
export function initLayoutController(): void {
  if (started) return;
  started = true;

  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const viewButton = target?.closest<HTMLElement>('[data-set-view]');
    if (viewButton) {
      const view = viewButton.dataset.setView;
      if (view === 'list' || view === 'cards' || view === 'table') setView(view);
      return;
    }
    if (target?.closest('[data-toggle-split]')) {
      toggleSplit();
      return;
    }
    if (target?.closest('[data-toggle-rail]')) toggleRail();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== '[' || event.metaKey || event.ctrlKey || event.altKey) return;
    if (isTyping(event.target) || !window.matchMedia(WIDE).matches) return;
    event.preventDefault();
    toggleRail();
  });
  // Every change, whoever made it - a press here, a preset in the settings drawer.
  document.addEventListener(PREFS_EVENT, () => {
    syncLayoutControls();
    loadPreviewWhenNeeded();
  });
  // Scout docked or left, or the window crossed a width the docked layout turns on: the
  // pane may have come back, and with it the need for its code.
  document.addEventListener(LAYOUT_EVENT, () => {
    syncLayoutControls();
    loadPreviewWhenNeeded();
  });
  // The first load and every soft navigation bring new buttons.
  document.addEventListener('astro:page-load', () => {
    syncLayoutControls();
    loadPreviewWhenNeeded();
  });
  window.matchMedia(SPLIT_WIDE).addEventListener('change', loadPreviewWhenNeeded);
  // A small menu built on <details data-menu> (the feed heading's window and order) opens
  // on its own; these let go of it the way a menu should - a press anywhere else, Escape.
  document.addEventListener('click', (event) => closeMenus(event.target));
  document.addEventListener('keydown', (event) => {
    // Claimed when it closed something, so the same Escape does not also close the
    // preview behind the menu.
    if (event.key === 'Escape' && closeMenus(null, true)) event.preventDefault();
  });
}
