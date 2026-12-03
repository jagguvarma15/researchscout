// Paper revisions as the reader sees them: the short marks on a list row, and the history
// timeline on the paper page.
//
// Two facts drive everything here and they are not the same fact. `revised_at` says a paper
// has been revised and when; every stored paper has it or lacks it truthfully, because it is
// read from the source's dates. `version` is the revision number, which is only known for
// papers fetched since the number started being kept. So a paper can be visibly revised
// with no number, and the wording below never invents one.
//
// The history has gaps by nature. The source serves only the newest version of a paper, so
// the corpus knows the versions it happened to fetch, plus the first (whose date every later
// version still reports). The timeline shows the versions in between as not observed rather
// than hiding that they exist.

export interface PaperVersionInfo {
  version: number;
  submitted_at: string | null;
  observed_at: string;
  title_changed: boolean | null;
  abstract_changed: boolean | null;
  comment: string | null;
  url: string | null;
}

export interface PaperVersions {
  current: number | null;
  items: PaperVersionInfo[];
}

interface Revisable {
  published_at: string;
  version?: number | null;
  revised_at?: string | null;
}

function parse(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function monthDay(date: Date, withYear: boolean): string {
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: withYear ? 'numeric' : undefined,
    timeZone: 'UTC',
  });
}

/** The revision date for a row: "Nov 30", with the year only when the paper was revised in
 * a different year than it was published - the list's own dates already say the rest. */
export function revisedOn(paper: Revisable): string {
  const revised = parse(paper.revised_at);
  if (!revised) return '';
  const published = parse(paper.published_at);
  const sameYear = published !== null && published.getUTCFullYear() === revised.getUTCFullYear();
  return monthDay(revised, !sameYear);
}

/** True when there is anything to say about revisions on a list row: only revised papers
 * get a mark, so a first version stays as quiet as it always was. */
export function isRevised(paper: Revisable): boolean {
  return parse(paper.revised_at) !== null || (paper.version ?? 1) > 1;
}

/** The shortest mark, for a table cell or a narrow list: "v3", or "rev" when the paper is
 * revised but its number was never recorded. Empty for an unrevised paper. */
export function versionShort(paper: Revisable): string {
  if (!isRevised(paper)) return '';
  return paper.version && paper.version > 1 ? `v${paper.version}` : 'rev';
}

/** The whole mark as one phrase: "v3, revised Nov 30", "revised Nov 30", "v3". */
export function versionLabel(paper: Revisable): string {
  if (!isRevised(paper)) return '';
  const on = revisedOn(paper);
  if (paper.version && paper.version > 1) {
    return on ? `v${paper.version}, revised ${on}` : `v${paper.version}`;
  }
  return on ? `revised ${on}` : 'revised';
}

/** The Version fact in the preview pane: every numbered paper has one ("v1" included), a
 * revised paper without a number says so, and anything else has no fact to show. */
export function versionFact(paper: Revisable): string {
  if (!isRevised(paper)) return paper.version === 1 ? 'v1' : '';
  const label = versionLabel(paper);
  return label.startsWith('revised') ? `R${label.slice(1)}` : label;
}

export interface SeenEntry {
  kind: 'seen';
  /** "v3" */
  mark: string;
  current: boolean;
  /** "Nov 30, 2026", or "Date not recorded". */
  date: string;
  /** What is known about it: "First submitted", "Abstract changed", ... */
  notes: string[];
  comment: string | null;
  url: string | null;
}

export interface GapEntry {
  kind: 'gap';
  /** "v2", or "v2-4" for a run of versions. */
  mark: string;
  /** "Not observed", or "3 versions not observed". */
  heading: string;
  /** "Posted between Nov 12 and Nov 30", or empty when a bound is unknown. */
  between: string;
  /** The one missing version at the source; null for a run, which has no single address. */
  url: string | null;
  /** The label for that link: "View v2 on arXiv". */
  linkLabel: string | null;
}

export type TimelineEntry = SeenEntry | GapEntry;

function fullDate(iso: string | null): string {
  const parsed = parse(iso);
  return parsed ? monthDay(parsed, true) : 'Date not recorded';
}

function changeNotes(item: PaperVersionInfo): string[] {
  if (item.version === 1) return ['First submitted'];
  const notes: string[] = [];
  if (item.title_changed && item.abstract_changed) notes.push('Title and abstract changed');
  else if (item.title_changed) notes.push('Title changed');
  else if (item.abstract_changed) notes.push('Abstract changed');
  else if (item.title_changed === false && item.abstract_changed === false) {
    notes.push('Title and abstract unchanged');
  }
  return notes;
}

function between(older: PaperVersionInfo, newer: PaperVersionInfo): string {
  const from = parse(older.submitted_at);
  const to = parse(newer.submitted_at);
  if (!from || !to) return '';
  const withYear = from.getUTCFullYear() !== to.getUTCFullYear();
  return `Posted between ${monthDay(from, withYear)} and ${monthDay(to, withYear)}`;
}

/** The history as rows to draw, newest first, with a row for each run of versions that
 * exists at the source but was never fetched here. `arxivId` is the bare id, used to
 * address a missing version; without it a gap simply has no link. */
export function versionTimeline(
  history: PaperVersions | null,
  arxivId: string | null = null,
): TimelineEntry[] {
  const items = [...(history?.items ?? [])].sort((a, b) => b.version - a.version);
  if (items.length === 0) return [];
  const current = Math.max(history?.current ?? 0, items[0].version);
  const entries: TimelineEntry[] = [];
  items.forEach((item, index) => {
    entries.push({
      kind: 'seen',
      mark: `v${item.version}`,
      current: item.version === current,
      date: fullDate(item.submitted_at),
      notes: changeNotes(item),
      comment: item.comment,
      url: item.url,
    });
    const older = items[index + 1];
    if (!older) return;
    const missing = item.version - older.version - 1;
    if (missing < 1) return;
    const first = older.version + 1;
    const single = missing === 1;
    entries.push({
      kind: 'gap',
      mark: single ? `v${first}` : `v${first}-${item.version - 1}`,
      heading: single ? 'Not observed' : `${missing} versions not observed`,
      between: between(older, item),
      url: single && arxivId ? `https://arxiv.org/abs/${arxivId}v${first}` : null,
      linkLabel: single && arxivId ? `View v${first} on arXiv` : null,
    });
  });
  return entries;
}

/** The bare arXiv id behind a canonical paper id, or null for a paper from elsewhere. */
export function arxivIdOf(paperId: string): string | null {
  return paperId.startsWith('arxiv:') ? paperId.slice('arxiv:'.length) : null;
}

/** True when a saved paper has been revised since it went on the reading list. */
export function revisedSince(paper: Revisable, savedAt: string | null | undefined): boolean {
  const revised = parse(paper.revised_at);
  const saved = parse(savedAt);
  return revised !== null && saved !== null && revised.getTime() > saved.getTime();
}
