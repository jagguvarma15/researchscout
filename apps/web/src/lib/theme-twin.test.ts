import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ACCENTS,
  DENSITIES,
  FONT_SIZES,
  MOTIONS,
  OPENEDS,
  RAILS,
  SPLITS,
  VIEWS,
  WIDTHS,
  applyPrefAttributes,
  applyTheme,
  readEnvelope,
  readPrefs,
  updatePrefs,
} from './prefs';
import { THEME_SCRIPT } from './theme-script.js';

// theme-script.js must stay a self-contained string so its CSP hash covers everything it
// does, which is why it duplicates prefs.ts's whitelists, storage keys, version gate and
// chrome hexes by hand. Nothing in the type system ties the two - this file does. It runs
// the inline script for real over state the typed module wrote, so any drift in a shared
// fact shows up as a behavioral disagreement rather than a string mismatch.

// The same storage dodge chat-persist.test.ts documents: Node 22 defines a throwing
// `localStorage` global that shadows the one jsdom provides.
let store: Map<string, string>;

function memoryStorage() {
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  };
}

function runInlineScript() {
  new Function(THEME_SCRIPT)();
}

function themeColorMetas(): string[] {
  return [...document.querySelectorAll('meta[name="theme-color"]')].map(
    (meta) => meta.getAttribute('content') ?? ''
  );
}

beforeEach(() => {
  store = new Map();
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn() })
  );
  document.head.innerHTML =
    '<meta name="theme-color" content="#faf7f1" media="(prefers-color-scheme: light)" />' +
    '<meta name="theme-color" content="#191713" media="(prefers-color-scheme: dark)" />';
  for (const name of [
    'data-theme',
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
    'data-account-prefs',
  ]) {
    document.documentElement.removeAttribute(name);
  }
});

describe('the inline script applies what the typed module stored', () => {
  // Each whitelist member round-trips: updatePrefs proves the typed side accepts it, the
  // script proves the inline side reads the same key, honors the same version envelope,
  // and allows the same value. A member added to one list but not the other fails here.
  it.each(ACCENTS)('accent %s', (accent) => {
    updatePrefs({ accent });
    document.documentElement.removeAttribute('data-accent');
    runInlineScript();
    expect(document.documentElement.getAttribute('data-accent')).toBe(accent);
  });

  it.each(FONT_SIZES)('font size %s', (fontSize) => {
    updatePrefs({ fontSize });
    document.documentElement.removeAttribute('data-fontsize');
    runInlineScript();
    expect(document.documentElement.getAttribute('data-fontsize')).toBe(fontSize);
  });

  it.each(DENSITIES)('density %s', (density) => {
    updatePrefs({ density });
    document.documentElement.removeAttribute('data-density');
    runInlineScript();
    expect(document.documentElement.getAttribute('data-density')).toBe(density);
  });

  it.each(MOTIONS)('motion %s', (motion) => {
    updatePrefs({ motion });
    document.documentElement.removeAttribute('data-motion');
    runInlineScript();
    expect(document.documentElement.getAttribute('data-motion')).toBe(motion);
  });

  it.each(VIEWS)('feed view %s', (view) => {
    updatePrefs({ view });
    document.documentElement.removeAttribute('data-view');
    runInlineScript();
    expect(document.documentElement.getAttribute('data-view')).toBe(view);
  });

  it.each(WIDTHS)('content width %s', (width) => {
    updatePrefs({ width });
    document.documentElement.removeAttribute('data-width');
    runInlineScript();
    expect(document.documentElement.getAttribute('data-width')).toBe(width);
  });

  it.each(RAILS)('rail %s', (rail) => {
    updatePrefs({ rail });
    document.documentElement.removeAttribute('data-rail');
    runInlineScript();
    expect(document.documentElement.getAttribute('data-rail')).toBe(rail);
  });

  it.each(OPENEDS)('opened papers %s', (opened) => {
    updatePrefs({ opened });
    document.documentElement.removeAttribute('data-opened');
    runInlineScript();
    expect(document.documentElement.getAttribute('data-opened')).toBe(opened);
  });

  // The pane is the one preference stored as its absence: every stored value turns the
  // attribute off, and nothing stored - or the 'on' of older envelopes - leaves it on.
  it.each(SPLITS)('preview pane %s', (split) => {
    updatePrefs({ split });
    document.documentElement.setAttribute('data-split', 'on');
    runInlineScript();
    expect(document.documentElement.hasAttribute('data-split')).toBe(false);
  });

  it('preview pane on when nothing is stored', () => {
    runInlineScript();
    expect(document.documentElement.getAttribute('data-split')).toBe('on');
    updatePrefs({ split: null });
    document.documentElement.removeAttribute('data-split');
    runInlineScript();
    expect(document.documentElement.getAttribute('data-split')).toBe('on');
  });

  it('preview pane on for an envelope from when the pane was opt-in', () => {
    localStorage.setItem('rs-prefs', JSON.stringify({ v: 2, split: 'on', at: 1 }));
    runInlineScript();
    expect(document.documentElement.getAttribute('data-split')).toBe('on');
  });

  it.each(['dark', 'light'] as const)('theme choice %s', (choice) => {
    applyTheme(choice);
    document.documentElement.removeAttribute('data-theme');
    runInlineScript();
    expect(document.documentElement.dataset.theme).toBe(choice);
  });
});

