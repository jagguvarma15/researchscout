// What only a phone needs, loaded only on a phone (the layout's script imports this at
// 40rem and narrower): the paper sheet. Everything in the bottom bar is a link or a button
// something else already listens for - More is the drawer's, Scout is the search field's,
// which opens Scout's sheet.

import { navigate } from 'astro:transitions/client';

import { initPaperSheet } from './paper-sheet';

let started = false;

/** Start the phone's listeners. Safe to call more than once. */
export function initPhoneController(): void {
  if (started) return;
  started = true;
  // Through the router, so it knows the address moved and treats Back as a move within
  // the page rather than a reason to fetch the list again.
  initPaperSheet({ push: (hash) => void navigate(hash) });
}
