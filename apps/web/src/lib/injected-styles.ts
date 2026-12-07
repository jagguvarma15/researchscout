// Keeps styles a component brought with its own code on the page across navigations.
//
// The chat thread (ScoutPanel, ChatMessage, WebHitCard) is compiled with its styles inside
// its JavaScript: Svelte adds a <style id="svelte-..."> to the head the first time each
// component mounts. That is what makes them load with the thread instead of on every page.
// But the client router rebuilds the head on each navigation and drops anything the
// incoming page does not have, and Svelte only checks for its style when a component
// mounts - so a thread that stays on screen across a navigation, which is the whole point
// of the docked panel, would lose its styles at the first click. This puts back what the
// swap took, in the same task, before anything is painted.

let started = false;
let kept: HTMLStyleElement[] = [];

function remember(): void {
  kept = [...document.head.querySelectorAll<HTMLStyleElement>('style[id^="svelte-"]')];
}

function restore(): void {
  for (const style of kept) {
    if (!style.isConnected) document.head.append(style);
  }
}

/** Start keeping injected styles. Safe to call more than once, and on the server. */
export function keepInjectedStyles(): void {
  if (started || typeof document === 'undefined') return;
  started = true;
  document.addEventListener('astro:before-swap', remember);
  document.addEventListener('astro:after-swap', restore);
}

/** Forget everything. For tests, which share one document. */
export function resetInjectedStyles(): void {
  if (typeof document !== 'undefined') {
    document.removeEventListener('astro:before-swap', remember);
    document.removeEventListener('astro:after-swap', restore);
  }
  started = false;
  kept = [];
}
