// Marking a row as opened the moment the reader opens it, rather than on the next render.
//
// A page that knows where the reader has been renders a hidden .seen mark in every row
// (PaperRow.astro) and the class `opened` on the rows they have already been to. The mark
// being present is therefore the page saying "opens are tracked here" - a signed-out page
// has none - and adding the class is all it takes to show it.

import { logEvent } from './events';

/** True when this row sits on a page that tracks which papers the reader opened. */
export function tracksOpens(row: Element | null): boolean {
  return row !== null && row.querySelector('.seen') !== null;
}

/** Mark a row as opened. Returns true when it was not marked before. */
export function markOpened(row: Element | null): boolean {
  if (row === null || !tracksOpens(row) || row.classList.contains('opened')) return false;
  row.classList.add('opened');
  return true;
}

/**
 * A paper was read without leaving the list - in the pane or in the sheet. A press on a
 * link is logged by the page's own telemetry; a press on the rest of a row, or a keyboard
 * move, has no link, so it is marked and recorded here - and only on a page that tracks
 * opens, and only the first time.
 */
export function notePreviewed(row: HTMLElement, id: string): void {
  if (!markOpened(row)) return;
  const rank = Number(row.dataset.rank);
  logEvent({
    event: 'click',
    paper_id: id,
    rank: row.dataset.rank !== undefined && Number.isInteger(rank) ? rank : undefined,
    surface: 'preview',
  });
}
