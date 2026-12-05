// The events the list controllers use to tell each other something happened, kept in a
// module of their own so no controller has to import another: the preview pane's code is
// loaded only where the pane shows, and the reading list's only where its controls are.

/** A paper was put into the preview pane. detail: { id: string }. */
export const PREVIEW_SHOWN = 'rs:preview-shown';

/** Rows of a list were moved, hidden or shown by a script rather than by a navigation. */
export const ROWS_CHANGED = 'rs:rows-changed';

/**
 * A paper was saved or removed, or a button was repainted to say so after the fact.
 * detail: { id: string; saved: boolean }.
 */
export const SAVE_CHANGED = 'rs:save-changed';
