// Server-side client for the ResearchScout API. The list and catalogue readers return a
// CatalogResult so pages can tell an unreachable API from an HTTP error from an empty
// shelf and say so; the remaining helpers return null on any failure, which reads as a
// quietly degraded page rather than a 500 when the API is down.

import { appDuration, recordApiCall } from './server-timing';
import type { PaperVersions } from './versions';
import type { SavedViewList } from './views';

export interface Author {
  name: string;
  affiliation: string | null;
}

export interface PaperSummary {
  id: string;
  title: string;
  abstract: string;
  authors: Author[];
  categories: string[];
  primary_category: string | null;
  venue: string | null;
  comment: string | null;
  citation_count: number;
  published_at: string;
  // The newest revision seen (arXiv's vN); null where it was never recorded. Optional
  // because an API one release behind does not send either field.
  version?: number | null;
  // When the paper was last revised; null for one still at its first version.
  revised_at?: string | null;
  // When the corpus first stored the paper: what "new since your last visit" compares.
  // Absent from an API that predates the field, which is how a page knows not to ask.
  arrived_at?: string | null;
  source: string;
  url: string | null;
  pdf_url: string | null;
  // Stream enrichment (null until the categorize stage has seen the paper).
  keywords?: string[] | null;
  labels?: { label: string; source: string; score?: number | null }[] | null;
  score: number | null;
  // Why the personalized feed picked this paper (null everywhere else).
  reason?: string | null;
}

export interface FeedParams {
  q?: string;
  days?: string;
  year?: string;
  month?: string;
  category?: string[];
  /** The field a paper is in; repeat to widen. */
  subject?: string[];
  /** The technique it uses; repeat to widen. Narrows against subject. */
  topic?: string[];
  author?: string;
  venue?: string;
  /** Extracted keyword phrases; repeat to widen. */
  keyword?: string[];
  minCitations?: string;
  /** Only papers revised since they were first submitted. */
  revised?: boolean;
  sort?: string;
  /** 'asc' or 'desc'; omitted takes the column's natural direction. */
  direction?: string;
  page?: number;
  /** Only papers the corpus stored at or after this moment (an ISO timestamp). */
  arrivedSince?: string;
  /** How many to return; the page size unless a caller only wants the count. */
  limit?: number;
}

export interface PaperPage {
  items: PaperSummary[];
  total: number | null;
}

export const PAGE_SIZE = 20;

const API_URL = process.env.API_URL ?? 'http://localhost:8000';
// The shared secret that gets this deployment past the API's front door: unset locally, where
// the API is open. Server-side only - it never reaches a browser.
const SERVICE_TOKEN = process.env.API_SERVICE_TOKEN ?? '';

/** Headers for a server-side API call: the caller's account token, plus the service token. */
export function apiHeaders(token?: string | null): Record<string, string> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (SERVICE_TOKEN) headers['x-rs-service-token'] = SERVICE_TOKEN;
  return headers;
}

// The listing is the one tokenless-capable read whose answer depends on who asks: the API
// leaves a signed-in reader's dismissed papers out of the feed. So the feed passes the
// reader's token, and the in-process cache is offered only to a search, which dismissals
// never touch - a cached feed would hand one reader's list to the next.
export async function fetchPapers(
  params: FeedParams,
  token?: string | null,
): Promise<CatalogResult<PaperPage>> {
  const search = new URLSearchParams({ limit: String(params.limit ?? PAGE_SIZE) });
  if (params.q) search.set('q', params.q);
  if (params.arrivedSince) search.set('arrived_since', params.arrivedSince);
  if (params.days) search.set('days', params.days);
  if (params.year) search.set('year', params.year);
  if (params.month) search.set('month', params.month);
  if (params.author) search.set('author', params.author);
  if (params.venue) search.set('venue', params.venue);
  if (params.minCitations) search.set('min_citations', params.minCitations);
  if (params.revised) search.set('revised', 'true');
  if (params.sort && params.sort !== 'newest') search.set('sort', params.sort);
  for (const value of params.category ?? []) search.append('category', value);
  for (const value of params.subject ?? []) search.append('subject', value);
  for (const value of params.topic ?? []) search.append('topic', value);
  for (const value of params.keyword ?? []) search.append('keyword', value);
  if (!params.q && params.page && params.page > 1) {
    search.set('offset', String((params.page - 1) * PAGE_SIZE));
  }
  // The token is what lets the API leave a reader's dismissed papers out of the feed. A
  // search ignores dismissals by design, so it goes without one and its answer - the same
  // for every reader - can be shared; the feed is never held, token or not.
  const searching = Boolean(params.q);
  const result = await readCatalog<{ items: PaperSummary[]; total: number | null }>(
    `/v1/papers?${search}`,
    searching ? null : token,
    { cacheable: searching },
  );
  return result.ok
    ? { ok: true, data: { items: result.data.items, total: result.data.total } }
    : result;
}

