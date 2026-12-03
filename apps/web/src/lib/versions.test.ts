import { describe, expect, it } from 'vitest';

import {
  arxivIdOf,
  isRevised,
  revisedOn,
  revisedSince,
  versionFact,
  versionLabel,
  versionShort,
  versionTimeline,
  type PaperVersionInfo,
} from './versions';

const PUBLISHED = '2026-11-12T10:00:00Z';
const REVISED = '2026-11-30T09:00:00Z';

function seen(version: number, fields: Partial<PaperVersionInfo> = {}): PaperVersionInfo {
  return {
    version,
    submitted_at: version === 1 ? PUBLISHED : REVISED,
    observed_at: REVISED,
    title_changed: null,
    abstract_changed: null,
    comment: null,
    url: `https://arxiv.org/abs/2611.04512v${version}`,
    ...fields,
  };
}

describe('the marks on a list row', () => {
  it('says nothing about a paper still at its first version', () => {
    const first = { published_at: PUBLISHED, version: 1, revised_at: null };
    expect(isRevised(first)).toBe(false);
    expect(versionShort(first)).toBe('');
    expect(versionLabel(first)).toBe('');
  });

  it('says nothing about a paper an older API describes without either field', () => {
    expect(versionLabel({ published_at: PUBLISHED })).toBe('');
  });

  it('names the version and when it was revised', () => {
    const paper = { published_at: PUBLISHED, version: 3, revised_at: REVISED };
    expect(versionShort(paper)).toBe('v3');
    expect(versionLabel(paper)).toBe('v3, revised Nov 30');
  });

  it('never invents a number for a revised paper that has none', () => {
    const paper = { published_at: PUBLISHED, version: null, revised_at: REVISED };
    expect(isRevised(paper)).toBe(true);
    expect(versionShort(paper)).toBe('rev');
    expect(versionLabel(paper)).toBe('revised Nov 30');
  });

  it('keeps a number that arrives without a date', () => {
    const paper = { published_at: PUBLISHED, version: 2, revised_at: null };
    expect(versionLabel(paper)).toBe('v2');
  });

  it('adds the year only when the revision fell in a different one', () => {
    expect(revisedOn({ published_at: PUBLISHED, revised_at: REVISED })).toBe('Nov 30');
    expect(revisedOn({ published_at: PUBLISHED, revised_at: '2027-01-05T09:00:00Z' })).toBe(
      'Jan 5, 2027',
    );
  });

  it('reads an unparseable date as no date', () => {
    expect(revisedOn({ published_at: PUBLISHED, revised_at: 'soon' })).toBe('');
    expect(isRevised({ published_at: PUBLISHED, revised_at: 'soon' })).toBe(false);
  });
});

describe('the Version fact in the preview pane', () => {
  it('shows v1 for a numbered first version', () => {
    expect(versionFact({ published_at: PUBLISHED, version: 1 })).toBe('v1');
  });

  it('shows the full phrase for a revised paper', () => {
    expect(versionFact({ published_at: PUBLISHED, version: 3, revised_at: REVISED })).toBe(
      'v3, revised Nov 30',
    );
  });

  it('starts a numberless revision with a capital', () => {
    expect(versionFact({ published_at: PUBLISHED, revised_at: REVISED })).toBe('Revised Nov 30');
  });

  it('has nothing to show when nothing is known', () => {
    expect(versionFact({ published_at: PUBLISHED })).toBe('');
  });
});

