// Saved views: the pure half. What a view holds, how one is described in a line, whether the
// page in front of the reader still matches the view it was opened from, and what to say
// when the API refuses a change. Nothing here touches the DOM or the network, so the server
// render and the menu island share it and the tests need neither.

import type { Prefs } from './prefs';
import { subjectLabel, TOPICS } from './taxonomy';

/** How the list was arranged. Width and the rail belong to the window, not to a view. */
export interface ViewLayout {
  view?: 'cards' | 'table' | null;
  /* 'off' when the view hides the preview pane. 'on' is what views saved before the
     pane became the default carry; it reads the same as nothing. */
  split?: 'off' | 'on' | null;
}

export interface SavedView {
  id: number;
  name: string;
  /* The feed's parameters, already reduced by the API to the ones a view keeps. */
  query_string: string;
  /* null is the plain list with no preview pane. */
  layout: ViewLayout | null;
  position: number;
  /* Sent back with every edit; the API refuses an edit made against an older one. */
  revision: number;
}

export interface SavedViewList {
  items: SavedView[];
  limit: number;
}

/**
 * The feed parameters a view keeps - the API's list (store/views.py QUERY_KEYS). The API
 * reduces what it is sent regardless; this copy exists so the page can tell whether it
 * still matches a view without asking.
 */
export const VIEW_QUERY_KEYS: readonly string[] = [
  'days',
  'year',
  'month',
  'category',
  'subject',
  'topic',
  'keyword',
  'author',
  'venue',
  'min_citations',
  'revised',
  'sort',
];

export const MAX_VIEW_NAME = 60;

const DEFAULT_WINDOW_DAYS = '7';

function entries(query: string | URLSearchParams): [string, string][] {
  const params = typeof query === 'string' ? new URLSearchParams(query) : query;
  return [...params.entries()].filter(
    ([key, value]) => VIEW_QUERY_KEYS.includes(key) && value !== '',
  );
}

/** A query reduced to what a view keeps: no page, no view pointer, no stray keys. */
export function viewQuery(query: string | URLSearchParams): string {
  return new URLSearchParams(entries(query)).toString();
}

/** Same filters, whatever order the parameters arrived in. */
export function sameQuery(a: string, b: string): boolean {
  const key = (query: string) =>
    entries(query)
      .map(([name, value]) => `${name}=${value}`)
      .sort()
      .join('&');
  return key(a) === key(b);
}

/** The part of the reader's preferences a view stores, or null for the plain list. */
export function layoutOf(prefs: Pick<Prefs, 'view' | 'split'>): ViewLayout | null {
  const layout: ViewLayout = {};
  if (prefs.view) layout.view = prefs.view;
  if (prefs.split) layout.split = prefs.split;
  return layout.view || layout.split ? layout : null;
}

/** Whether a stored layout hides the preview pane: 'off', or null for the default. */
export function splitOf(layout: ViewLayout | null): 'off' | null {
  return layout?.split === 'off' ? 'off' : null;
}

export function sameLayout(a: ViewLayout | null, b: ViewLayout | null): boolean {
  return (a?.view ?? null) === (b?.view ?? null) && splitOf(a) === splitOf(b);
}

export function layoutLabel(layout: ViewLayout | null): string {
  const base = layout?.view === 'cards' ? 'Cards' : layout?.view === 'table' ? 'Table' : 'List';
  return splitOf(layout) === 'off' ? `${base} without preview` : base;
}