// Just the saved paper ids - what a page needs to light its save buttons, without pulling
// the whole library. A failure reads as an empty saved set: buttons render unsaved rather
// than the page failing.
export async function fetchSavedIds(token?: string | null): Promise<CatalogResult<string[]>> {
  const result = await readCatalog<{ ids: string[] }>('/v1/me/saved/ids', token);
  return result.ok ? { ok: true, data: result.data.ids } : result;
}

// The papers this reader opened in the last month - what lets a list show where they have
// already been. A failure, or an API from before the route existed, reads as none.
export async function fetchSeenIds(token?: string | null): Promise<CatalogResult<string[]>> {
  const result = await readCatalog<{ ids: string[] }>('/v1/me/seen/ids', token);
  return result.ok ? { ok: true, data: result.data.ids } : result;
}

// The reading list with its library fields - what /saved renders, and with a limit the
// feed's short preview.
export interface SavedPaperItem extends PaperSummary {
  status: 'to-read' | 'reading' | 'done';
  tags: string[];
  note: string | null;
  saved_at: string | null;
}

// What a reader keeps with one paper - what the paper page needs to show the paper's place
// in the reading list, without pulling the list. An API from before this route answers 404,
// which the page reads as "saved or not is all I can say" and takes from fetchSavedIds.
export interface SavedEntry {
  saved: boolean;
  status: SavedPaperItem['status'];
  tags: string[];
  note: string | null;
  /** Every tag the reader uses, for the editor's one-press suggestions. */
  vocabulary: string[];
}

const SAVED_STATUSES: readonly string[] = ['to-read', 'reading', 'done'];

export async function fetchSavedEntry(
  id: string,
  token?: string | null,
): Promise<CatalogResult<SavedEntry>> {
  const result = await readCatalog<Partial<SavedEntry>>(
    `/v1/me/saved/paper/${encodeURIComponent(id)}`,
    token,
  );
  if (!result.ok) return result;
  const body = result.data;
  return {
    ok: true,
    data: {
      saved: body.saved === true,
      status: body.status && SAVED_STATUSES.includes(body.status) ? body.status : 'to-read',
      tags: Array.isArray(body.tags) ? body.tags : [],
      note: body.note ?? null,
      vocabulary: Array.isArray(body.vocabulary) ? body.vocabulary : [],
    },
  };
}

export interface SavedLibrary {
  items: SavedPaperItem[];
  /** Every tag the reader uses, for the chips over the list. */
  tags: string[];
  /** Papers per reading status under the same tag and search. Absent from an older API. */
  counts?: Record<string, number>;
}

export interface SavedListParams {
  status?: string;
  tag?: string;
  q?: string;
  /** saved (the default), published, title, or queue: reading, then to read, then done. */
  sort?: string;
  /** At most this many rows of the chosen order - the feed's strip wants one. */
  limit?: number;
}

export async function fetchSavedList(
  params: SavedListParams,
  token?: string | null,
): Promise<CatalogResult<SavedLibrary>> {
  const search = new URLSearchParams();
  if (params.status) search.set('status', params.status);
  if (params.tag) search.set('tag', params.tag);
  if (params.q) search.set('q', params.q);
  if (params.sort && params.sort !== 'saved') search.set('sort', params.sort);
  if (params.limit) search.set('limit', String(params.limit));
  const query = search.toString();
  return readCatalog<SavedLibrary>(`/v1/me/saved${query ? `?${query}` : ''}`, token);
}

/* The reader's profile shape, for the For You transparency header. */
export interface FeedProfileInfo {
  interests: number;
  saves: number;
  reads: number;
  centroids: number;
}

