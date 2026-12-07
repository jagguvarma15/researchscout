// Where Scout's conversation is shown: in the panel under the search field, where it has
// always been, or in a place of its own that stays open while the reader moves around the
// site. On a window with room that place is a column docked at the right edge, and the page
// makes room for it; on anything narrower it is a sheet over the page.
//
// This module is the small part every page loads: the state, the choice kept on this
// device, and the attribute on <html> the layout reads. The panel itself - its component,
// its styles, the thread it shares with the search field - is fetched the first time it is
// shown (lib/scout-dock.ts).
//
// The conversation is not here. It is the one in lib/chat-state.svelte.ts whichever place
// shows it, so docking moves nothing and loses nothing.

import { DOCK_COLUMN, DOCK_ROOMY, relayout } from './prefs';

/** Kept on this device, not with the account: it is about this window, like the theme. */
export const DOCK_KEY = 'rs-scout-dock';

export const dock = $state({
  /** The reader's choice of the column. It only shows where there is room for one. */
  docked: false,
  /** The sheet is up. Never remembered: a page should not open with a sheet over it. */
  sheet: false,
  /** Bumped whenever Scout is asked for, so the composer takes focus each time. */
  focus: 0,
  /** Whether the window has room for the column. */
  column: false,
  /** Bumped when the conversation goes back to the search field, which then opens on it. */
  reveal: 0,
});

let started = false;
let loading: Promise<unknown> | null = null;

function load(): void {
  // Never on the server, which renders the search field but mounts nothing: saying so
  // here keeps the panel's code and styles out of the server build altogether.
  if (import.meta.env.SSR) return;
  loading ??= import('./scout-dock')
    .then((module) => module.mountDock())
    .catch(() => {
      // A failed chunk load: nothing is mounted, so nothing claims to be open. The next
      // press tries again.
      loading = null;
      dock.sheet = false;
      if (dock.docked) setDocked(false);
    });
}

function setDocked(on: boolean): void {
  dock.docked = on;
  try {
    if (on) localStorage.setItem(DOCK_KEY, '1');
    else localStorage.removeItem(DOCK_KEY);
  } catch {
    // Private mode or a full quota: the column still shows, it just will not survive a reload.
  }
  if (on) document.documentElement.dataset.scout = 'docked';
  else delete document.documentElement.dataset.scout;
  relayout();
}

/** True when Scout has a place of its own on screen right now. */
export function dockShown(): boolean {
  return dock.sheet || (dock.docked && dock.column);
}

/** Show Scout in its own place - the column where there is room, the sheet where not. */
export function openDock(): void {
  if (dock.column) {
    if (!dock.docked) setDocked(true);
  } else {
    dock.sheet = true;
  }
  dock.focus += 1;
  load();
}

/** Put Scout away; the conversation stays where the search field can show it. */
export function closeDock(): void {
  if (dock.sheet) dock.sheet = false;
  else if (dock.docked) setDocked(false);
}

/** Leave the column and show the conversation under the search field again. */
export function undock(): void {
  closeDock();
  dock.reveal += 1;
}

function onWidth(): void {
  dock.column = window.matchMedia(DOCK_COLUMN).matches;
  // A sheet is for a window with no room for the column; once there is room it has no
  // reason to stay over the page.
  if (dock.column) dock.sheet = false;
  relayout();
  if (dock.docked && dock.column) load();
}

/** Read the device's choice and watch the window. Safe to call more than once. */
export function initDock(): void {
  if (started) return;
  started = true;
  // The pre-paint script has already read the stored choice onto <html>.
  dock.docked = document.documentElement.dataset.scout === 'docked';
  dock.column = window.matchMedia(DOCK_COLUMN).matches;
  if (dock.docked && dock.column) load();
  window.matchMedia(DOCK_COLUMN).addEventListener('change', onWidth);
  window.matchMedia(DOCK_ROOMY).addEventListener('change', onWidth);
}

/** Forget everything. For tests, which share one document. */
export function resetDock(): void {
  started = false;
  loading = null;
  dock.docked = false;
  dock.sheet = false;
  dock.focus = 0;
  dock.column = false;
  dock.reveal = 0;
}