describe('both sides reject the same envelopes', () => {
  it('a value outside the whitelist', () => {
    localStorage.setItem('rs-prefs', JSON.stringify({ v: 1, accent: 'neon' }));
    runInlineScript();
    expect(document.documentElement.hasAttribute('data-accent')).toBe(false);
    expect(readPrefs()).toEqual({});
  });

  it('an envelope from a version neither knows', () => {
    localStorage.setItem('rs-prefs', JSON.stringify({ v: 3, accent: ACCENTS[0] }));
    runInlineScript();
    expect(document.documentElement.hasAttribute('data-accent')).toBe(false);
    expect(readPrefs()).toEqual({});
  });
});

describe('a version 1 envelope is upgraded, never dropped', () => {
  const legacy = { v: 1, accent: 'ocean', fontSize: 'large', density: 'compact', motion: 'reduced' };

  it('both sides read every choice it holds', () => {
    localStorage.setItem('rs-prefs', JSON.stringify(legacy));
    runInlineScript();
    const root = document.documentElement;
    expect(root.getAttribute('data-accent')).toBe('ocean');
    expect(root.getAttribute('data-fontsize')).toBe('large');
    expect(root.getAttribute('data-density')).toBe('compact');
    expect(root.getAttribute('data-motion')).toBe('reduced');
    expect(readPrefs()).toEqual({
      accent: 'ocean',
      fontSize: 'large',
      density: 'compact',
      motion: 'reduced',
    });
  });

  it('the next change rewrites it as version 2 with everything kept', () => {
    localStorage.setItem('rs-prefs', JSON.stringify(legacy));
    updatePrefs({ view: 'table' });
    const stored = JSON.parse(localStorage.getItem('rs-prefs') ?? 'null');
    expect(stored).toMatchObject({ ...legacy, v: 2, view: 'table' });
    expect(stored.at).toBeGreaterThan(0);
    document.documentElement.removeAttribute('data-view');
    runInlineScript();
    expect(document.documentElement.getAttribute('data-view')).toBe('table');
    expect(document.documentElement.getAttribute('data-accent')).toBe('ocean');
  });

  it('it has no stamp, so it reads as older than any account copy', () => {
    localStorage.setItem('rs-prefs', JSON.stringify(legacy));
    expect(readEnvelope().at).toBe(0);
  });
});

describe('the account copy on <html> is adopted only when it is newer', () => {
  function stampAccount(envelope: unknown) {
    document.documentElement.setAttribute('data-account-prefs', JSON.stringify(envelope));
  }

  it('a newer copy replaces the local envelope before anything is applied', () => {
    localStorage.setItem('rs-prefs', JSON.stringify({ v: 2, at: 1000, view: 'cards' }));
    stampAccount({ v: 2, at: 2000, view: 'table', rail: 'collapsed' });
    runInlineScript();
    expect(document.documentElement.getAttribute('data-view')).toBe('table');
    expect(document.documentElement.getAttribute('data-rail')).toBe('collapsed');
    expect(readEnvelope()).toEqual({ v: 2, at: 2000, view: 'table', rail: 'collapsed' });
  });

  it('an older copy - a page held in the browser cache - changes nothing', () => {
    localStorage.setItem('rs-prefs', JSON.stringify({ v: 2, at: 3000, view: 'cards' }));
    stampAccount({ v: 2, at: 2000, view: 'table' });
    runInlineScript();
    expect(document.documentElement.getAttribute('data-view')).toBe('cards');
    expect(readEnvelope().at).toBe(3000);
  });

  it('a first visit on a new device takes the account copy', () => {
    stampAccount({ v: 2, at: 2000, accent: 'plum', width: 'focused' });
    runInlineScript();
    expect(document.documentElement.getAttribute('data-accent')).toBe('plum');
    expect(document.documentElement.getAttribute('data-width')).toBe('focused');
  });

  it('an account with nothing synced (stamp zero) never overwrites local choices', () => {
    localStorage.setItem('rs-prefs', JSON.stringify({ v: 1, accent: 'forest' }));
    stampAccount({ v: 2, at: 0 });
    runInlineScript();
    expect(document.documentElement.getAttribute('data-accent')).toBe('forest');
  });

  it('a malformed copy is ignored, and a hostile value never reaches an attribute', () => {
    document.documentElement.setAttribute('data-account-prefs', '{not json');
    runInlineScript();
    stampAccount({ v: 2, at: 5000, view: '"><script>', accent: 'neon' });
    runInlineScript();
    expect(document.documentElement.hasAttribute('data-view')).toBe(false);
    expect(document.documentElement.hasAttribute('data-accent')).toBe(false);
    expect(readPrefs()).toEqual({});
  });
});

