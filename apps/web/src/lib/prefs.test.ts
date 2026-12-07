import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DOCK_COLUMN,
  DOCK_ROOMY,
  LAYOUT_EVENT,
  PREFS_EVENT,
  accountPrefsAttribute,
  applyPrefAttributes,
  applyTheme,
  parseEnvelope,
  parseFeedDefaults,
  readEnvelope,
  readPrefs,
  relayout,
  serializeFeedDefaults,
  themeChoice,
  updatePrefs,
  withViewTransition,
} from './prefs';

// A storage of our own rather than the environment's - the same dodge chat-persist.test.ts
// documents: Node 22 defines a `localStorage` global that throws unless the process was
// started with --localstorage-file, and it shadows the one jsdom provides.
let store: Map<string, string>;

function memoryStorage() {
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  };
}

beforeEach(() => {
  store = new Map();
  vi.stubGlobal('localStorage', memoryStorage());
  for (const name of [
    'data-accent',
    'data-fontsize',
    'data-density',
    'data-motion',
    'data-view',
    'data-width',
    'data-rail',
    'data-split',
    'data-opened',
    'data-scout',
  ]) {
    document.documentElement.removeAttribute(name);
  }
});

describe('readPrefs', () => {
  it('accepts only whitelisted values from a current envelope', () => {
    localStorage.setItem(
      'rs-prefs',
      JSON.stringify({ v: 1, accent: 'ocean', fontSize: 'huge', density: 'compact', extra: 1 })
    );
    expect(readPrefs()).toEqual({ accent: 'ocean', density: 'compact' });
  });

  it('reads both envelope versions and drops one it does not know', () => {
    localStorage.setItem('rs-prefs', JSON.stringify({ v: 2, accent: 'ocean', view: 'table' }));
    expect(readPrefs()).toEqual({ accent: 'ocean', view: 'table' });
    localStorage.setItem('rs-prefs', JSON.stringify({ v: 3, accent: 'ocean' }));
    expect(readPrefs()).toEqual({});
  });

  it('whitelists the layout keys like the appearance ones', () => {
    localStorage.setItem(
      'rs-prefs',
      JSON.stringify({ v: 2, view: 'mosaic', width: 'focused', rail: 'gone', split: 'off' })
    );
    expect(readPrefs()).toEqual({ width: 'focused', split: 'off' });
  });

  it('reads the preview pane as on unless it was turned off', () => {
    // 'on' is what was stored when the pane was opt-in; it is the default now.
    localStorage.setItem('rs-prefs', JSON.stringify({ v: 2, split: 'on', at: 5 }));
    expect(readPrefs()).toEqual({});
    applyPrefAttributes(readPrefs());
    expect(document.documentElement.getAttribute('data-split')).toBe('on');
    applyPrefAttributes({ split: 'off' });
    expect(document.documentElement.hasAttribute('data-split')).toBe(false);
  });

  it.each(['not json', '"a string"', '[]', 'null'])('survives %s', (raw) => {
    localStorage.setItem('rs-prefs', raw);
    expect(readPrefs()).toEqual({});
  });
});

