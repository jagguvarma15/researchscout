import { describe, expect, it } from 'vitest';

import {
  compact,
  countOf,
  duration,
  durationPair,
  exponent,
  humanDate,
  issueNumber,
  issueSummary,
  memberSince,
  navLabel,
  readingBreakdown,
  readingSummary,
  timeAgo,
  weightsLabel,
  whyLine,
} from './format';

describe('compact', () => {
  it.each([
    [1.76e12, '1.8T'],
    [70e9, '70B'],
    [7e9, '7.0B'],
    [355e6, '355M'],
    [1_500, '1.5K'],
    [999, '999'],
    [0, '0'],
  ])('renders %d as %s', (value, expected) => {
    expect(compact(value)).toBe(expected);
  });

  it('renders null as the empty marker the caller chose', () => {
    expect(compact(null)).toBe('');
    expect(compact(null, 'unknown')).toBe('unknown');
  });
});

describe('exponent', () => {
  it('reduces training compute to its order of magnitude', () => {
    expect(exponent(3.14e25)).toBe('1e25');
  });

  it('renders nothing for null and non-positive values', () => {
    expect(exponent(null)).toBe('');
    expect(exponent(0)).toBe('');
    expect(exponent(-5)).toBe('');
  });
});

describe('weightsLabel', () => {
  it.each([
    [true, 'open'],
    [false, 'closed'],
    [null, 'unknown'],
  ])('renders %s as %s', (open, expected) => {
    expect(weightsLabel(open)).toBe(expected);
  });
});

describe('issueNumber', () => {
  it('reads the week number out of a weekly slug', () => {
    expect(issueNumber('2026-w16')).toBe(16);
    expect(issueNumber('2026-w05')).toBe(5);
  });

  it('returns null for daily report date slugs', () => {
    expect(issueNumber('2026-08-23')).toBeNull();
  });
});

describe('humanDate', () => {
  it('renders an ISO date as prose, ignoring any time part', () => {
    expect(humanDate('2026-09-01')).toBe('Sep 1, 2026');
    expect(humanDate('2026-12-31T23:00:00+00:00')).toBe('Dec 31, 2026');
  });

  it('hands back what it cannot parse', () => {
    expect(humanDate('soon')).toBe('soon');
  });
});

describe('whyLine', () => {
  it('names the top two positive signals', () => {
    expect(whyLine({ citation: 2.1, code_stars: 0.8, discussion: 0.2 })).toBe(
      'Momentum from citations and code stars'
    );
  });

  it('stays quiet when nothing contributed', () => {
    expect(whyLine({})).toBe('');
    expect(whyLine(undefined)).toBe('');
    expect(whyLine({ citation: -0.4 })).toBe('');
  });

  it('falls back to a readable name for unknown signal keys', () => {
    expect(whyLine({ lab_notes: 1.0 })).toBe('Momentum from lab notes');
  });
});

describe('issueSummary', () => {
  it('counts papers with the right plural', () => {
    expect(issueSummary(10)).toBe('10 papers');
    expect(issueSummary(1)).toBe('1 paper');
  });

  it('renders nothing at zero', () => {
    expect(issueSummary(0)).toBe('');
  });
});

describe('readingSummary', () => {
  it('says what is under way and what waits, and nothing about a zero', () => {
    expect(readingSummary({ reading: 1, 'to-read': 12, done: 40 })).toBe('1 reading, 12 to read');
    expect(readingSummary({ reading: 0, 'to-read': 3, done: 0 })).toBe('3 to read');
    expect(readingSummary({ reading: 2, 'to-read': 0, done: 9 })).toBe('2 reading');
  });

  it('says so when everything on the list has been read', () => {
    expect(readingSummary({ reading: 0, 'to-read': 0, done: 9 })).toBe('all 9 read');
  });

  it('is empty for an empty list and for an API too old to count', () => {
    expect(readingSummary({ reading: 0, 'to-read': 0, done: 0 })).toBe('');
    expect(readingSummary({})).toBe('');
    expect(readingSummary(undefined)).toBe('');
  });
});

