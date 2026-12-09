// The keyboard half of a tab list: which tab a key moves to. Left and Right step and wrap,
// Home and End jump to the ends; anything else is not a tab key and answers null so the
// caller leaves the event alone. Pure, so the profile page's script stays a few lines of
// wiring and this is what the tests exercise.

export function tabAfterKey(key: string, current: number, count: number): number | null {
  if (count <= 0) return null;
  if (key === 'ArrowRight') return (current + 1) % count;
  if (key === 'ArrowLeft') return (current - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

/** The requested tab when the page has it, else the first: a stale link still lands. */
export function activeTab<T extends string>(requested: string | null, tabs: readonly T[]): T {
  return tabs.find((tab) => tab === requested) ?? tabs[0];
}