describe('a docked Scout', () => {
  // The window, by which of the two widths it has reached.
  function windowWith(column: boolean, roomy: boolean) {
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockImplementation((query: string) => ({
        matches: query === DOCK_COLUMN ? column : query === DOCK_ROOMY ? roomy : false,
        addEventListener: vi.fn(),
      }))
    );
  }
  const root = document.documentElement;

  it('folds the rail and keeps the pane where there is room for all of it', () => {
    windowWith(true, true);
    root.dataset.scout = 'docked';
    applyPrefAttributes({});
    expect(root.getAttribute('data-rail')).toBe('collapsed');
    expect(root.getAttribute('data-split')).toBe('on');
  });

  it('takes the pane too on a window that only fits the column', () => {
    windowWith(true, false);
    root.dataset.scout = 'docked';
    applyPrefAttributes({});
    expect(root.getAttribute('data-rail')).toBe('collapsed');
    expect(root.hasAttribute('data-split')).toBe(false);
  });

  it('changes nothing below the column width, where Scout is a sheet', () => {
    windowWith(false, false);
    root.dataset.scout = 'docked';
    applyPrefAttributes({});
    expect(root.hasAttribute('data-rail')).toBe(false);
    expect(root.getAttribute('data-split')).toBe('on');
  });

  it('never turns on a pane the reader turned off', () => {
    windowWith(true, true);
    root.dataset.scout = 'docked';
    applyPrefAttributes({ split: 'off' });
    expect(root.hasAttribute('data-split')).toBe(false);
  });

  it('is derived, not stored: undocking gives the reader their own layout back', () => {
    windowWith(true, false);
    localStorage.setItem('rs-prefs', JSON.stringify({ v: 2, accent: 'ocean' }));
    root.dataset.scout = 'docked';
    relayout();
    expect(root.getAttribute('data-rail')).toBe('collapsed');
    expect(readPrefs()).toEqual({ accent: 'ocean' });

    delete root.dataset.scout;
    relayout();
    expect(root.hasAttribute('data-rail')).toBe(false);
    expect(root.getAttribute('data-split')).toBe('on');
    expect(readPrefs()).toEqual({ accent: 'ocean' });
  });

  it('tells the layout it changed without announcing a preference change', () => {
    windowWith(true, true);
    const layout = vi.fn();
    const prefs = vi.fn();
    document.addEventListener(LAYOUT_EVENT, layout);
    document.addEventListener(PREFS_EVENT, prefs);
    relayout();
    document.removeEventListener(LAYOUT_EVENT, layout);
    document.removeEventListener(PREFS_EVENT, prefs);
    expect(layout).toHaveBeenCalledTimes(1);
    // A preference change is what syncs to the account; docking is not one.
    expect(prefs).not.toHaveBeenCalled();
  });
});

describe('updatePrefs', () => {
  it('sets, keeps and clears independently', () => {
    updatePrefs({ accent: 'plum', fontSize: 'large' });
    expect(readPrefs()).toEqual({ accent: 'plum', fontSize: 'large' });
    expect(document.documentElement.getAttribute('data-accent')).toBe('plum');
    expect(document.documentElement.getAttribute('data-fontsize')).toBe('large');

    updatePrefs({ accent: null });
    expect(readPrefs()).toEqual({ fontSize: 'large' });
    expect(document.documentElement.hasAttribute('data-accent')).toBe(false);
    expect(document.documentElement.getAttribute('data-fontsize')).toBe('large');
  });

  it('keeps a stamped envelope when nothing is left, so a reset can outrank an older copy', () => {
    updatePrefs({ motion: 'reduced' });
    updatePrefs({ motion: null });
    const stored = JSON.parse(localStorage.getItem('rs-prefs') ?? 'null');
    expect(Object.keys(stored).sort()).toEqual(['at', 'v']);
    expect(stored.v).toBe(2);
    expect(readPrefs()).toEqual({});
  });

  it('applies layout choices as html attributes and clears them again', () => {
    updatePrefs({ view: 'cards', width: 'focused', rail: 'collapsed' });
    const root = document.documentElement;
    expect(root.getAttribute('data-view')).toBe('cards');
    expect(root.getAttribute('data-width')).toBe('focused');
    expect(root.getAttribute('data-rail')).toBe('collapsed');
    updatePrefs({ view: null, width: null, rail: null });
    expect(root.hasAttribute('data-view')).toBe(false);
    expect(root.hasAttribute('data-width')).toBe(false);
    expect(root.hasAttribute('data-rail')).toBe(false);
  });

  it('announces every change with the stored envelope', () => {
    const seen: unknown[] = [];
    const listen = (event: Event) => seen.push((event as CustomEvent).detail);
    document.addEventListener(PREFS_EVENT, listen);
    updatePrefs({ view: 'table' });
    document.removeEventListener(PREFS_EVENT, listen);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ v: 2, view: 'table' });
    expect(seen[0]).toEqual(readEnvelope());
  });
});

describe('accountPrefsAttribute', () => {
  it('renders the stored copy as a clean current-version envelope', () => {
    const attr = accountPrefsAttribute({ v: 2, at: 77, view: 'table', accent: 'neon', extra: 1 });
    expect(JSON.parse(attr)).toEqual({ v: 2, at: 77, view: 'table' });
  });

  it.each([undefined, null, 'x', { v: 9 }])('gives %j a stamp of zero', (stored) => {
    expect(JSON.parse(accountPrefsAttribute(stored))).toEqual({ v: 2, at: 0 });
  });
});

