// The two small menus beside the feed's heading: how far back the list looks and what
// order it is in. Both are also in the filters drawer; these are the one-press form, and
// each is a plain link to the same list with one setting changed.

export const WINDOWS: readonly { value: string; label: string }[] = [
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
];

export const SORTS: readonly { value: string; label: string }[] = [
  { value: 'newest', label: 'Newest' },
  { value: 'citations', label: 'Most cited' },
  { value: 'activity', label: 'Most active' },
];

/** What the window menu is labelled with: the window the list is showing right now. */
export function windowLabel(days: string, year: string, month: string): string {
  if (days) return days === '1' ? 'Last day' : `Last ${days} days`;
  if (year) return month ? `${year}-${month.padStart(2, '0')}` : year;
  return 'All time';
}

/** What the sort menu is labelled with. An unknown value reads as the default. */
export function sortLabel(sort: string): string {
  return (SORTS.find((option) => option.value === sort) ?? SORTS[0]!).label;
}

/**
 * The list as rendered, with one setting changed. `rendered` is every filter the page is
 * showing, spelled out - including any that came from the reader's saved defaults rather
 * than the address, since an address that names a filter no longer gets those defaults.
 *
 * The result always names something. A bare "/" would hand the page back to the saved
 * defaults, and choosing "Newest" could then land on the saved "Most cited".
 */
export function pickHref(rendered: URLSearchParams, name: 'days' | 'sort', value: string): string {
  const next = new URLSearchParams(rendered);
  next.delete('page');
  if (name === 'days') {
    // A window replaces a year: the two are different answers to the same question.
    next.delete('year');
    next.delete('month');
    next.set('days', value);
  } else if (value === 'newest') {
    next.delete('sort');
  } else {
    next.set('sort', value);
  }
  if ([...next.keys()].length === 0) next.set('sort', 'newest');
  return `/?${next}`;
}
