// "New since you were last here" needs to know when that was. This is the whole rule, pure
// so the tests can pin it; src/middleware.ts applies it to each page render.
//
// The cookie holds two moments: `last`, when this browser was most recently seen, and
// `prev`, when the visit before the current one ended. A gap longer than VISIT_GAP_MS
// between requests starts a new visit - the old `last` becomes `prev` - and everything a
// page marks as new is measured against `prev`, which then holds still for the whole
// visit. Without that, the first page of a visit would show what is new and the second
// would already have forgotten.
//
// Device-level, like the feed defaults: two timestamps, nothing about who is reading.

export const VISIT_COOKIE = 'rs-visit';
/** The reader's time zone name, written by the browser so a day can be named their way. */
export const ZONE_COOKIE = 'rs-tz';

export const VISIT_GAP_MS = 30 * 60 * 1000;
// `last` is only rewritten this often within a visit. A cookie that changed on every
// request would defeat the short private cache on catalogue pages, which is keyed on it.
export const VISIT_REFRESH_MS = 5 * 60 * 1000;
const COOKIE_MAX_AGE = 60 * 60 * 24 * 180;

export interface Visit {
  /** When the visit before this one ended, in epoch milliseconds; null on a first visit. */
  prev: number | null;
  /** When this browser was last seen, in epoch milliseconds. */
  last: number;
}

function stamp(value: unknown, now: number): number | null {
  // A moment from the future is a broken clock or a hand-edited cookie; either way it
  // would hide everything as "not new yet", so it is dropped.
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= now
    ? value
    : null;
}

/** Read the cookie. Forgiving: raw or URI-encoded, and anything malformed is no visit. */
export function parseVisit(raw: string | null | undefined, now: number): Visit | null {
  if (!raw) return null;
  for (const candidate of [raw, safeDecode(raw)]) {
    if (candidate === null) continue;
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (typeof parsed !== 'object' || parsed === null) return null;
      const env = parsed as Record<string, unknown>;
      const last = stamp(env.last, now);
      if (last === null) return null;
      const prev = stamp(env.prev, now);
      return { prev: prev !== null && prev <= last ? prev : null, last };
    } catch {
      continue;
    }
  }
  return null;
}

function safeDecode(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export interface VisitStep {
  visit: Visit;
  /** True when the cookie has to be written back. */
  changed: boolean;
}

/** What the cookie should hold after a request at `now`. */
export function advanceVisit(current: Visit | null, now: number): VisitStep {
  if (current === null) return { visit: { prev: null, last: now }, changed: true };
  const idle = now - current.last;
  if (idle > VISIT_GAP_MS) return { visit: { prev: current.last, last: now }, changed: true };
  if (idle >= VISIT_REFRESH_MS) return { visit: { prev: current.prev, last: now }, changed: true };
  return { visit: current, changed: false };
}

export function serializeVisit(visit: Visit): string {
  return JSON.stringify(visit.prev === null ? { last: visit.last } : visit);
}

export const VISIT_COOKIE_OPTIONS = {
  path: '/',
  maxAge: COOKIE_MAX_AGE,
  sameSite: 'lax',
  httpOnly: true,
} as const;

/** A time zone name the runtime knows, or null. The cookie is input, so it is checked. */
export function parseZone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const name = safeDecode(raw) ?? raw;
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+){0,2}$/.test(name)) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return name;
  } catch {
    return null;
  }
}

function dayNumber(moment: number, timeZone: string): number {
  // The calendar date in that zone, as a count of days, so two moments can be compared
  // by which day they fell on rather than by how many hours apart they are.
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(moment);
  const part = (type: string) => Number(parts.find((entry) => entry.type === type)?.value);
  return Math.floor(Date.UTC(part('year'), part('month') - 1, part('day')) / 86_400_000);
}

/**
 * How to name the moment a reader was last here, to follow the word "since": "11:40 AM",
 * "yesterday", "Tuesday", "Dec 1". Named in the reader's own zone; without one there is no
 * honest way to name a day, and the phrase falls back to "your last visit".
 */
export function sinceLabel(since: number, now: number, timeZone: string | null): string {
  if (timeZone === null) return 'your last visit';
  const days = dayNumber(now, timeZone) - dayNumber(since, timeZone);
  if (days <= 0) {
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: 'numeric',
      minute: '2-digit',
    }).format(since);
  }
  if (days === 1) return 'yesterday';
  if (days < 7) return new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'long' }).format(since);
  return new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' }).format(
    since,
  );
}

/** True when a paper's arrival falls after the moment the reader was last here. */
export function arrivedAfter(arrivedAt: string | null | undefined, since: number | null): boolean {
  if (since === null || !arrivedAt) return false;
  const arrived = Date.parse(arrivedAt);
  return Number.isFinite(arrived) && arrived > since;
}

/**
 * Browser side: tell the server which zone to name days in. One short cookie holding the
 * zone's name, written only when it is missing or the reader has moved. Nothing is checked
 * here: this runs on every page before anything else is needed, and parseZone on the
 * server is what decides whether a cookie is believed.
 */
export function rememberZone(): void {
  let zone = '';
  try {
    zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
  } catch {
    return;
  }
  if (!zone) return;
  const entry = `${ZONE_COOKIE}=${encodeURIComponent(zone)}`;
  if (document.cookie.split('; ').includes(entry)) return;
  document.cookie = `${entry}; Path=/; Max-Age=${COOKIE_MAX_AGE}; SameSite=Lax`;
}
