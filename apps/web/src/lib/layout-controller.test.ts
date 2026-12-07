import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { initLayoutController, syncLayoutControls } from './layout-controller';
import { LAYOUT_EVENT, readPrefs, relayout, updatePrefs } from './prefs';

// The same storage dodge prefs.test.ts documents: Node defines a throwing localStorage.
let store: Map<string, string>;
let wide = true;

const SWITCH = `
  <div role="group" aria-label="View">
    <button type="button" data-set-view="list" aria-pressed="true">List</button>
    <button type="button" data-set-view="cards" aria-pressed="false"><svg><path /></svg>Cards</button>
    <button type="button" data-set-view="table" aria-pressed="false">Table</button>
  </div>
  <button type="button" data-toggle-split aria-pressed="false">Preview</button>
  <button type="button" data-toggle-rail aria-pressed="false">Collapse</button>
  <input id="field" />
`;

function pressed(): Record<string, string | null> {
  const state: Record<string, string | null> = {};
  for (const button of document.querySelectorAll<HTMLElement>('[data-set-view]')) {
    state[button.dataset.setView ?? ''] = button.getAttribute('aria-pressed');
  }
  return state;
}

function key(target: EventTarget, init: KeyboardEventInit) {
  target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
}

// jsdom has no matchMedia, and the controller subscribes to one query as it starts.
function stubMatchMedia() {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation(() => ({ matches: wide, addEventListener: vi.fn() }))
  );
}

beforeAll(() => {
  stubMatchMedia();
  initLayoutController();
});

beforeEach(() => {
  store = new Map();
  wide = true;
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  stubMatchMedia();
  for (const name of ['data-view', 'data-rail', 'data-split', 'data-motion']) {
    document.documentElement.removeAttribute(name);
  }
  document.body.innerHTML = SWITCH;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the view switch', () => {
  it('sets the view, the html attribute and the pressed state', () => {
    document.querySelector<HTMLElement>('[data-set-view="cards"]')?.click();
    expect(document.documentElement.getAttribute('data-view')).toBe('cards');
    expect(readPrefs().view).toBe('cards');
    expect(pressed()).toEqual({ list: 'false', cards: 'true', table: 'false' });
  });

  it('takes a press on the icon inside a button', () => {
    document.querySelector<SVGElement>('[data-set-view="cards"] path')?.dispatchEvent(
      new MouseEvent('click', { bubbles: true })
    );
    expect(document.documentElement.getAttribute('data-view')).toBe('cards');
  });

  it('list clears the key rather than storing a default', () => {
    updatePrefs({ view: 'table' });
    document.querySelector<HTMLElement>('[data-set-view="list"]')?.click();
    expect(document.documentElement.hasAttribute('data-view')).toBe(false);
    expect('view' in readPrefs()).toBe(false);
    expect(pressed()).toEqual({ list: 'true', cards: 'false', table: 'false' });
  });

  it('ignores a value it does not know', () => {
    document.body.innerHTML = '<button data-set-view="mosaic"></button>';
    document.querySelector<HTMLElement>('[data-set-view]')?.click();
    expect(document.documentElement.hasAttribute('data-view')).toBe(false);
  });

  it('follows a change made elsewhere, such as a preset in the settings drawer', () => {
    updatePrefs({ view: 'table' });
    expect(pressed()).toEqual({ list: 'false', cards: 'false', table: 'true' });
  });

  it('presses the right button on markup that arrives with a navigation', () => {
    document.documentElement.setAttribute('data-view', 'cards');
    document.body.innerHTML = SWITCH;
    document.dispatchEvent(new Event('astro:page-load'));
    expect(pressed()).toEqual({ list: 'false', cards: 'true', table: 'false' });
  });
});

describe('the rail toggle', () => {
  const toggle = () => document.querySelector<HTMLElement>('[data-toggle-rail]') as HTMLElement;

  it('collapses and expands, and names what the next press does', () => {
    toggle().click();
    expect(document.documentElement.getAttribute('data-rail')).toBe('collapsed');
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
    expect(toggle().getAttribute('aria-label')).toBe('Expand the side rail');
    toggle().click();
    expect(document.documentElement.hasAttribute('data-rail')).toBe(false);
    expect(toggle().getAttribute('aria-pressed')).toBe('false');
    expect(toggle().getAttribute('aria-label')).toBe('Collapse the side rail');
  });

  it('answers the [ key on a wide screen', () => {
    key(document.body, { key: '[' });
    expect(document.documentElement.getAttribute('data-rail')).toBe('collapsed');
  });

  it('leaves [ alone while typing, with a modifier, or where the rail is a drawer', () => {
    key(document.getElementById('field') as HTMLElement, { key: '[' });
    key(document.body, { key: '[', metaKey: true });
    key(document.body, { key: '[', ctrlKey: true });
    wide = false;
    key(document.body, { key: '[' });
    expect(document.documentElement.hasAttribute('data-rail')).toBe(false);
  });
});

