// The paper sheet's way in, loaded only where the sheet is what a row press opens: a page
// with a list of papers and no preview pane showing beside it (the layout's script decides
// and imports this). Kept apart from lib/paper-sheet.ts so that module stays free of the
// router and can be tested without it.

import { navigate } from 'astro:transitions/client';

import { initPaperSheet } from './paper-sheet';

let started = false;

/** Start the sheet's listeners. Safe to call more than once. */
export function initSheetController(): void {
  if (started) return;
  started = true;
  // Through the router, so it knows the address moved and treats Back as a move within
  // the page rather than a reason to fetch the list again.
  initPaperSheet({ push: (hash) => void navigate(hash) });
}
