// Compact numeric rendering for the catalogue. One implementation - the models table and
// the model page used to carry their own copies, drifting only in how they spelled an
// absent value.

/** 1.76e12 parameters reads as "1.76T"; a number that long reads as nothing. */
export function compact(value: number | null, empty = ''): string {
  if (value === null) return empty;
  for (const [size, suffix] of [
    [1e12, 'T'],
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'K'],
  ] as const) {
    if (value >= size) return `${(value / size).toFixed(value / size < 10 ? 1 : 0)}${suffix}`;
  }
  return String(Math.round(value));
}

/** Training compute spans twelve orders of magnitude, so it is shown as one. */
export function exponent(value: number | null): string {
  if (value === null || value <= 0) return '';
  return `1e${Math.round(Math.log10(value))}`;
}

/** Whether the weights are yours to run, in one word. */
export function weightsLabel(open: boolean | null): string {
  if (open === null) return 'unknown';
  return open ? 'open' : 'closed';
}

/** The ISO week number out of a weekly digest slug ("2026-w16" -> 16); null for the
 * daily reports' date slugs, which carry no issue numbering. */
export function issueNumber(slug: string): number | null {
  const match = /-w(\d+)$/.exec(slug);
  return match ? Number(match[1]) : null;
}

/** An ISO date as prose ("2026-09-01" -> "Sep 1, 2026"); the raw string when unparseable. */
export function humanDate(iso: string): string {
  const day = iso.slice(0, 10);
  const parsed = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

const SIGNAL_LABELS: Record<string, string> = {
  citation: 'citations',
  code_stars: 'code stars',
  hf_trending_rank: 'HF trending',
  social_mention: 'social buzz',
  review_score: 'review scores',
  discussion: 'discussion',
};

/** Why a digest item ranked, from its per-signal contributions: the top two positive
 * signals as prose ("Momentum from citations and code stars"); empty when nothing did. */
export function whyLine(why: Record<string, number> | undefined): string {
  const positive = Object.entries(why ?? {})
    .filter(([, value]) => value > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([key]) => SIGNAL_LABELS[key] ?? key.replaceAll('_', ' '));
  if (positive.length === 0) return '';
  return `Momentum from ${positive.join(' and ')}`;
}

/** The one-line issue summary shared by the archive and the Atom feed; empty at zero. */
export function issueSummary(itemCount: number): string {
  if (itemCount <= 0) return '';
  return `${itemCount} paper${itemCount === 1 ? '' : 's'}`;
}

/**
 * The reading list as a tally for the feed's one-line strip: what is under way and what
 * waits, with nothing said about a zero. A list that is all read says so; an empty or
 * unknown one says nothing, and the strip leaves the tally out.
 */
export function readingSummary(counts: Record<string, number> | undefined): string {
  const reading = counts?.reading ?? 0;
  const waiting = counts?.['to-read'] ?? 0;
  const done = counts?.done ?? 0;
  const parts: string[] = [];
  if (reading > 0) parts.push(`${reading} reading`);
  if (waiting > 0) parts.push(`${waiting} to read`);
  if (parts.length === 0 && done > 0) return `all ${done} read`;
  return parts.join(', ');
}

/**
 * The reading list in full, for the profile: every status that holds something, in the
 * order a paper moves through them ("1 reading, 4 to read, 12 done"); empty for none.
 */
export function readingBreakdown(counts: Record<string, number> | undefined): string {
  const parts: string[] = [];
  const reading = counts?.reading ?? 0;
  const waiting = counts?.['to-read'] ?? 0;
  const done = counts?.done ?? 0;
  if (reading > 0) parts.push(`${reading} reading`);
  if (waiting > 0) parts.push(`${waiting} to read`);
  if (done > 0) parts.push(`${done} done`);
  return parts.join(', ');
}

/** The month an account began ("2026-08-03T14:00:00Z" -> "August 2026"); empty when unknown. */
export function memberSince(iso: string | null | undefined): string {
  if (!iso) return '';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * How long ago something happened, in the words a list wants after "opened": "just now",
 * "3 hours ago", "yesterday", "4 days ago", "last week", "3 weeks ago", then the date.
 *
 * Measured in elapsed time rather than calendar days on purpose. The page is rendered on a
 * server whose midnight is not the reader's, and "yesterday" judged by the server's
 * calendar would be wrong for half the world each evening; a day of elapsed time is the
 * same length everywhere. Empty for a time that cannot be read, so the caller says nothing.
 */
export function timeAgo(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return '';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const elapsed = Math.max(0, now.getTime() - then);
  if (elapsed < HOUR_MS) return 'just now';
  if (elapsed < DAY_MS) {
    const hours = Math.floor(elapsed / HOUR_MS);
    return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  }
  const days = Math.floor(elapsed / DAY_MS);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  if (days < 14) return 'last week';
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  return humanDate(iso);
}

/** A count with its noun, pluralised the plain way ("1 paper", "9 papers"). */
export function countOf(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** A time in milliseconds as a reader would say it: "450 ms", "1.2 s"; a dash for none. */
export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '-';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

/** A typical time with the slow tail beside it: "450 ms (1.2 s)". */
export function durationPair(
  typical: number | null | undefined,
  slow: number | null | undefined,
): string {
  if (typical === null || typical === undefined) return '-';
  if (slow === null || slow === undefined || slow === typical) return duration(typical);
  return `${duration(typical)} (${duration(slow)})`;
}

/** How a page view began, in the words the About page uses. */
export function navLabel(nav: string): string {
  if (nav === 'hard') return 'Full load';
  if (nav === 'soft') return 'Within the site';
  if (nav === 'restore') return 'Back or forward';
  return nav;
}