/* The feed envelope: the ranked papers plus, when there is a profile, its shape. `profile` is
   absent on cold start and from a pre-wave backend; both this and the old page tolerate both. */
export interface ForYouFeed {
  items: PaperSummary[];
  profile?: FeedProfileInfo | null;
  /* The look-back the API used after clamping, and the corpus retention window (null = off).
     Both absent from a backend that predates retention. */
  window_days?: number | null;
  retention_days?: number | null;
}

export async function fetchForYou(
  token?: string | null,
  opts: { days?: number; limit?: number } = {},
): Promise<CatalogResult<ForYouFeed>> {
  const search = new URLSearchParams();
  if (opts.days) search.set('days', String(opts.days));
  if (opts.limit) search.set('limit', String(opts.limit));
  const query = search.toString();
  return readCatalog<ForYouFeed>(`/v1/me/feed${query ? `?${query}` : ''}`, token);
}

export async function fetchInterests(token?: string | null): Promise<string[] | null> {
  const answer = await apiGet('/v1/me/interests', token);
  return answer.ok ? (answer.body as { interests: string[] }).interests : null;
}

/** The account in numbers, for its own profile page. */
export interface AccountSummary {
  /** When the account row was created; null for one that never was. */
  member_since: string | null;
  /** Saved papers per reading status, every status present. */
  saved: Record<string, number>;
  interests: number;
  /** Different papers opened in the last `opened_days` days - as far back as events go. */
  opened: number;
  opened_days: number;
  dismissed: number;
  /** Null when highlights are not synced: they live in the browser, which counts them. */
  highlights: number | null;
  highlighted_papers: number | null;
}

// A 404 here is an API one release behind this page, not a fault: the page leaves the
// numbers out. Every other failure is said, beside the blocks that do not need them.
export async function fetchSummary(token?: string | null): Promise<CatalogResult<AccountSummary>> {
  return readCatalog<AccountSummary>('/v1/me/summary', token);
}

/** Papers this account opened, newest first, and when each was last opened. */
export interface RecentViews {
  items: PaperSummary[];
  /** By paper id. Empty from an API that predates the field. */
  viewedAt: Record<string, string>;
}

export async function fetchRecentViews(token?: string | null): Promise<CatalogResult<RecentViews>> {
  const result = await readCatalog<{ items: PaperSummary[]; viewed_at?: Record<string, string> }>(
    '/v1/me/recent',
    token,
  );
  return result.ok
    ? { ok: true, data: { items: result.data.items, viewedAt: result.data.viewed_at ?? {} } }
    : result;
}

/** This account's recent searches, newest first. */
export async function fetchSearchHistory(token?: string | null): Promise<CatalogResult<string[]>> {
  const result = await readCatalog<{ items: string[] }>('/v1/me/history', token);
  return result.ok ? { ok: true, data: result.data.items } : result;
}

export async function fetchPaper(id: string): Promise<PaperSummary | null> {
  // Encoded because canonical ids carry scheme separators and slashes as a matter of
  // course - doi:10.1145/3576915 is a normal id, not an edge case.
  const answer = await apiGet(`/v1/papers/${encodeURIComponent(id)}`);
  return answer.ok ? (answer.body as PaperSummary) : null;
}

// A paper's neighborhood: stored works it references, stored works citing it, and its
// embedding nearest neighbors. Every entry carries breakthrough momentum in score, the
// same scale the detail endpoint serves, so one meter normalization covers the page.
export interface RelatedPapers {
  references: PaperSummary[];
  cited_by: PaperSummary[];
  similar: PaperSummary[];
}

export async function fetchRelated(id: string): Promise<RelatedPapers | null> {
  const answer = await apiGet(`/v1/papers/${encodeURIComponent(id)}/related`);
  return answer.ok ? (answer.body as RelatedPapers) : null;
}

// A paper's revision history, newest first: the versions that were fetched, plus the first.
// The shapes live in lib/versions.ts beside the code that turns them into a timeline.
export async function fetchVersions(id: string): Promise<PaperVersions | null> {
  const answer = await apiGet(`/v1/papers/${encodeURIComponent(id)}/versions`);
  return answer.ok ? (answer.body as PaperVersions) : null;
}

