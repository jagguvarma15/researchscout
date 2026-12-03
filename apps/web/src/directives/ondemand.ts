// client:ondemand - hydrate an island when the browser is idle, or sooner if the reader
// reaches for it first.
//
// For islands that render nothing until opened (the settings drawer, the filter sidebar,
// the shortcuts sheet) or that sit behind one small button (the account menu).
// client:load made each of them part of every page's startup; client:idle moves them off
// it but drops a click that lands before hydration. This does what client:idle does and
// keeps that click: the first press on the island, or on anything matching the selector
// given as the directive's value, starts hydration at once and is pressed again when the
// component is listening.
//
//   <SettingsDrawer client:ondemand="[data-open-settings]" />
//   <AvatarMenu client:ondemand />
//
// A key pressed before hydration starts it too, but is not replayed: islands that are
// already awake heard the original, and a second copy would run their shortcut twice.

import type { ClientDirective } from 'astro';

const IDLE_TIMEOUT_MS = 4000;

const ondemand: ClientDirective = (load, options, el) => {
  const selector = typeof options.value === 'string' && options.value !== '' ? options.value : null;
  let started = false;
  let replay: HTMLElement | null = null;

  const stopListening = () => {
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKeydown, true);
  };

  const start = async () => {
    if (started) return;
    started = true;
    // A navigation can replace the page before the island was ever needed.
    if (!el.isConnected) {
      stopListening();
      return;
    }
    try {
      const hydrate = await load();
      await hydrate();
    } finally {
      // Only now: the code can take a second to arrive, and a press made while it is on
      // its way is exactly the one that must not be lost.
      stopListening();
    }
    const pressed = replay;
    // A task later, so the component's own listeners are attached before the press lands.
    if (pressed) setTimeout(() => pressed.isConnected && pressed.click(), 0);
  };

  function onClick(event: MouseEvent) {
    if (!el.isConnected) {
      stopListening();
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const trigger = el.contains(target)
      ? target.closest('button, [role="button"]')
      : selector
        ? target.closest(selector)
        : null;
    // Links are left alone: the browser is already following it, and pressing it again
    // after hydration would navigate twice.
    if (!(trigger instanceof HTMLElement) || trigger instanceof HTMLAnchorElement) return;
    replay = trigger;
    void start();
  }

  function onKeydown() {
    void start();
  }

  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKeydown, true);
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(() => void start(), { timeout: IDLE_TIMEOUT_MS });
  } else {
    // Safari has no requestIdleCallback; a short delay still clears the first paint.
    setTimeout(() => void start(), 200);
  }
};

export default ondemand;
