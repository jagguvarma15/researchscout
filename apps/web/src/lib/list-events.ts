// Two events the list controllers use to tell each other something happened, kept in a
// module of their own so neither controller has to import the other: the preview pane's
// code is loaded only where the pane shows, and the reading list's only on its page.

/** A paper was put into the preview pane. detail: { id: string }. */
export const PREVIEW_SHOWN = 'rs:preview-shown';

/** Rows of a list were moved, hidden or shown by a script rather than by a navigation. */
export const ROWS_CHANGED = 'rs:rows-changed';
