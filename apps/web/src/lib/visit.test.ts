import { describe, expect, it } from 'vitest';

import {
  advanceVisit,
  arrivedAfter,
  parseVisit,
  parseZone,
  serializeVisit,
  sinceLabel,
  VISIT_GAP_MS,
  VISIT_REFRESH_MS,
} from './visit';

const NOW = Date.UTC(2026, 11, 5, 18, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe('parseVisit', () => {
  it('reads what serializeVisit writes, raw or URI-encoded', () => {
    const visit = { prev: NOW - 3 * HOUR, last: NOW - HOUR };
    expect(parseVisit(serializeVisit(visit), NOW)).toEqual(visit);
    expect(parseVisit(encodeURIComponent(serializeVisit(visit)), NOW)).toEqual(visit);
  });

  it('reads a first visit as having nothing before it', () => {
    const raw = serializeVisit({ prev: null, last: NOW - HOUR });
    expect(raw).toBe(`{"last":${NOW - HOUR}}`);
    expect(parseVisit(raw, NOW)).toEqual({ prev: null, last: NOW - HOUR });
  });

  it('treats anything malformed as no visit at all', () => {
    for (const raw of [null, undefined, '', 'nonsense', '[]', '"x"', '{"last":"today"}', '%E0%A4%A']) {
      expect(parseVisit(raw, NOW)).toBeNull();
    }
  });

  it('drops moments from the future rather than hiding everything as not new yet', () => {
    expect(parseVisit(JSON.stringify({ last: NOW + HOUR }), NOW)).toBeNull();
    expect(parseVisit(JSON.stringify({ prev: NOW + HOUR, last: NOW - HOUR }), NOW)).toEqual({
      prev: null,
      last: NOW - HOUR,
    });
  });

  it('drops a previous visit that claims to come after the latest one', () => {
    const raw = JSON.stringify({ prev: NOW - HOUR, last: NOW - 2 * HOUR });
    expect(parseVisit(raw, NOW)).toEqual({ prev: null, last: NOW - 2 * HOUR });
  });
});

describe('advanceVisit', () => {
  it('starts the first visit with nothing to compare against', () => {
    expect(advanceVisit(null, NOW)).toEqual({ visit: { prev: null, last: NOW }, changed: true });
  });

  it('leaves the cookie alone for requests close together', () => {
    const visit = { prev: NOW - 5 * HOUR, last: NOW - MINUTE };
    expect(advanceVisit(visit, NOW)).toEqual({ visit, changed: false });
  });

  it('moves the latest moment along within a visit and keeps what it compares against', () => {
    const visit = { prev: NOW - 5 * HOUR, last: NOW - VISIT_REFRESH_MS };
    expect(advanceVisit(visit, NOW)).toEqual({
      visit: { prev: NOW - 5 * HOUR, last: NOW },
      changed: true,
    });
  });

  it('starts a new visit after a long enough gap, measured from when the last one ended', () => {
    const visit = { prev: NOW - 50 * HOUR, last: NOW - VISIT_GAP_MS - 1 };
    expect(advanceVisit(visit, NOW)).toEqual({
      visit: { prev: NOW - VISIT_GAP_MS - 1, last: NOW },
      changed: true,
    });
    // Exactly at the gap is still the same visit.
    const edge = { prev: null, last: NOW - VISIT_GAP_MS };
    expect(advanceVisit(edge, NOW).visit.prev).toBeNull();
  });

  it('holds the comparison point still for a whole visit', () => {
    let visit = advanceVisit({ prev: null, last: NOW - 3 * HOUR }, NOW).visit;
    expect(visit.prev).toBe(NOW - 3 * HOUR);
    for (let minutes = 6; minutes <= 60; minutes += 6) {
      visit = advanceVisit(visit, NOW + minutes * MINUTE).visit;
      expect(visit.prev).toBe(NOW - 3 * HOUR);
    }
  });
});

describe('parseZone', () => {
  it('accepts zone names the runtime knows', () => {
    expect(parseZone('America/New_York')).toBe('America/New_York');
    expect(parseZone(encodeURIComponent('America/Argentina/Buenos_Aires'))).toBe(
      'America/Argentina/Buenos_Aires',
    );
    expect(parseZone('UTC')).toBe('UTC');
  });

  it('refuses anything else', () => {
    for (const raw of [null, '', 'Mars/Olympus', '../etc', 'America/New York', '<script>']) {
      expect(parseZone(raw)).toBeNull();
    }
  });
});

describe('sinceLabel', () => {
  const zone = 'America/New_York';
  // 18:00 UTC on Saturday December 5 is 1 PM in New York.

  it('names a time for earlier the same day', () => {
    expect(sinceLabel(NOW - 2 * HOUR, NOW, zone)).toBe('11:00 AM');
  });

  it('says yesterday by the calendar, not by the hours', () => {
    // 9 PM the evening before is only sixteen hours ago, and it is yesterday.
    expect(sinceLabel(NOW - 16 * HOUR, NOW, zone)).toBe('yesterday');
    // Thirteen hours and one minute ago is 11:59 PM, still yesterday.
    expect(sinceLabel(NOW - 13 * HOUR - MINUTE, NOW, zone)).toBe('yesterday');
  });

  it('names the weekday within the week, in the reader zone', () => {
    // Tuesday 9 PM in New York is already Wednesday in UTC.
    const tuesdayEvening = Date.UTC(2026, 11, 2, 2, 0, 0);
    expect(sinceLabel(tuesdayEvening, NOW, zone)).toBe('Tuesday');
    expect(sinceLabel(tuesdayEvening, NOW, 'UTC')).toBe('Wednesday');
  });

  it('names the date beyond a week', () => {
    expect(sinceLabel(Date.UTC(2026, 10, 20, 15, 0, 0), NOW, zone)).toBe('Nov 20');
  });

  it('does not guess a day without a zone', () => {
    expect(sinceLabel(NOW - 30 * HOUR, NOW, null)).toBe('your last visit');
  });
});

describe('arrivedAfter', () => {
  it('compares a paper arrival with the end of the last visit', () => {
    const since = NOW - HOUR;
    expect(arrivedAfter(new Date(NOW - MINUTE).toISOString(), since)).toBe(true);
    expect(arrivedAfter(new Date(NOW - 2 * HOUR).toISOString(), since)).toBe(false);
    expect(arrivedAfter(new Date(since).toISOString(), since)).toBe(false);
  });

  it('marks nothing without both halves of the comparison', () => {
    expect(arrivedAfter(new Date(NOW).toISOString(), null)).toBe(false);
    expect(arrivedAfter(null, NOW - HOUR)).toBe(false);
    expect(arrivedAfter(undefined, NOW - HOUR)).toBe(false);
    expect(arrivedAfter('not a date', NOW - HOUR)).toBe(false);
  });
});