// The trends payload: benchmark frontiers over time plus the recent notable releases.
export interface SotaPoint {
  on: string;
  score: number;
  model_name: string;
  /* The catalogue id of the model that set the record, or null when it is not catalogued. */
  model_id?: string | null;
}

export interface SotaSeries {
  id: string;
  name: string;
  scale: string;
  points: SotaPoint[];
}

export interface TrendsData {
  sota: SotaSeries[];
  releases: NotableModel[];
}

export async function fetchTrends(): Promise<CatalogResult<TrendsData>> {
  return readCatalog<TrendsData>('/v1/trends');
}

// When the catalogue and topics were last rebuilt — the trends-family "data as of" line.
export interface CatalogFreshness {
  models_at: string | null;
  benchmarks_at: string | null;
  topics_at: string | null;
  /* The newer of the model and benchmark refreshes — a single "catalogue data as of" moment. */
  as_of: string | null;
}

export async function fetchCatalogFreshness(): Promise<CatalogResult<CatalogFreshness>> {
  return readCatalog<CatalogFreshness>('/v1/catalog/freshness');
}

// A data source as /about lists it. The attribution fields are null together when a source
// has not declared one in config/sources.yaml, which the page shows rather than hides.
export interface SourceInfo {
  name: string;
  kind: string;
  enabled: boolean;
  display_name: string | null;
  homepage: string | null;
  terms_url: string | null;
  data_license: string | null;
  provides: string | null;
}

export async function fetchSources(): Promise<SourceInfo[] | null> {
  const answer = await apiGet('/v1/sources');
  return answer.ok ? (answer.body as { items: SourceInfo[] }).items : null;
}

// The deployment's own account of itself: freshness, recent runs, self-checks, schedule.
// The about page renders it and the footer reads the freshness line.
export interface SchedulerRun {
  task: string;
  started_at: string;
  finished_at: string | null;
  ok: boolean;
  note: string;
}

export interface HealthCheckInfo {
  name: string;
  status: string;
  detail: string;
}

export interface ScheduleGroup {
  group: string;
  at: string[];
  timezone: string;
  next_run: string | null;
}

export interface AskStats {
  days: number;
  asked: number;
  found_rate: number | null;
  fast_p50_ms: number | null;
  fast_p95_ms: number | null;
  llm_p50_ms: number | null;
  llm_p95_ms: number | null;
  notfound: string[];
  // Outcome counts and the hallucination rate; optional so an older API still parses.
  refused?: number;
  llm_errors?: number;
  busy?: number;
  hallucination_rate?: number | null;
}

export interface LlmPurposeCalls {
  purpose: string;
  calls: number;
  ok: number;
  quota: number;
  errors: number;
  prompt_tokens: number;
  completion_tokens: number;
}

// Today's model spend from the llm_usage ledger - the daily-budget view.
export interface LlmStats {
  model: string;
  calls_today: number;
  prompt_tokens_today: number;
  completion_tokens_today: number;
  by_purpose: LlmPurposeCalls[];
  last_quota_at: string | null;
}

export interface FeedStats {
  days: number;
  requests: number;
  p50_ms: number | null;
  p95_ms: number | null;
  cache_hit_rate: number | null;
}

export interface PageRouteStats {
  /** The route's template, such as /papers/:id. */
  route: string;
  nav: 'hard' | 'soft' | 'restore';
  views: number;
  ttfb_p50_ms: number | null;
  lcp_p50_ms: number | null;
  lcp_p95_ms: number | null;
  ready_p50_ms: number | null;
  ready_p95_ms: number | null;
  server_p50_ms: number | null;
  api_p50_ms: number | null;
}

export interface PageStats {
  days: number;
  views: number;
  routes: PageRouteStats[];
}