describe('readingBreakdown', () => {
  it('names every status that holds something, in reading order', () => {
    expect(readingBreakdown({ 'to-read': 4, reading: 1, done: 12 })).toBe(
      '1 reading, 4 to read, 12 done',
    );
    expect(readingBreakdown({ 'to-read': 0, reading: 0, done: 3 })).toBe('3 done');
  });

  it('says nothing for an empty or unknown list', () => {
    expect(readingBreakdown({ 'to-read': 0, reading: 0, done: 0 })).toBe('');
    expect(readingBreakdown(undefined)).toBe('');
  });
});

describe('memberSince', () => {
  it('is the month and year, read in UTC', () => {
    expect(memberSince('2026-08-03T14:00:00+00:00')).toBe('August 2026');
    // The last minutes of a month stay in that month wherever the page is rendered.
    expect(memberSince('2026-08-31T23:59:00Z')).toBe('August 2026');
  });

  it('is empty for a missing or unreadable date', () => {
    expect(memberSince(null)).toBe('');
    expect(memberSince(undefined)).toBe('');
    expect(memberSince('soon')).toBe('');
  });
});

describe('timeAgo', () => {
  const now = new Date('2026-12-08T12:00:00Z');
  const before = (ms: number) => new Date(now.getTime() - ms).toISOString();
  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;

  it('walks from minutes to weeks in elapsed time', () => {
    expect(timeAgo(before(5 * 60 * 1000), now)).toBe('just now');
    expect(timeAgo(before(HOUR), now)).toBe('1 hour ago');
    expect(timeAgo(before(23 * HOUR), now)).toBe('23 hours ago');
    expect(timeAgo(before(DAY), now)).toBe('yesterday');
    expect(timeAgo(before(47 * HOUR), now)).toBe('yesterday');
    expect(timeAgo(before(4 * DAY), now)).toBe('4 days ago');
    expect(timeAgo(before(7 * DAY), now)).toBe('last week');
    expect(timeAgo(before(21 * DAY), now)).toBe('3 weeks ago');
  });

  it('falls back to the date once weeks stop being useful', () => {
    expect(timeAgo('2026-08-03T14:00:00Z', now)).toBe('Aug 3, 2026');
  });

  it('never reports the future and says nothing for an unreadable time', () => {
    expect(timeAgo(before(-HOUR), now)).toBe('just now');
    expect(timeAgo(null, now)).toBe('');
    expect(timeAgo('whenever', now)).toBe('');
  });
});

describe('countOf', () => {
  it('pluralises the plain way', () => {
    expect(countOf(1, 'paper')).toBe('1 paper');
    expect(countOf(0, 'paper')).toBe('0 papers');
    expect(countOf(9, 'paper')).toBe('9 papers');
  });
});

describe('duration', () => {
  it.each([
    [0, '0 ms'],
    [449.6, '450 ms'],
    [999, '999 ms'],
    [1000, '1.0 s'],
    [1240, '1.2 s'],
    [12_500, '12.5 s'],
  ])('writes %d as %s', (ms, text) => {
    expect(duration(ms)).toBe(text);
  });

  it('writes a dash for no number', () => {
    expect(duration(null)).toBe('-');
    expect(duration(undefined)).toBe('-');
    expect(duration(Number.NaN)).toBe('-');
  });
});

describe('durationPair', () => {
  it('puts the slow tail in brackets', () => {
    expect(durationPair(450, 1240)).toBe('450 ms (1.2 s)');
  });

  it('says the time once when there is no tail to add', () => {
    expect(durationPair(450, null)).toBe('450 ms');
    expect(durationPair(450, 450)).toBe('450 ms');
  });

  it('writes a dash when nothing was measured', () => {
    expect(durationPair(null, 900)).toBe('-');
  });
});

describe('navLabel', () => {
  it('names the three kinds of page view', () => {
    expect(navLabel('hard')).toBe('Full load');
    expect(navLabel('soft')).toBe('Within the site');
    expect(navLabel('restore')).toBe('Back or forward');
  });

  it('passes through a kind it does not know', () => {
    expect(navLabel('prerender')).toBe('prerender');
  });
});