function listed(values: string[]): string {
  if (values.length <= 1) return values.join('');
  return `${values.slice(0, -1).join(', ')} and ${values[values.length - 1]}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * A query string as the phrases a reader would use for it, most identifying first. The
 * window is always stated, because a view with no window is not unbounded: the feed opens
 * on its last week.
 */
export function describeQuery(query: string): string[] {
  const params = new URLSearchParams(query);
  const parts: string[] = [];
  const subjects = params.getAll('subject').map(subjectLabel);
  // The full name: the toolbar's short form (RL, CV) is for a row of three pills.
  const topics = params
    .getAll('topic')
    .map((key) => TOPICS.find((topic) => topic.key === key)?.label ?? key);
  const categories = params.getAll('category');
  const keywords = params.getAll('keyword');
  if (subjects.length > 0) parts.push(listed(subjects));
  if (topics.length > 0) parts.push(listed(topics));
  if (categories.length > 0) parts.push(listed(categories));
  if (keywords.length > 0) parts.push(listed(keywords));
  if (params.get('revised') === '1') parts.push('revised papers only');

  const year = params.get('year');
  const month = Number(params.get('month'));
  if (year) {
    parts.push(month >= 1 && month <= 12 ? `${MONTHS[month - 1]} ${year}` : year);
  } else {
    parts.push(`last ${params.get('days') || DEFAULT_WINDOW_DAYS} days`);
  }

  const minCitations = params.get('min_citations');
  if (minCitations) parts.push(`${minCitations}+ citations`);
  const author = params.get('author');
  if (author) parts.push(`author ${author}`);
  const venue = params.get('venue');
  if (venue) parts.push(`venue ${venue}`);
  const sort = params.get('sort');
  if (sort === 'citations') parts.push('most cited');
  if (sort === 'activity') parts.push('most active');
  return parts;
}

// The phrases this module writes itself. A line that opens with one of them gets a capital;
// a line that opens with a category code or a keyword is somebody else's spelling (cs.CL)
// and is left exactly as it is.
const OWN_PHRASE = /^(last|revised|author|venue|most) /;

function sentenceCase(text: string): string {
  return OWN_PHRASE.test(text) ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/** One line for the menu: "Reinforcement learning, last 14 days, most active · Table". */
export function describeView(view: Pick<SavedView, 'query_string' | 'layout'>): string {
  const filters = sentenceCase(describeQuery(view.query_string).join(', '));
  return `${filters} · ${layoutLabel(view.layout)}`;
}

/**
 * Where a view opens. The id rides along so the page it lands on can name the view it came
 * from and offer to update it once the filters move.
 */
export function viewHref(view: Pick<SavedView, 'id' | 'query_string'>): string {
  const query = viewQuery(view.query_string);
  return query ? `/?${query}&view=${view.id}` : `/?view=${view.id}`;
}

/** The view id a URL names, or null: digits only, so nothing else reaches a request path. */
export function parseViewId(raw: string | null | undefined): number | null {
  if (!raw || !/^\d{1,15}$/.test(raw)) return null;
  const id = Number(raw);
  return id > 0 ? id : null;
}

export function findView(views: SavedView[], id: number | null): SavedView | null {
  return id === null ? null : (views.find((view) => view.id === id) ?? null);
}

/** Whether the page in front of the reader has drifted from the view it was opened from. */
export function viewChanged(view: SavedView, query: string, layout: ViewLayout | null): boolean {
  return !sameQuery(view.query_string, query) || !sameLayout(view.layout, layout);
}

/** A name as the API will store it: whitespace runs collapsed, ends trimmed. */
export function cleanViewName(raw: string): string {
  return raw.split(/\s+/).filter(Boolean).join(' ');
}

/** The list with one view replaced, added or removed, in position order. */
export function withView(views: SavedView[], changed: SavedView): SavedView[] {
  const rest = views.filter((view) => view.id !== changed.id);
  return [...rest, changed].sort((a, b) => a.position - b.position);
}

export interface Refusal {
  message: string;
  /* The row as it stands, sent with a refused edit made against an older revision. */
  current: SavedView | null;
}

function isSavedView(value: unknown): value is SavedView {
  if (typeof value !== 'object' || value === null) return false;
  const view = value as Record<string, unknown>;
  return (
    typeof view.id === 'number' &&
    typeof view.name === 'string' &&
    typeof view.query_string === 'string' &&
    typeof view.position === 'number' &&
    typeof view.revision === 'number'
  );
}

/**
 * What to tell the reader when a change is refused. The API names the reason with a code;
 * a status with no code (an older API, a proxy error) still gets a sentence.
 */
export function refusal(status: number, body: unknown): Refusal {
  const detail =
    typeof body === 'object' && body !== null ? (body as { detail?: unknown }).detail : null;
  const fields =
    typeof detail === 'object' && detail !== null ? (detail as Record<string, unknown>) : {};
  const code = typeof fields.code === 'string' ? fields.code : '';
  const current = isSavedView(fields.current) ? fields.current : null;
  if (code === 'name_taken') {
    return { message: 'You already have a view with that name.', current };
  }
  if (code === 'limit_reached') {
    return { message: 'That is the limit. Delete a view to save another.', current };
  }
  if (code === 'name_invalid' || status === 422) {
    return { message: `Give the view a name of up to ${MAX_VIEW_NAME} characters.`, current };
  }
  if (code === 'stale') {
    return {
      message: 'This view was changed somewhere else. It is up to date now; try again.',
      current,
    };
  }
  if (code === 'not_found' || status === 404) {
    return { message: 'That view no longer exists.', current };
  }
  if (status === 401) return { message: 'Sign in to keep views.', current };
  return { message: 'That did not go through. Try again.', current };
}