export interface SystemStatus {
  version: string;
  build_sha: string | null;
  migration: string | null;
  papers: number;
  newest_paper_at: string | null;
  newest_paper_created_at: string | null;
  runs: SchedulerRun[];
  pipeline_due_at: string | null;
  scheduler_started_at: string | null;
  health: HealthCheckInfo[];
  last_health_run: SchedulerRun | null;
  schedule: ScheduleGroup[];
  // Ask/chat usage over the last week; null when nothing was asked (or an older API).
  ask?: AskStats | null;
  // Today's model spend; null when no calls today (or an older API).
  llm?: LlmStats | null;
  // For You render latency over the last week; null when nothing rendered (or an older API).
  feed?: FeedStats | null;
  // Page load timings from readers' browsers; null when none arrived (or an older API).
  pages?: PageStats | null;
  // When the catalogue and topics were last rebuilt; null when empty (or an older API).
  catalog?: CatalogFreshness | null;
}

export async function fetchSystemStatus(): Promise<SystemStatus | null> {
  // Not cached: this is the page that answers "is it fresh right now".
  const answer = await apiGet('/v1/system/status', null, { cacheable: false });
  return answer.ok ? (answer.body as SystemStatus) : null;
}

// The signed-in account and whether it still owes a terms acceptance. The server decides
// which version is current; the site just reports it back when the visitor accepts.
export interface Account {
  sub: string;
  username: string;
  email: string | null;
  display_name: string | null;
  avatar: string | null;
  /* The account's copy of the appearance and layout envelope (lib/prefs.ts). Optional:
     an API from before the field existed leaves it out. */
  prefs?: unknown;
  terms_required: string;
  terms_accepted_version: string | null;
  terms_accepted: boolean;
}

export async function fetchAccount(token?: string | null): Promise<Account | null> {
  // Never rejects: the middleware starts this before the page renders and nothing awaits
  // it until the layout does, so a rejection here would be an unhandled one.
  const answer = await apiGet('/v1/me', token);
  return answer.ok ? (answer.body as Account) : null;
}

export function formatDate(iso: string): string {
  return iso.slice(0, 10);
}

// --- The AI landscape ---

export interface AiModel {
  id: string;
  name: string;
  organization: string | null;
  publication_date: string | null;
  domains: string[];
  task: string | null;
  parameters: number | null;
  training_compute_flop: number | null;
  accessibility: string | null;
  open_weights: boolean | null;
  link: string | null;
  // The paper this model came from, when this corpus holds it.
  paper_id: string | null;
  hf_repo: string | null;
  hf_downloads: number | null;
  hf_likes: number | null;
  sources: string[];
  scores: BenchmarkResult[];
}

export interface BenchmarkResult {
  benchmark: string;
  model: string;
  model_id: string | null;
  score: number;
  measured_on: string | null;
  origin: string | null;
  /** The benchmark's scale; see formatScore. */
  scale: string;
}

export interface Benchmark {
  id: string;
  name: string;
  released_on: string | null;
  result_count: number;
  /** "fraction" when the scores read as percentages, "raw" when they do not. */
  score_scale: string;
}

/**
 * A benchmark score as it should be shown, given the scale the server recorded for it.
 *
 * Most benchmarks are accuracies between zero and one, and multiplying those by a hundred was
 * done unconditionally - which is right for them and nonsense for the eleven that are a ratio,
 * an Elo or an amount of money. Vending Bench rendered as 1118187.3.
 */
export function formatScore(score: number, scale: string): string {
  if (scale === 'fraction') return (score * 100).toFixed(1);
  if (Math.abs(score) >= 1000) return score.toLocaleString('en-US', { maximumFractionDigits: 0 });
  return score.toFixed(2);
}

export interface BenchmarkDetail extends Benchmark {
  results: BenchmarkResult[];
}

export interface ModelParams {
  q?: string;
  organization?: string;
  domain?: string;
  openWeights?: string;
  withPaper?: boolean;
  paperId?: string;
  sort?: string;
  /** "asc" or "desc"; omitted takes the column's natural direction. */
  direction?: string;
  page?: number;
}

export const MODEL_PAGE_SIZE = 50;
export const MODEL_SORTS = [
  'released',
  'parameters',
  'compute',
  'downloads',
  'organization',
  'name',
] as const;
export type ModelSort = (typeof MODEL_SORTS)[number];

/**
 * Why a list or catalogue read came back with nothing.
 *
 * These helpers used to return null for every failure alike, so "the API is unreachable" was
 * what a page said whether the backend was down, older than the page, or simply had an empty
 * shelf. Those want four different things done about them, and the status is what tells
 * them apart. `status` is null when the request never reached the API at all.
 */
