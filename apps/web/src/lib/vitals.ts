// How long pages take to load, measured in the reader's own browser and sent to the API's
// page_metrics log. The About page shows the result; it is how "the site feels slow" turns
// into a route and a number.
//
// What is sent, and only for a signed-in reader: the route's template (/papers/:id - never
// an id, a search or any other part of the address), whether it was a full load or a move
// inside the site, phone or desktop, the site's version, and milliseconds. Nothing about
// what was read.
//
// Not part of any page's startup. Base.astro fetches this module when the browser goes
// idle; everything a full load needs is still there to read then (navigation timing, paint
// entries, the buffered largest-paint entries). The record is sent once the page has
// settled, on its way to the next page, or when the tab is hidden - whichever comes first.

export type NavKind = 'hard' | 'soft' | 'restore';

export interface PageTiming {
  route: string;
  nav: NavKind;
  device: 'phone' | 'desktop';
  web?: string;
  ttfb_ms?: number;
  fcp_ms?: number;
  lcp_ms?: number;
  /** A full load: until the document was parsed. A move inside the site: press to shown. */
  ready_ms?: number;
  server_ms?: number;
  api_ms?: number;
  api_rounds?: number;
}

const FIXED_ROUTES = new Set([
  '/',
  '/about',
  '/benchmarks',
  '/changelog',
  '/digests',
  '/for-you',
  '/models',
  '/privacy',
  '/profile',
  '/saved',
  '/search',
  '/terms',
  '/topics',
  '/trends',
  '/welcome',
]);

const ROUTE_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/^\/papers\/.+/, '/papers/:id'],
  [/^\/digests\/[^/]+$/, '/digests/:slug'],
  [/^\/topics\/[^/]+$/, '/topics/:id'],
  [/^\/models\/.+/, '/models/:id'],
];

/** The catch-all for an address that is no page of the site (a 404, a route added later). */
export const OTHER_ROUTE = '/other';

/**
 * The route a path belongs to, with every variable part replaced by its placeholder. The
 * answer is always one of a fixed set of strings, so nothing a reader typed or opened can
 * travel in it - the API refuses anything that is not this shape as well.
 */
export function routeTemplate(pathname: string): string {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (FIXED_ROUTES.has(path)) return path;
  for (const [pattern, template] of ROUTE_PATTERNS) {
    if (pattern.test(path)) return template;
  }
  return OTHER_ROUTE;
}

// Ten minutes: past that it is a sleeping laptop or a broken clock, not a slow page.
const MAX_MS = 600_000;

/** A duration as a whole number of milliseconds, or nothing when it is not a real one. */
export function wholeMs(value: number | null | undefined): number | undefined {
  if (value === null || value === undefined || !Number.isFinite(value)) return undefined;
  if (value <= 0 || value > MAX_MS) return undefined;
  return Math.round(value);
}

interface TimingEntry {
  name: string;
  duration: number;
  description: string;
}

/**
 * What the page's own Server-Timing header says about its render (see lib/server-timing.ts):
 * the total, the API's own share, and how many rounds of reads it took.
 */
export function serverNumbers(
  entries: readonly TimingEntry[] | undefined,
): Pick<PageTiming, 'server_ms' | 'api_ms' | 'api_rounds'> {
  const numbers: Pick<PageTiming, 'server_ms' | 'api_ms' | 'api_rounds'> = {};
  for (const entry of entries ?? []) {
    if (entry.name === 'total') {
      const total = wholeMs(entry.duration);
      if (total !== undefined) numbers.server_ms = total;
    } else if (entry.name === 'app') {
      const app = wholeMs(entry.duration);
      if (app !== undefined) numbers.api_ms = app;
    } else if (entry.name === 'rounds') {
      const rounds = Number(entry.description);
      if (Number.isInteger(rounds) && rounds >= 0 && rounds <= 100) numbers.api_rounds = rounds;
    }
  }
  return numbers;
}

// --- Sending ---

const ENDPOINT = '/api/metrics/pages';
// Set for the rest of the visit once the API has refused a batch: an API that predates the
// log or has it switched off answers 404, a signed-out session 401. Asking again on every
// page would be noise in its log and ours.
const OFF_KEY = 'rs-vitals-off';
const SEND_AFTER_MS = 4000;
// The API takes at most this many views in one batch.
const BATCH_MAX = 20;

const queue: PageTiming[] = [];
let sendTimer: ReturnType<typeof setTimeout> | null = null;
let off = false;

function switchedOff(): boolean {
  if (off) return true;
  try {
    off = sessionStorage.getItem(OFF_KEY) === '1';
  } catch {
    // Storage is unavailable (a private window): the in-memory flag still holds.
  }
  return off;
}

function switchOff(): void {
  off = true;
  queue.length = 0;
  try {
    sessionStorage.setItem(OFF_KEY, '1');
  } catch {
    // As above.
  }
}

/**
 * Send what is queued. `leaving` is for a page on its way out, where only a beacon is
 * sure to be delivered; otherwise an ordinary request is used, because its answer is the
 * only way to learn that the API does not want these.
 */