describe('the preview toggle', () => {
  const toggle = () => document.querySelector<HTMLElement>('[data-toggle-split]') as HTMLElement;

  it('turns the split view off and on and keeps its pressed state', () => {
    // As the pre-paint script leaves a page for a reader with nothing stored.
    document.documentElement.setAttribute('data-split', 'on');
    toggle().click();
    expect(document.documentElement.hasAttribute('data-split')).toBe(false);
    expect(readPrefs().split).toBe('off');
    expect(toggle().getAttribute('aria-pressed')).toBe('false');
    toggle().click();
    expect(document.documentElement.getAttribute('data-split')).toBe('on');
    expect('split' in readPrefs()).toBe(false);
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
  });

  it('follows a preset in either direction', () => {
    updatePrefs({ view: 'table', rail: 'collapsed', split: null });
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
    updatePrefs({ view: 'cards', split: 'off' });
    expect(toggle().getAttribute('aria-pressed')).toBe('false');
  });
});

describe('syncLayoutControls', () => {
  it('reads the html attributes, which are what is painted', () => {
    document.documentElement.setAttribute('data-view', 'table');
    document.documentElement.setAttribute('data-rail', 'collapsed');
    syncLayoutControls();
    expect(pressed().table).toBe('true');
    expect(document.querySelector('[data-toggle-rail]')?.getAttribute('aria-pressed')).toBe('true');
  });
});

describe('beside a docked Scout', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('data-scout');
    relayout();
  });

  it('the rail is icons without the reader having chosen it, so its toggle does nothing', () => {
    document.documentElement.setAttribute('data-scout', 'docked');
    relayout();
    expect(document.documentElement.dataset.rail).toBe('collapsed');
    key(document.body, { key: '[' });
    document.querySelector<HTMLElement>('[data-toggle-rail]')?.click();
    // Neither press stored a preference, in either direction.
    expect(readPrefs().rail).toBeUndefined();
    expect(document.documentElement.dataset.rail).toBe('collapsed');
  });

  it('a choice the reader made before docking is still theirs after', () => {
    updatePrefs({ rail: 'collapsed' });
    document.documentElement.setAttribute('data-scout', 'docked');
    relayout();
    key(document.body, { key: '[' });
    expect(readPrefs().rail).toBe('collapsed');
    document.documentElement.removeAttribute('data-scout');
    relayout();
    expect(document.documentElement.dataset.rail).toBe('collapsed');
    key(document.body, { key: '[' });
    expect(readPrefs().rail).toBeUndefined();
  });

  it('the controls follow a layout change nobody stored', () => {
    const rail = document.querySelector<HTMLElement>('[data-toggle-rail]');
    expect(rail?.getAttribute('aria-pressed')).toBe('false');
    document.documentElement.setAttribute('data-scout', 'docked');
    relayout();
    expect(rail?.getAttribute('aria-pressed')).toBe('true');
    document.documentElement.removeAttribute('data-scout');
    document.dispatchEvent(new CustomEvent(LAYOUT_EVENT));
    // The attribute has not been re-applied yet; the control reads what is painted.
    expect(rail?.getAttribute('aria-pressed')).toBe('true');
    relayout();
    expect(rail?.getAttribute('aria-pressed')).toBe('false');
  });
});

describe('a small menu built on a disclosure', () => {
  const MENUS = `
    <details data-menu id="window"><summary>Last 7 days</summary><a href="/?days=30">Last 30 days</a></details>
    <details data-menu id="order"><summary>Newest</summary><a href="/?sort=citations">Most cited</a></details>
    <details id="plain"><summary>Not a menu</summary><p>Text</p></details>
    <p id="elsewhere">Elsewhere</p>`;
  const open = (id: string) => (document.getElementById(id) as HTMLDetailsElement).open;

  beforeEach(() => {
    document.body.innerHTML = MENUS;
    for (const menu of document.querySelectorAll('details')) menu.open = true;
  });

  it('closes on a press anywhere else, and leaves other disclosures alone', () => {
    document.getElementById('elsewhere')?.click();
    expect(open('window')).toBe(false);
    expect(open('order')).toBe(false);
    expect(open('plain')).toBe(true);
  });

  it('stays open for a press inside it, while the other one closes', () => {
    const link = document.querySelector('#order a') as HTMLElement;
    link.addEventListener('click', (event) => event.preventDefault(), { once: true });
    link.click();
    expect(open('order')).toBe(true);
    expect(open('window')).toBe(false);
  });

  it('closes on Escape, claims the key and hands focus back to where it was opened', () => {
    const link = document.querySelector('#order a') as HTMLElement;
    link.focus();
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    link.dispatchEvent(event);
    expect(open('order')).toBe(false);
    expect(open('window')).toBe(false);
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(document.querySelector('#order summary'));
  });

  it('leaves Escape to whatever else wants it when no menu is open', () => {
    for (const menu of document.querySelectorAll('details')) menu.open = false;
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });
});
