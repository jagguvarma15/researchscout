// The typed side of the preference machinery. The inline pre-paint script in
// theme-script.js owns the first application (and deliberately duplicates the whitelists so
// its CSP hash covers everything it does); this module is what the settings UI calls to
// change things afterwards, and what the feed's server render uses to read its defaults
// cookie. Appearance and layout live in localStorage so the pre-paint script can apply them
// before the first frame; a signed-in account also keeps a copy (lib/prefs-sync.ts) so a
// second device opens the same way. The feed defaults live in a cookie because the server
// applies them before the page exists.
//
// The stored envelope is versioned. Version 2 added the layout keys and the `at` stamp;
// a version 1 envelope is read as it is and rewritten as version 2 on the next change -
// an upgrade never drops what the reader chose.

import { prefersReducedMotion } from './motion';

export type Accent = 'forest' | 'ocean' | 'plum';
export type FontSize = 'small' | 'large';
export type Density = 'compact';
export type Motion = 'reduced';
export type ThemeChoice = 'light' | 'dark' | 'system';
// Layout. As with appearance, each key names only the departures from the default: no
// `view` is the list, no `width` is the wide page, no `rail` is the open rail, and no
// `split` is the preview pane showing - the pane is on unless the reader turned it off.
// (It used to be the other way round and stored 'on'; that value is read as the default.)
export type View = 'cards' | 'table';
export type Width = 'focused';
export type Rail = 'collapsed';
export type Split = 'off';
// Reading. Papers the reader has opened step back in a list unless this says not to.
export type Opened = 'off';

export interface Prefs {
  accent?: Accent;
  fontSize?: FontSize;
  density?: Density;
  motion?: Motion;
  view?: View;
  width?: Width;
  rail?: Rail;
  split?: Split;
  opened?: Opened;
}

export const ACCENTS: readonly Accent[] = ['forest', 'ocean', 'plum'];
export const FONT_SIZES: readonly FontSize[] = ['small', 'large'];
export const DENSITIES: readonly Density[] = ['compact'];
export const MOTIONS: readonly Motion[] = ['reduced'];
export const VIEWS: readonly View[] = ['cards', 'table'];
export const WIDTHS: readonly Width[] = ['focused'];
export const RAILS: readonly Rail[] = ['collapsed'];
export const SPLITS: readonly Split[] = ['off'];
export const OPENEDS: readonly Opened[] = ['off'];

// One row per preference: the envelope key, the values it may hold, and the html data
// attribute the stylesheets key on. theme-script.js carries the same table by hand, and
// theme-twin.test.ts fails when the two disagree.
//
// `unset` is for a preference whose default is the thing the stylesheets key on: the
// attribute carries that value while nothing is stored, and a stored value removes it.
// The preview pane is the one such row - every rule reads html[data-split='on'].
const FIELDS: readonly {
  key: keyof Prefs;
  allowed: readonly string[];
  attr: string;
  unset?: string;
}[] = [
  { key: 'accent', allowed: ACCENTS, attr: 'accent' },
  { key: 'fontSize', allowed: FONT_SIZES, attr: 'fontsize' },
  { key: 'density', allowed: DENSITIES, attr: 'density' },
  { key: 'motion', allowed: MOTIONS, attr: 'motion' },
  { key: 'view', allowed: VIEWS, attr: 'view' },
  { key: 'width', allowed: WIDTHS, attr: 'width' },
  { key: 'rail', allowed: RAILS, attr: 'rail' },
  { key: 'split', allowed: SPLITS, attr: 'split', unset: 'on' },
  { key: 'opened', allowed: OPENEDS, attr: 'opened' },
];

export const PREFS_KEY = 'rs-prefs';
const THEME_KEY = 'rs-theme';
export const PREFS_VERSION = 2;
/** Dispatched on document after every change; detail is the stored envelope. */
export const PREFS_EVENT = 'rs:prefschange';
/**
 * Dispatched on document when the layout attributes moved without a preference changing:
 * Scout docked or left, or the window crossed a width the docked layout turns on.
 */
export const LAYOUT_EVENT = 'rs:layoutchange';

// Scout docks as a column at this width and wider; narrower it opens over the page.
export const DOCK_COLUMN = '(min-width: 80rem)';
// The docked column and the preview pane both fit beside a list from here up.
export const DOCK_ROOMY = '(min-width: 90rem)';

/** What is stored, and what a signed-in account keeps a copy of. */
export type PrefsEnvelope = Prefs & { v: typeof PREFS_VERSION; at: number };

function pick<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return allowed.includes(value as T) ? (value as T) : undefined;
}