describe('both sides write the same chrome color', () => {
  it.each([
    ['dark', '#191713'],
    ['light', '#faf7f1'],
  ] as const)('for %s, into every theme-color meta', (choice, hex) => {
    applyTheme(choice);
    const typed = themeColorMetas();
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
      meta.setAttribute('content', 'junk');
    }
    runInlineScript();
    const inline = themeColorMetas();
    expect(inline).toEqual(typed);
    // Pinned literally as well, so a matching change on both sides still surfaces in review.
    expect(inline).toEqual([hex, hex]);
  });
});

describe('both sides lay the page out the same way around a docked Scout', () => {
  // A window of a given width, in rem: every min-width query is answered from it, so a
  // breakpoint that drifted on one side shows up as a different layout at some width.
  function windowOf(rem: number) {
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockImplementation((query: string) => {
        const min = /min-width:\s*([\d.]+)rem/.exec(query);
        return { matches: min ? rem >= Number(min[1]) : false, addEventListener: vi.fn() };
      }),
    );
  }

  function layout(): Record<string, string | null> {
    const root = document.documentElement;
    return {
      scout: root.getAttribute('data-scout'),
      rail: root.getAttribute('data-rail'),
      split: root.getAttribute('data-split'),
    };
  }

  const WIDTHS_REM = [40, 64, 79.9, 80, 85, 89.9, 90, 120];
  const CHOICES = [{}, { rail: 'collapsed' }, { split: 'off' }, { rail: 'collapsed', split: 'off' }] as const;

  it.each(WIDTHS_REM.flatMap((rem) => CHOICES.map((choice) => [rem, choice] as const)))(
    'at %srem with %j stored',
    (rem, choice) => {
      windowOf(rem);
      updatePrefs(choice);
      localStorage.setItem('rs-scout-dock', '1');

      // The typed side, as lib/scout-dock-state.svelte.ts drives it.
      document.documentElement.setAttribute('data-scout', 'docked');
      applyPrefAttributes(readPrefs());
      const typed = layout();

      for (const name of ['data-scout', 'data-rail', 'data-split']) {
        document.documentElement.removeAttribute(name);
      }
      runInlineScript();
      expect(layout()).toEqual(typed);
    },
  );

  it('the column takes the rail to icons and, short of 90rem, the pane with it', () => {
    localStorage.setItem('rs-scout-dock', '1');
    windowOf(85);
    runInlineScript();
    expect(layout()).toEqual({ scout: 'docked', rail: 'collapsed', split: null });
    windowOf(95);
    runInlineScript();
    expect(layout()).toEqual({ scout: 'docked', rail: 'collapsed', split: 'on' });
  });

  it('below 80rem the choice is on the page and changes nothing about it', () => {
    localStorage.setItem('rs-scout-dock', '1');
    windowOf(70);
    runInlineScript();
    expect(layout()).toEqual({ scout: 'docked', rail: null, split: 'on' });
  });

  it('nothing stored, nothing docked', () => {
    windowOf(120);
    runInlineScript();
    expect(layout()).toEqual({ scout: null, rail: null, split: 'on' });
    localStorage.setItem('rs-scout-dock', 'yes');
    runInlineScript();
    expect(layout().scout).toBeNull();
  });

  it('the stored preferences are never rewritten by the docked layout', () => {
    windowOf(85);
    localStorage.setItem('rs-scout-dock', '1');
    runInlineScript();
    document.documentElement.setAttribute('data-scout', 'docked');
    applyPrefAttributes(readPrefs());
    expect(readPrefs()).toEqual({});
    expect(localStorage.getItem('rs-prefs')).toBeNull();
  });
});