export interface CatalogFailure {
  status: number | null;
}

export type CatalogResult<T> = { ok: true; data: T } | { ok: false; failure: CatalogFailure };

/** What to tell a reader about a failed read, and what it means for whoever runs it. */
export function catalogMessage(failure: CatalogFailure, what: string): string {
  if (failure.status === null) return 'The API is unreachable - try again in a moment.';
  if (failure.status === 404) {
    return `This backend serves no ${what} endpoint, so it is older than this page. Rebuild and redeploy it.`;
  }
  return `The ${what} endpoint answered ${failure.status}. The API log will say why.`;
}

// A hung API used to stall SSR (and so TTFB) until the platform killed the function; the
// timeout turns that into the same degraded-page path a connection failure already takes.
const CATALOG_TIMEOUT_MS = 10_000;

// --- The one path every API read takes ---
//
// Three things happen here and nowhere else: the call is timed into the request's
// Server-Timing scope, it is bounded by the timeout above, and - for reads that carry no
// account token - its answer may come from a short in-process cache.
//
// The cache exists because the public catalogue (topics, digests, models, benchmarks, a
// paper and its neighborhood) is the same for everyone and changes a few times a day, while
// a signed-in reader's pages are never held by the CDN. Without it every navigation, and
// every hover-prefetch before it, asked the API the same questions again. Rules:
// - Only tokenless reads. A call that carries a token is somebody's own data and always
//   goes to the network; a caller can also opt a tokenless read out (cacheable: false).
// - Never anything under /v1/me, token or not. With sign-in off the API answers those for
//   the built-in local user without a token, and a held copy there would show a save or a
//   rename half a minute late.
// - Only successful answers. A failure is retried by the next render, not remembered.
// - Callers get their own copy, so a page that sorts or trims its data cannot edit what
//   the next request reads.
// - Concurrent identical reads share one request: a prefetch and the click behind it, or
//   two components on one page asking for the same thing.
// CATALOG_CACHE_TTL_MS sets the lifetime (default 30 seconds); 0 turns the cache off.

interface ApiAnswer {
  ok: boolean;
  /** The HTTP status, or null when the request never reached the API at all. */
  status: number | null;
  /** The parsed body of a successful answer; null otherwise. */
  body: unknown;
  /** Milliseconds the API says it spent on this answer itself, when it says. */
  app?: number;
}

interface ApiOptions {
  cacheable?: boolean;
}

const CATALOG_CACHE_MAX = 200;
const catalogCache = new Map<string, { expires: number; answer: ApiAnswer }>();
const inFlight = new Map<string, Promise<ApiAnswer>>();

function catalogCacheTtl(): number {
  const raw = Number(process.env.CATALOG_CACHE_TTL_MS ?? '30000');
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

function isAccountPath(path: string): boolean {
  return path === '/v1/me' || path.startsWith('/v1/me/') || path.startsWith('/v1/me?');
}

/** Forget every cached answer. For tests, which reuse paths across cases. */
export function clearCatalogCache(): void {
  catalogCache.clear();
  inFlight.clear();
}

async function requestApi(path: string, token?: string | null): Promise<ApiAnswer> {
  try {
    const response = await fetch(`${API_URL}${path}`, {
      headers: apiHeaders(token),
      signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS),
    });
    const app = appDuration(response.headers.get('server-timing'));
    if (!response.ok) return { ok: false, status: response.status, body: null, app };
    return { ok: true, status: response.status, body: await response.json(), app };
  } catch {
    return { ok: false, status: null, body: null };
  }
}

function remember(path: string, answer: ApiAnswer, ttl: number): void {
  // Insertion order is age, so the first key is the oldest entry; dropping it when full
  // keeps the map bounded without tracking use.
  if (catalogCache.size >= CATALOG_CACHE_MAX && !catalogCache.has(path)) {
    const oldest = catalogCache.keys().next().value;
    if (oldest !== undefined) catalogCache.delete(oldest);
  }
  catalogCache.delete(path);
  catalogCache.set(path, { expires: Date.now() + ttl, answer });
}