describe('the history timeline', () => {
  it('is empty without a history', () => {
    expect(versionTimeline(null)).toEqual([]);
    expect(versionTimeline({ current: null, items: [] })).toEqual([]);
  });

  it('draws a lone first version', () => {
    expect(versionTimeline({ current: 1, items: [seen(1)] })).toEqual([
      {
        kind: 'seen',
        mark: 'v1',
        current: true,
        date: 'Nov 12, 2026',
        notes: ['First submitted'],
        comment: null,
        url: 'https://arxiv.org/abs/2611.04512v1',
      },
    ]);
  });

  it('marks the newest version current and says what moved', () => {
    const [newest, first] = versionTimeline({
      current: 2,
      items: [seen(1), seen(2, { title_changed: false, abstract_changed: true, comment: 'proof' })],
    });
    expect(newest).toMatchObject({
      kind: 'seen',
      mark: 'v2',
      current: true,
      date: 'Nov 30, 2026',
      notes: ['Abstract changed'],
      comment: 'proof',
    });
    expect(first).toMatchObject({ mark: 'v1', current: false });
  });

  it('words each combination of change flags', () => {
    const notes = (fields: Partial<PaperVersionInfo>): string[] => {
      const [entry] = versionTimeline({ current: 2, items: [seen(2, fields)] });
      return entry.kind === 'seen' ? entry.notes : [];
    };
    expect(notes({ title_changed: true, abstract_changed: true })).toEqual([
      'Title and abstract changed',
    ]);
    expect(notes({ title_changed: true, abstract_changed: false })).toEqual(['Title changed']);
    expect(notes({ title_changed: false, abstract_changed: false })).toEqual([
      'Title and abstract unchanged',
    ]);
    // Nothing was held to compare with: no claim either way.
    expect(notes({ title_changed: null, abstract_changed: null })).toEqual([]);
  });

  it('shows one missing version as a gap with its own link', () => {
    const entries = versionTimeline({ current: 3, items: [seen(3), seen(1)] }, '2611.04512');
    expect(entries.map((entry) => entry.mark)).toEqual(['v3', 'v2', 'v1']);
    expect(entries[1]).toEqual({
      kind: 'gap',
      mark: 'v2',
      heading: 'Not observed',
      between: 'Posted between Nov 12 and Nov 30',
      url: 'https://arxiv.org/abs/2611.04512v2',
      linkLabel: 'View v2 on arXiv',
    });
  });

  it('folds a run of missing versions into one row without a link', () => {
    const entries = versionTimeline({ current: 6, items: [seen(6), seen(1)] }, '2611.04512');
    expect(entries[1]).toMatchObject({
      kind: 'gap',
      mark: 'v2-5',
      heading: '4 versions not observed',
      url: null,
      linkLabel: null,
    });
  });

  it('leaves a gap unlinked for a paper that is not from arXiv', () => {
    const entries = versionTimeline({ current: 3, items: [seen(3), seen(1)] });
    expect(entries[1]).toMatchObject({ kind: 'gap', url: null, linkLabel: null });
  });

  it('drops the date range when a bound is unknown, and spells years that differ', () => {
    const unknown = versionTimeline({
      current: 3,
      items: [seen(3, { submitted_at: null }), seen(1)],
    });
    expect(unknown[0]).toMatchObject({ date: 'Date not recorded' });
    expect(unknown[1]).toMatchObject({ between: '' });

    const acrossYears = versionTimeline({
      current: 3,
      items: [seen(3, { submitted_at: '2027-01-05T09:00:00Z' }), seen(1)],
    });
    expect(acrossYears[1]).toMatchObject({
      between: 'Posted between Nov 12, 2026 and Jan 5, 2027',
    });
  });

  it('orders by version whatever order the items arrive in', () => {
    const entries = versionTimeline({ current: 2, items: [seen(1), seen(2)] });
    expect(entries.map((entry) => entry.mark)).toEqual(['v2', 'v1']);
  });

  it('trusts the newest recorded version when the paper row lags behind it', () => {
    const [newest] = versionTimeline({ current: 1, items: [seen(2), seen(1)] });
    expect(newest).toMatchObject({ mark: 'v2', current: true });
  });
});

describe('helpers', () => {
  it('reads the arXiv id out of a canonical id', () => {
    expect(arxivIdOf('arxiv:2611.04512')).toBe('2611.04512');
    expect(arxivIdOf('arxiv:hep-th/9901001')).toBe('hep-th/9901001');
    expect(arxivIdOf('doi:10.1145/3576915')).toBeNull();
  });

  it('knows when a saved paper was revised afterwards', () => {
    const paper = { published_at: PUBLISHED, revised_at: REVISED };
    expect(revisedSince(paper, '2026-11-20T00:00:00Z')).toBe(true);
    expect(revisedSince(paper, '2026-12-01T00:00:00Z')).toBe(false);
    expect(revisedSince(paper, null)).toBe(false);
    expect(revisedSince({ published_at: PUBLISHED, revised_at: null }, PUBLISHED)).toBe(false);
  });
});