/**
 * Read an envelope of either version into preferences and its stamp, dropping anything
 * unrecognized rather than trusting it. Null when the value is not an envelope at all.
 * A version 1 envelope has no stamp and reads as made at time zero: older than anything.
 */
export function parseEnvelope(raw: unknown): { prefs: Prefs; at: number } | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const env = raw as Record<string, unknown>;
  if (env.v !== 1 && env.v !== PREFS_VERSION) return null;
  const prefs: Record<string, string> = {};
  for (const field of FIELDS) {
    const value = pick(env[field.key], field.allowed);
    if (value) prefs[field.key] = value;
  }
  const at = typeof env.at === 'number' && Number.isFinite(env.at) && env.at > 0 ? env.at : 0;
  return { prefs: prefs as Prefs, at };
}

function readStored(): { prefs: Prefs; at: number } {
  if (typeof localStorage === 'undefined') return { prefs: {}, at: 0 };
  try {
    const parsed = parseEnvelope(JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null'));
    return parsed ?? { prefs: {}, at: 0 };
  } catch {
    return { prefs: {}, at: 0 };
  }
}

/** The stored preferences, with anything unrecognized dropped rather than trusted. */
export function readPrefs(): Prefs {
  return readStored().prefs;
}

/** The stored envelope as a signed-in account would keep it: current version, clean keys. */
export function readEnvelope(): PrefsEnvelope {
  const { prefs, at } = readStored();
  return { v: PREFS_VERSION, ...prefs, at };
}

/**
 * The value for <html data-account-prefs> on a signed-in page: the account's stored copy,
 * cleaned, as the JSON the pre-paint script reads. An account that has never synced gets a
 * stamp of zero - older than anything - so the attribute still says "this page syncs".
 */
export function accountPrefsAttribute(stored: unknown): string {
  const parsed = parseEnvelope(stored) ?? { prefs: {}, at: 0 };
  const envelope: PrefsEnvelope = { v: PREFS_VERSION, ...parsed.prefs, at: parsed.at };
  return JSON.stringify(envelope);
}

/** Set the html data attributes the stylesheets key on; absent value = attribute removed. */
export function applyPrefAttributes(prefs: Prefs): void {
  const root = document.documentElement;
  for (const field of FIELDS) {
    const stored = prefs[field.key];
    const value = field.unset === undefined ? stored : stored ? undefined : field.unset;
    if (value) root.setAttribute(`data-${field.attr}`, value);
    else root.removeAttribute(`data-${field.attr}`);
  }
  // Scout docked beside the page takes a column of its own, and the layout gives it the
  // room: the rail is icons, and on a window too narrow for three columns the preview
  // pane steps aside. Neither is a choice the reader made, so neither is stored - the
  // attributes say what is on screen, and they go back when Scout leaves. theme-script.js
  // does the same before first paint.
  if (root.dataset.scout === 'docked' && window.matchMedia(DOCK_COLUMN).matches) {
    root.setAttribute('data-rail', 'collapsed');
    if (!window.matchMedia(DOCK_ROOMY).matches) root.removeAttribute('data-split');
  }
}

/** Put the layout attributes back in line after Scout docked or left, or the window moved. */
export function relayout(): void {
  applyPrefAttributes(readPrefs());
  document.dispatchEvent(new CustomEvent(LAYOUT_EVENT));
}

/**
 * Change preferences and make them visible at once: null clears a key back to its default,
 * an absent key stays as it is. Returns the resulting preferences for the caller's state.
 */
export function updatePrefs(changes: { [K in keyof Prefs]?: Prefs[K] | null }): Prefs {
  const prefs = readPrefs();
  for (const { key } of FIELDS) {
    if (!(key in changes)) continue;
    const value = changes[key];
    if (value === null) delete prefs[key];
    else if (value !== undefined) (prefs as Record<string, string>)[key] = value;
  }
  // Written even when every choice is back at its default: the stamp is what tells an
  // account's older copy that the reset is the newer decision.
  const envelope: PrefsEnvelope = { v: PREFS_VERSION, ...prefs, at: Date.now() };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(envelope));
  } catch {
    // Quota or private mode: the choice still applies to this page, it just will not
    // survive a reload.
  }
  applyPrefAttributes(prefs);
  document.dispatchEvent(new CustomEvent(PREFS_EVENT, { detail: envelope }));
  return prefs;
}

/**
 * Run a DOM-mutating change inside a view transition, so the page cross-fades to its new
 * appearance instead of cutting. Falls back to a plain call when the API is missing or
 * when either motion switch asks for stillness.
 *
 * Callers wrap their outermost event handler exactly once: every state change that should
 * land in the "new" snapshot belongs inside `mutate` (Svelte flushes in a microtask,
 * which the transition waits out before capturing), and nothing inside may call this
 * again - a nested startViewTransition skips the one in flight.
 */