async function apiGet(
  path: string,
  token?: string | null,
  options: ApiOptions = {},
): Promise<ApiAnswer> {
  const startedAt = performance.now();
  const live = Boolean(token) || options.cacheable === false || isAccountPath(path);
  const ttl = live ? 0 : catalogCacheTtl();
  if (ttl === 0) {
    const answer = await requestApi(path, token);
    recordApiCall(path, startedAt, false, answer.app);
    return answer;
  }

  const hit = catalogCache.get(path);
  if (hit && hit.expires > Date.now()) {
    recordApiCall(path, startedAt, true);
    return { ...hit.answer, body: structuredClone(hit.answer.body) };
  }

  let pending = inFlight.get(path);
  if (!pending) {
    pending = requestApi(path).then((answer) => {
      inFlight.delete(path);
      if (answer.ok) remember(path, answer, ttl);
      return answer;
    });
    inFlight.set(path, pending);
  }
  const answer = await pending;
  recordApiCall(path, startedAt, false, answer.app);
  return { ...answer, body: structuredClone(answer.body) };
}

async function readCatalog<T>(
  path: string,
  token?: string | null,
  options: ApiOptions = {},
): Promise<CatalogResult<T>> {
  const answer = await apiGet(path, token, options);
  return answer.ok
    ? { ok: true, data: answer.body as T }
    : { ok: false, failure: { status: answer.status } };
}

export async function fetchModels(
  params: ModelParams = {},
): Promise<CatalogResult<{ items: AiModel[]; total: number }>> {
  const search = new URLSearchParams({ limit: String(MODEL_PAGE_SIZE) });
  if (params.q) search.set('q', params.q);
  if (params.organization) search.set('organization', params.organization);
  if (params.domain) search.set('domain', params.domain);
  if (params.openWeights) search.set('open_weights', params.openWeights);
  if (params.withPaper) search.set('with_paper', 'true');
  if (params.paperId) search.set('paper_id', params.paperId);
  if (params.sort && params.sort !== 'released') search.set('sort', params.sort);
  if (params.direction) search.set('direction', params.direction);
  if (params.page && params.page > 1) {
    search.set('offset', String((params.page - 1) * MODEL_PAGE_SIZE));
  }
  return readCatalog(`/v1/models?${search}`);
}

export async function fetchModel(id: string): Promise<CatalogResult<AiModel>> {
  return readCatalog(`/v1/models/${encodeURIComponent(id)}`);
}

export async function fetchBenchmarks(): Promise<CatalogResult<Benchmark[]>> {
  const result = await readCatalog<{ items: Benchmark[] }>('/v1/benchmarks');
  return result.ok ? { ok: true, data: result.data.items } : result;
}

export async function fetchBenchmark(id: string): Promise<CatalogResult<BenchmarkDetail>> {
  return readCatalog(`/v1/benchmarks/${encodeURIComponent(id)}?limit=50`);
}

/** One row per provider: its current flagship and how that scores on the headline benchmarks. */
export interface ProviderRow {
  provider: string;
  country: string | null;
  model_id: string;
  model_name: string;
  published_on: string | null;
  paper_id: string | null;
  open_weights: boolean | null;
  scores: Record<string, number>;
}

export interface ProviderTable {
  columns: { id: string; name: string; scale: string }[];
  items: ProviderRow[];
}

export async function fetchProviders(): Promise<CatalogResult<ProviderTable>> {
  return readCatalog('/v1/providers');
}

/** One row of the recent-models strip: a curated lab's model and its headline facts. */
export interface NotableModel {
  id: string;
  name: string;
  provider: string;
  country: string | null;
  published_on: string | null;
  parameters: number | null;
  open_weights: boolean | null;
}

export async function fetchNotableModels(): Promise<CatalogResult<NotableModel[]>> {
  const result = await readCatalog<{ items: NotableModel[] }>('/v1/models/notable');
  return result.ok ? { ok: true, data: result.data.items } : result;
}

/** One curated benchmark with the best curated-lab score and who holds it. */
export interface HeadlineBenchmark {
  id: string;
  name: string;
  scale: string;
  result_count: number;
  best_score: number;
  model_id: string;
  model_name: string;
  provider: string;
}

export async function fetchHeadlineBenchmarks(): Promise<CatalogResult<HeadlineBenchmark[]>> {
  const result = await readCatalog<{ items: HeadlineBenchmark[] }>('/v1/benchmarks/headline');
  return result.ok ? { ok: true, data: result.data.items } : result;
}

