// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { adoptStyles, resetAdoptedStyles } from './lazy-styles';

const RULE = '.sheet { color: red; }';

afterEach(() => {
  resetAdoptedStyles();
  document.head.querySelectorAll('style[data-styles]').forEach((element) => element.remove());
  vi.unstubAllGlobals();
});

describe('adoptStyles', () => {
  it('falls back to a style element where sheets cannot be constructed', () => {
    adoptStyles('sheet', RULE);
    const element = document.head.querySelector('style[data-styles="sheet"]');
    expect(element?.textContent).toBe(RULE);
  });

  it('applies a name once however often it is asked', () => {
    adoptStyles('sheet', RULE);
    adoptStyles('sheet', RULE);
    expect(document.head.querySelectorAll('style[data-styles="sheet"]')).toHaveLength(1);
  });

  it('puts the fallback back after the router swaps the head', () => {
    adoptStyles('sheet', RULE);
    document.head.querySelector('style[data-styles="sheet"]')?.remove();
    document.dispatchEvent(new Event('astro:after-swap'));
    expect(document.head.querySelectorAll('style[data-styles="sheet"]')).toHaveLength(1);
  });

  it('adopts a constructed sheet where the browser can, leaving the head alone', () => {
    const replaceSync = vi.fn();
    class FakeSheet {
      replaceSync = replaceSync;
    }
    Object.defineProperty(FakeSheet.prototype, 'replaceSync', { value: replaceSync, writable: true });
    vi.stubGlobal('CSSStyleSheet', FakeSheet);
    const held: unknown[] = [];
    Object.defineProperty(document, 'adoptedStyleSheets', {
      configurable: true,
      get: () => held,
      set: (next: unknown[]) => {
        held.splice(0, held.length, ...next);
      },
    });
    try {
      adoptStyles('sheet', RULE);
      expect(replaceSync).toHaveBeenCalledWith(RULE);
      expect(held).toHaveLength(1);
      expect(document.head.querySelector('style[data-styles="sheet"]')).toBeNull();
    } finally {
      Reflect.deleteProperty(document, 'adoptedStyleSheets');
    }
  });
});
