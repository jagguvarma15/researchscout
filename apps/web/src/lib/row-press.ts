// What a press on a paper's row means. One rule for every list of papers, at every width:
// the paper's name is a link and opens its page; a press anywhere else on the row or card
// previews it - in the pane beside the list where that is showing (lib/preview-controller.ts),
// in a sheet over the list where it is not (lib/paper-sheet.ts).
//
// The two share this module so that they agree on the rule and on which of them a press
// belongs to, without either pulling in the other's code.

/** A paper's row in a list that takes part: the feed, search, For You, the reading list. */
export const ROWS = 'ul[data-views] li[data-paper-id]';

// Below this there is no room for a pane beside the list.
const WIDE = '(min-width: 80rem)';

// Everything in a row that already does something of its own when pressed: the name, Save,
// a keyword chip, Read, Dismiss, the reading list's status and edit controls.
const OWN = 'a, button, input, select, textarea, summary, label, [role="button"]';

/** True when the preview pane is on screen: the preference, the width and a list that has one. */
export function paneShowing(): boolean {
  return (
    document.documentElement.dataset.split === 'on' &&
    window.matchMedia(WIDE).matches &&
    document.querySelector('[data-preview-pane]') !== null
  );
}

export interface RowPress {
  row: HTMLElement;
  id: string;
}

/**
 * The row a click asks to preview, or null when the click is something else: a press on a
 * control inside the row, a press meant for another tab, or the end of a text selection.
 */
export function rowPress(event: MouseEvent): RowPress | null {
  // A modified or middle click means "open this somewhere else"; it is not a preview.
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return null;
  }
  const target = event.target instanceof Element ? event.target : null;
  const row = target?.closest<HTMLElement>(ROWS);
  const id = row?.dataset.paperId;
  if (!target || !row || !id) return null;
  const own = target.closest(OWN);
  if (own && row.contains(own)) return null;
  // Dragging across a title or an abstract to copy it ends in a click on the row too.
  const selection = window.getSelection();
  if (
    selection &&
    !selection.isCollapsed &&
    selection.toString().trim() !== '' &&
    selection.anchorNode !== null &&
    row.contains(selection.anchorNode)
  ) {
    return null;
  }
  return { row, id };
}