// --- Per-account site state (signed in only; a cache, so failures cost a suggestion) ---

/**
 * The feed query string this account last applied, or null.
 *
 * Offered back rather than redirected to. A bare "/" that bounced to the saved filters would
 * be a trap: pressing back returns to "/", which bounces again, so the unfiltered feed becomes
 * unreachable. A link is one click and no surprises.
 */
export async function fetchSavedFilters(token?: string | null): Promise<string | null> {
  const answer = await apiGet('/v1/me/filters', token);
  return answer.ok ? (answer.body as { query_string: string | null }).query_string || null : null;
}

/**
 * The account's saved views, in the order it keeps them.
 *
 * A result rather than a list-or-null: the feed leaves the menu out when this read fails,
 * which is also what happens in the minutes a new web build runs against an API that does
 * not have the route yet.
 */
export async function fetchViews(token?: string | null): Promise<CatalogResult<SavedViewList>> {
  return readCatalog<SavedViewList>('/v1/me/views', token);
}

export interface DigestSummary {
  slug: string;
  /* weekly | daily; defaulted by the API for rows older than the column. */
  kind: string;
  title: string;
  period_start: string;
  period_end: string;
  /* Papers in the issue; 0 on rows stored before the field existed. */
  item_count: number;
  /* False when the weekly prose is the deterministic fallback. */
  llm_ok: boolean;
}

/* One ranked paper of an issue; the enrichment fields are empty on legacy rows. */
export interface DigestItem {
  paper_id: string;
  title: string;
  score: number;
  citations: number;
  primary_category?: string | null;
  keywords?: string[];
  authors?: string[];
  author_count?: number;
  venue?: string | null;
  /* Per-signal-type breakthrough contributions - why the paper ranked. */
  why?: Record<string, number>;
}

export interface DigestDetail extends DigestSummary {
  body: string;
  items: DigestItem[];
}

export const DIGEST_PAGE_SIZE = 20;

export interface DigestPage {
  items: DigestSummary[];
  total: number;
  limit: number;
  offset: number;
}

/* Pure so the archive page's tab/pager links stay testable. */
export function digestQuery(params: { kind?: string; page?: number }): string {
  const search = new URLSearchParams();
  if (params.kind) search.set('kind', params.kind);
  search.set('limit', String(DIGEST_PAGE_SIZE));
  if (params.page && params.page > 1) {
    search.set('offset', String((params.page - 1) * DIGEST_PAGE_SIZE));
  }
  return search.toString();
}

export async function fetchDigests(
  params: { kind?: string; page?: number } = {},
): Promise<CatalogResult<DigestPage>> {
  const result = await readCatalog<DigestPage>(`/v1/digests?${digestQuery(params)}`);
  if (!result.ok) return result;
  // An API one deploy older than this page serves no total; the visible page is the floor.
  return {
    ok: true,
    data: { ...result.data, total: result.data.total ?? result.data.items.length },
  };
}

export async function fetchDigest(slug: string): Promise<CatalogResult<DigestDetail>> {
  return readCatalog(`/v1/digests/${encodeURIComponent(slug)}`);
}

export interface TopicPaper {
  paper_id: string;
  title: string;
  score: number;
  /* Filled on the topic-detail read; absent on the index list and for departed members. */
  primary_category?: string | null;
  published_at?: string | null;
}

export interface TopicHistoryPoint {
  built_at: string;
  size: number;
}

export interface TopicDetail {
  id: number;
  label: string;
  summary: string | null;
  score: number;
  size: number;
  trend: string | null;
  /* Cluster size per build, oldest first — the sparkline behind the trend word. */
  history: TopicHistoryPoint[];
  papers: TopicPaper[];
}

export async function fetchTopics(): Promise<CatalogResult<TopicDetail[]>> {
  const result = await readCatalog<{ items: TopicDetail[] }>('/v1/topics');
  return result.ok ? { ok: true, data: result.data.items } : result;
}

export async function fetchTopic(id: number): Promise<CatalogResult<TopicDetail>> {
  return readCatalog<TopicDetail>(`/v1/topics/${id}`);
}

