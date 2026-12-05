// The paper page's related work: one tab strip over its lists (cited by, references,
// similar), and "Show all" for a list longer than its first few rows.
//
// The markup is complete without this module. Every list is in the page, the first one
// marked data-active; the stylesheet shows only the active one once the pre-paint script
// has run (html[data-theme]) and stacks them all, under their own headings, when it has
// not. So there is nothing to build here and nothing to flash: a press moves data-active
// and aria-selected, and that is all.
//
// One delegated listener for the whole document, the same shape as the save and library
// controllers, so it needs no start-up per page and survives client-side navigation.

const ROOT = '[data-related]';
const TAB = '[data-rel-tab]';
const PANEL = '[data-rel-panel]';

let started = false;

function tabsOf(root: Element): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(TAB)];
}

/** Show the list a tab stands for. Returns false when the tab has no list to show. */
export function selectRelatedTab(tab: HTMLElement, options: { focus?: boolean } = {}): boolean {
  const root = tab.closest(ROOT);
  const target = tab.getAttribute('aria-controls');
  if (!root || !target) return false;
  const panels = [...root.querySelectorAll<HTMLElement>(PANEL)];
  if (!panels.some((panel) => panel.id === target)) return false;
  for (const other of tabsOf(root)) {
    const on = other === tab;
    other.setAttribute('aria-selected', on ? 'true' : 'false');
    // One stop in the tab order for the strip; the arrow keys move within it.
    other.tabIndex = on ? 0 : -1;
  }
  for (const panel of panels) panel.toggleAttribute('data-active', panel.id === target);
  if (options.focus) tab.focus();
  return true;
}

function showAll(button: HTMLElement): void {
  const panel = button.closest<HTMLElement>(PANEL);
  if (!panel) return;
  const rows = [...panel.querySelectorAll<HTMLElement>('li[data-paper-id]')];
  const lead = Number.parseInt(button.dataset.relAll ?? '', 10);
  panel.setAttribute('data-all', '');
  button.remove();
  // The button that held the focus is gone: hand it to the first row it revealed.
  const first = Number.isFinite(lead) ? rows[lead] : undefined;
  first?.querySelector<HTMLElement>('a.title')?.focus({ preventScroll: true });
}

function onClick(event: MouseEvent): void {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  const tab = target.closest<HTMLElement>(TAB);
  if (tab) {
    selectRelatedTab(tab);
    return;
  }
  const all = target.closest<HTMLElement>('[data-rel-all]');
  if (all) showAll(all);
}

function onKeydown(event: KeyboardEvent): void {
  const tab = event.target instanceof Element ? event.target.closest<HTMLElement>(TAB) : null;
  const root = tab?.closest(ROOT);
  if (!tab || !root) return;
  const tabs = tabsOf(root);
  const at = tabs.indexOf(tab);
  let next: number;
  if (event.key === 'ArrowRight') next = (at + 1) % tabs.length;
  else if (event.key === 'ArrowLeft') next = (at - 1 + tabs.length) % tabs.length;
  else if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = tabs.length - 1;
  else return;
  event.preventDefault();
  selectRelatedTab(tabs[next], { focus: true });
}

/** Start the listener. Safe to call more than once; only the first call does anything. */
export function initRelatedTabs(): void {
  if (started) return;
  started = true;
  document.addEventListener('click', onClick);
  document.addEventListener('keydown', onKeydown);
}
