import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { keepInjectedStyles, resetInjectedStyles } from './injected-styles';

// The client router rebuilds the head on a navigation. Stood in for here by doing what it
// does: announce, drop everything the incoming page does not have, announce again.
function navigate(incoming = '<title>next</title>'): void {
  document.dispatchEvent(new Event('astro:before-swap'));
  document.head.innerHTML = incoming;
  document.dispatchEvent(new Event('astro:after-swap'));
}

function inject(id: string, css: string): HTMLStyleElement {
  const style = document.createElement('style');
  style.id = id;
  style.textContent = css;
  document.head.append(style);
  return style;
}

beforeEach(() => {
  document.head.innerHTML = '<title>first</title>';
});

afterEach(() => {
  resetInjectedStyles();
});

describe('styles a component brought with its code', () => {
  it('are put back after a navigation drops them', () => {
    keepInjectedStyles();
    const thread = inject('svelte-18r4qr8', '.thread{display:flex}');
    const message = inject('svelte-abc123', '.msg{display:flex}');
    navigate();
    expect(thread.isConnected).toBe(true);
    expect(message.isConnected).toBe(true);
    expect(document.head.querySelectorAll('style[id^="svelte-"]')).toHaveLength(2);
    // The same elements, not copies: Svelte looks its style up by id and must find it.
    expect(document.getElementById('svelte-18r4qr8')).toBe(thread);
  });

  it('survive one navigation after another', () => {
    keepInjectedStyles();
    inject('svelte-18r4qr8', '.thread{display:flex}');
    navigate();
    navigate();
    navigate();
    expect(document.head.querySelectorAll('style[id^="svelte-"]')).toHaveLength(1);
  });

  it('are not doubled when the incoming page is the same document', () => {
    keepInjectedStyles();
    const thread = inject('svelte-18r4qr8', '.thread{display:flex}');
    document.dispatchEvent(new Event('astro:before-swap'));
    document.dispatchEvent(new Event('astro:after-swap'));
    expect(document.head.querySelectorAll('style[id^="svelte-"]')).toHaveLength(1);
    expect(thread.isConnected).toBe(true);
  });

  it('leaves every other style to the router', () => {
    keepInjectedStyles();
    const other = inject('page-only', 'body{margin:0}');
    navigate();
    expect(other.isConnected).toBe(false);
  });

  it('starts once however often it is asked', () => {
    keepInjectedStyles();
    keepInjectedStyles();
    inject('svelte-18r4qr8', '.thread{display:flex}');
    navigate();
    expect(document.head.querySelectorAll('style[id^="svelte-"]')).toHaveLength(1);
  });

  it('does nothing until started', () => {
    const thread = inject('svelte-18r4qr8', '.thread{display:flex}');
    navigate();
    expect(thread.isConnected).toBe(false);
  });
});
