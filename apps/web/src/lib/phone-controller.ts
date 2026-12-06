// What only a phone needs, loaded only on a phone (the layout's script imports this at
// 40rem and narrower): the bottom bar's Scout button and the paper sheet. Everything else
// in the bar is a link or a button the drawer already listens for.

import { navigate } from 'astro:transitions/client';

import { initPaperSheet } from './paper-sheet';

let started = false;

function onClick(event: MouseEvent): void {
  const target = event.target instanceof Element ? event.target : null;
  if (!target?.closest('[data-open-scout]')) return;
  const field = document.querySelector<HTMLInputElement>('.site-header input[role="combobox"]');
  if (!field) return;
  // Focusing the search field is what opens its panel. The press must not travel on to the
  // search box's own listener, which would read it as a press outside the panel it just
  // opened and close it again.
  event.stopPropagation();
  field.focus();
}

/** Start the phone's listeners. Safe to call more than once. */
export function initPhoneController(): void {
  if (started) return;
  started = true;
  document.addEventListener('click', onClick, { capture: true });
  // Through the router, so it knows the address moved and treats Back as a move within
  // the page rather than a reason to fetch the list again.
  initPaperSheet({ push: (hash) => void navigate(hash) });
}