export function flushTimings(leaving = false): void {
  if (sendTimer !== null) {
    clearTimeout(sendTimer);
    sendTimer = null;
  }
  if (queue.length === 0 || switchedOff()) return;
  const body = JSON.stringify({ pages: queue.splice(0, BATCH_MAX) });
  if (leaving && typeof navigator.sendBeacon === 'function') {
    navigator.sendBeacon(ENDPOINT, new Blob([body], { type: 'application/json' }));
    return;
  }
  void fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
    keepalive: true,
  })
    .then((response) => {
      if (response.status >= 400 && response.status < 500) switchOff();
    })
    .catch(() => undefined);
}

export function queueTiming(timing: PageTiming): void {
  if (switchedOff()) return;
  queue.push(timing);
  if (queue.length >= BATCH_MAX) flushTimings();
  else if (sendTimer === null) sendTimer = setTimeout(() => flushTimings(), SEND_AFTER_MS);
}

/** Forget everything, for tests. */
export function resetTimings(): void {
  if (sendTimer !== null) clearTimeout(sendTimer);
  sendTimer = null;
  queue.length = 0;
  off = false;
  started = false;
}

// --- Measuring ---

// A full load is given this long after the module arrives for its largest paint to settle.
const SETTLE_MS = 8000;

let started = false;

function device(): 'phone' | 'desktop' {
  return window.matchMedia?.('(max-width: 40rem)').matches ? 'phone' : 'desktop';
}

function webVersion(): string | undefined {
  const version = document.documentElement.dataset.web ?? '';
  return /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(version) ? version : undefined;
}

function withoutEmpty(timing: PageTiming): PageTiming {
  return Object.fromEntries(
    Object.entries(timing).filter(([, value]) => value !== undefined),
  ) as unknown as PageTiming;
}

// The full load that brought the reader here. Returns the function that closes the
// measurement and queues it; calling it twice queues once.
function measureLoad(): () => void {
  const nav = performance.getEntriesByType('navigation')[0] as
    | PerformanceNavigationTiming
    | undefined;
  if (!nav) return () => undefined;

  // A tab opened in the background paints when it is brought forward, which says nothing
  // about how fast the page was. Its first byte and its server numbers are still real.
  let background = document.visibilityState === 'hidden';
  const onHidden = () => {
    if (document.visibilityState === 'hidden') background = true;
  };
  document.addEventListener('visibilitychange', onHidden);

  let largest: number | undefined;
  let observer: PerformanceObserver | undefined;
  const read = (entries: PerformanceEntryList) => {
    const last = entries[entries.length - 1];
    if (last) largest = last.startTime;
  };
  try {
    observer = new PerformanceObserver((list) => read(list.getEntries()));
    observer.observe({ type: 'largest-contentful-paint', buffered: true });
  } catch {
    // No such entry type in this browser: the record goes without it.
  }

  let route = OTHER_ROUTE;
  try {
    route = routeTemplate(new URL(nav.name).pathname);
  } catch {
    route = routeTemplate(location.pathname);
  }

  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    if (observer) {
      read(observer.takeRecords());
      observer.disconnect();
    }
    document.removeEventListener('visibilitychange', onHidden);
    const visible = !background;
    const paint = performance.getEntriesByName('first-contentful-paint')[0];
    queueTiming(
      withoutEmpty({
        route,
        nav: nav.type === 'back_forward' ? 'restore' : 'hard',
        device: device(),
        web: webVersion(),
        ttfb_ms: wholeMs(nav.responseStart),
        fcp_ms: visible ? wholeMs(paint?.startTime) : undefined,
        lcp_ms: visible ? wholeMs(largest) : undefined,
        ready_ms: visible ? wholeMs(nav.domContentLoadedEventEnd) : undefined,
        ...serverNumbers(nav.serverTiming),
      }),
    );
  };
}

// The request the router made for the page now showing, if the browser still has it and it
// went to the server. A page shown from the browser's own short-lived copy carries the
// header of the render that made the copy; reporting that again would count one render's
// server time once for every time the copy was reused.
function pageRequest(href: string): PerformanceResourceTiming | undefined {
  const entries = performance.getEntriesByName(href, 'resource') as PerformanceResourceTiming[];
  const last = entries[entries.length - 1];
  return last && last.transferSize > 0 ? last : undefined;
}

/**
 * Start measuring: the load that brought the reader here, then every move inside the site.
 * Does nothing for a signed-out visitor, or once the API has refused a batch this visit.
 */
export function startPageTimings(): void {
  if (started) return;
  started = true;
  if (!document.documentElement.dataset.owner || switchedOff()) return;

  const closeLoad = measureLoad();
  const settle = setTimeout(closeLoad, SETTLE_MS);

  let leftAt: number | null = null;
  let kind: NavKind = 'soft';
  document.addEventListener('astro:before-preparation', (event) => {
    clearTimeout(settle);
    closeLoad();
    leftAt = performance.now();
    const type = (event as Event & { navigationType?: string }).navigationType;
    kind = type === 'traverse' ? 'restore' : 'soft';
  });
  document.addEventListener('astro:page-load', () => {
    if (leftAt === null) return;
    const elapsed = performance.now() - leftAt;
    leftAt = null;
    queueTiming(
      withoutEmpty({
        route: routeTemplate(location.pathname),
        nav: kind,
        device: device(),
        web: webVersion(),
        ready_ms: wholeMs(elapsed),
        ...serverNumbers(pageRequest(location.href)?.serverTiming),
      }),
    );
  });

  const leave = () => {
    clearTimeout(settle);
    closeLoad();
    flushTimings(true);
  };
  addEventListener('pagehide', leave);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') leave();
  });
}