export function withViewTransition(mutate: () => void): void {
  if (typeof document.startViewTransition !== 'function' || prefersReducedMotion()) {
    mutate();
    return;
  }
  document.startViewTransition(mutate);
}

/** The stored theme choice; absence has always meant "follow the OS". */
export function themeChoice(): ThemeChoice {
  if (typeof localStorage === 'undefined') return 'system';
  try {
    const stored = localStorage.getItem(THEME_KEY);
    return stored === 'light' || stored === 'dark' ? stored : 'system';
  } catch {
    return 'system';
  }
}

/**
 * Apply a theme choice now: persist it (removing the key for "system"), resolve it to a
 * concrete theme, restyle the page and the browser chrome, and tell other islands. The
 * event is what keeps the header toggle honest when the settings drawer changes the theme.
 */
export function applyTheme(choice: ThemeChoice): 'light' | 'dark' {
  try {
    if (choice === 'system') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, choice);
  } catch {
    // Same stance as above: apply without surviving.
  }
  const resolved =
    choice === 'system'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
      : choice;
  document.documentElement.dataset.theme = resolved;
  const chrome = resolved === 'dark' ? '#191713' : '#faf7f1';
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    meta.setAttribute('content', chrome);
  }
  document.dispatchEvent(new CustomEvent('rs:themechange', { detail: { choice, resolved } }));
  return resolved;
}

// --- Feed defaults (a cookie, because the server applies them) ---

export type FeedSort = 'newest' | 'citations' | 'activity';
export type FeedDays = '7' | '14' | '30' | 'all';
export type FeedTopic = 'nlp' | 'cv' | 'rl';

export interface FeedDefaults {
  sort?: FeedSort;
  days?: FeedDays;
  topic?: FeedTopic;
}

export const FEED_SORTS: readonly FeedSort[] = ['newest', 'citations', 'activity'];
export const FEED_DAYS: readonly FeedDays[] = ['7', '14', '30', 'all'];
export const FEED_TOPICS: readonly FeedTopic[] = ['nlp', 'cv', 'rl'];

// Deliberately device-level, not scoped to the signed-in account (unlike the Scout
// transcript, which carries an owner tag): the cookie holds three enum preferences with no
// personal data and nothing another account could learn from, the same class as rs-theme.
export const FEED_DEFAULTS_COOKIE = 'rs-feed-defaults';

/**
 * Parse a cookie value into feed defaults. Pure and forgiving: the value may arrive raw or
 * URI-encoded, anything malformed or unrecognized is dropped, and a result with nothing
 * left in it is null so callers can treat "no defaults" as one case. Never throws - a bad
 * cookie must not take down the server render that reads it.
 */
export function parseFeedDefaults(raw: string | null | undefined): FeedDefaults | null {
  if (!raw) return null;
  let parsed: unknown = null;
  for (const candidate of [raw, safeDecode(raw)]) {
    if (candidate === null) continue;
    try {
      parsed = JSON.parse(candidate);
      break;
    } catch {
      continue;
    }
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const env = parsed as Record<string, unknown>;
  const defaults: FeedDefaults = {};
  const sort = pick(env.sort, FEED_SORTS);
  const days = pick(env.days, FEED_DAYS);
  const topic = pick(env.topic, FEED_TOPICS);
  if (sort) defaults.sort = sort;
  if (days) defaults.days = days;
  if (topic) defaults.topic = topic;
  return Object.keys(defaults).length > 0 ? defaults : null;
}

function safeDecode(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export function serializeFeedDefaults(defaults: FeedDefaults): string {
  return encodeURIComponent(JSON.stringify(defaults));
}

/** Persist feed defaults for a year; an empty object clears the cookie instead. */
export function writeFeedDefaultsCookie(defaults: FeedDefaults): void {
  if (Object.keys(defaults).length === 0) {
    clearFeedDefaultsCookie();
    return;
  }
  document.cookie = `${FEED_DEFAULTS_COOKIE}=${serializeFeedDefaults(defaults)}; Path=/; Max-Age=31536000; SameSite=Lax`;
}

export function clearFeedDefaultsCookie(): void {
  document.cookie = `${FEED_DEFAULTS_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`;
}

/** The current feed defaults as the browser sees them, for the settings UI's initial state. */
export function readFeedDefaultsCookie(): FeedDefaults | null {
  if (typeof document === 'undefined') return null;
  const entry = document.cookie
    .split('; ')
    .find((part) => part.startsWith(`${FEED_DEFAULTS_COOKIE}=`));
  return parseFeedDefaults(entry ? entry.slice(FEED_DEFAULTS_COOKIE.length + 1) : null);
}
