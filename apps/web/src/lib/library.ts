// The reading list's vocabulary, shared by the page that renders it (pages/saved.astro),
// the control on each row (components/LibraryStatus.astro), the controller that handles a
// press (lib/library-controller.ts) and the editor (components/LibraryEditor.svelte).
// Pure: nothing here touches the document.

export type Status = 'to-read' | 'reading' | 'done';

/** The order a paper moves through, which is the order of the control's three buttons. */
export const STATUS_FLOW: readonly Status[] = ['to-read', 'reading', 'done'];

/** The order the list is read in: what is open first, then what is waiting, then the rest. */
export const SECTION_ORDER: readonly Status[] = ['reading', 'to-read', 'done'];

export const STATUS_LABEL: Record<Status, string> = {
  'to-read': 'To read',
  reading: 'Reading',
  done: 'Done',
};

// Empty, half and full: the three read as progress without a legend, and none of them is
// the bookmark the save button already uses on the same row.
export const STATUS_ICON: Record<Status, string> = {
  'to-read': 'lucide:circle',
  reading: 'lucide:circle-dot',
  done: 'lucide:circle-check',
};

export const MAX_TAGS = 20;
export const MAX_TAG_LENGTH = 40;
export const MAX_NOTE_LENGTH = 4000;

export function isStatus(value: unknown): value is Status {
  return value === 'to-read' || value === 'reading' || value === 'done';
}

/** The papers of a list by status, each group in the order the list arrived in. */
export function groupByStatus<T extends { status: string }>(items: T[]): Record<Status, T[]> {
  const groups: Record<Status, T[]> = { 'to-read': [], reading: [], done: [] };
  for (const item of items) {
    if (isStatus(item.status)) groups[item.status].push(item);
  }
  return groups;
}

/**
 * What a reader typed in the tags field, as the list the API takes: split on commas,
 * trimmed, without blanks or repeats (compared without case, first spelling kept), each
 * within the API's length and the whole within its count.
 */
export function cleanTags(text: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const piece of text.split(',')) {
    const tag = piece.trim().replace(/\s+/g, ' ').slice(0, MAX_TAG_LENGTH).trim();
    const key = tag.toLowerCase();
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
    if (tags.length === MAX_TAGS) break;
  }
  return tags;
}

/** Per-status counts after one paper moves; statuses the counts never had stay absent. */
export function moveCount(
  counts: Record<string, number>,
  from: Status,
  to: Status,
): Record<string, number> {
  if (from === to) return { ...counts };
  const next = { ...counts };
  if (from in next) next[from] = Math.max(0, next[from] - 1);
  if (to in next) next[to] += 1;
  return next;
}

/** What the page says after a status change. */
export function movedMessage(title: string, to: Status): string {
  const name = title.trim();
  return name ? `Moved to ${STATUS_LABEL[to]}: ${name}` : `Moved to ${STATUS_LABEL[to]}`;
}

/** A tag list read back from a data attribute; anything that is not one reads as none. */
export function parseTags(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((tag): tag is string => typeof tag === 'string' && tag.trim() !== '');
  } catch {
    return [];
  }
}