describe('parseEnvelope', () => {
  it('reads a stamp only when it is a positive finite number', () => {
    expect(parseEnvelope({ v: 2, at: 1234 })?.at).toBe(1234);
    expect(parseEnvelope({ v: 2, at: '1234' })?.at).toBe(0);
    expect(parseEnvelope({ v: 2, at: -5 })?.at).toBe(0);
    expect(parseEnvelope({ v: 2, at: Number.POSITIVE_INFINITY })?.at).toBe(0);
    expect(parseEnvelope({ v: 1, accent: 'plum' })).toEqual({ prefs: { accent: 'plum' }, at: 0 });
  });

  it.each([null, 'x', 7, { v: 9 }, {}])('is null for %j', (raw) => {
    expect(parseEnvelope(raw)).toBeNull();
  });
});

describe('theme', () => {
  it('reads absence as system', () => {
    expect(themeChoice()).toBe('system');
    localStorage.setItem('rs-theme', 'dark');
    expect(themeChoice()).toBe('dark');
    localStorage.setItem('rs-theme', 'nonsense');
    expect(themeChoice()).toBe('system');
  });

  it('applies an explicit choice to storage, the page and the chrome color', () => {
    document.head.insertAdjacentHTML('beforeend', '<meta name="theme-color" content="#fff">');
    const resolved = applyTheme('dark');
    expect(resolved).toBe('dark');
    expect(localStorage.getItem('rs-theme')).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(
      document.querySelector('meta[name="theme-color"]')?.getAttribute('content')
    ).toBe('#191713');
  });

  it('announces changes for other islands', () => {
    let seen: unknown = null;
    document.addEventListener('rs:themechange', (event) => {
      seen = (event as CustomEvent).detail;
    });
    applyTheme('light');
    expect(seen).toEqual({ choice: 'light', resolved: 'light' });
  });
});

describe('withViewTransition', () => {
  type Transitional = { startViewTransition?: (cb: () => void) => unknown };

  it('routes the change through startViewTransition when available', () => {
    const start = vi.fn((cb: () => void) => {
      cb();
      return {};
    });
    (document as Transitional).startViewTransition = start;
    const mutate = vi.fn();
    withViewTransition(mutate);
    expect(start).toHaveBeenCalledTimes(1);
    expect(mutate).toHaveBeenCalledTimes(1);
    delete (document as Transitional).startViewTransition;
  });

  it('applies directly when the API is missing', () => {
    const mutate = vi.fn();
    withViewTransition(mutate);
    expect(mutate).toHaveBeenCalledTimes(1);
  });

  it('applies directly, without a transition, under the site motion switch', () => {
    const start = vi.fn((cb: () => void) => {
      cb();
      return {};
    });
    (document as Transitional).startViewTransition = start;
    document.documentElement.dataset.motion = 'reduced';
    const mutate = vi.fn();
    withViewTransition(mutate);
    expect(start).not.toHaveBeenCalled();
    expect(mutate).toHaveBeenCalledTimes(1);
    delete (document as Transitional).startViewTransition;
  });
});

describe('parseFeedDefaults', () => {
  it('accepts raw and URI-encoded JSON alike', () => {
    const defaults = { sort: 'citations', days: '30', topic: 'nlp' } as const;
    expect(parseFeedDefaults(JSON.stringify(defaults))).toEqual(defaults);
    expect(parseFeedDefaults(serializeFeedDefaults(defaults))).toEqual(defaults);
  });

  it('keeps valid fields and drops the rest', () => {
    expect(parseFeedDefaults(JSON.stringify({ sort: 'newest', days: 90, topic: 'x' }))).toEqual({
      sort: 'newest',
    });
  });

  it.each([null, undefined, '', 'garbage', '%ZZ', '[]', '"str"', '{}'])(
    'returns null for %s',
    (raw) => {
      expect(parseFeedDefaults(raw)).toBeNull();
    }
  );
});
