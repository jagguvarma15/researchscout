// What a render spent talking to the API, reported back as a Server-Timing header so the
// cost is visible in the browser's network panel and countable by scripts/perf-smoke.mjs.
//
// The middleware opens one scope per request; every API read made while that request renders
// (page frontmatter, the layout, any component) lands in it, because AsyncLocalStorage
// follows the async chain rather than needing the list passed down by hand. Outside a scope
// - a unit test, a script - recording is a no-op.
//
// Server-only: this module imports node:async_hooks and must never reach a client bundle.

import { AsyncLocalStorage } from 'node:async_hooks';

export interface ApiMark {
  /** The API path without its query string: search terms and filters stay out of headers. */
  path: string;
  /** Milliseconds from the start of the scope to the start of the call. */
  start: number;
  /** How long the call took. */
  duration: number;
  /** True when the answer came from the in-process catalog cache instead of the network. */
  cached: boolean;
}

interface Scope {
  origin: number;
  marks: ApiMark[];
}

const storage = new AsyncLocalStorage<Scope>();

/** Run `work` with a fresh scope; the returned marks are everything recorded inside it. */
export async function withServerTiming<T>(
  work: () => Promise<T>,
): Promise<{ result: T; marks: ApiMark[]; total: number }> {
  const scope: Scope = { origin: performance.now(), marks: [] };
  const result = await storage.run(scope, work);
  return { result, marks: scope.marks, total: performance.now() - scope.origin };
}

/** Note one API call. `startedAt` is a performance.now() reading taken before the call. */
export function recordApiCall(path: string, startedAt: number, cached = false): void {
  const scope = storage.getStore();
  if (!scope) return;
  const bare = path.split('?')[0] ?? path;
  scope.marks.push({
    path: bare,
    start: startedAt - scope.origin,
    duration: performance.now() - startedAt,
    cached,
  });
}

/**
 * How many sequential rounds the calls took: overlapping calls are one round, and a call
 * that starts only after everything before it has finished opens the next. Four reads fired
 * together are one round; four fired one after another are four - which is the number that
 * says how many network latencies the reader waited through. Cached reads cost no hop and
 * are left out.
 */
export function countRounds(marks: readonly ApiMark[]): number {
  const live = marks.filter((mark) => !mark.cached).sort((a, b) => a.start - b.start);
  let rounds = 0;
  let frontier = -Infinity;
  for (const mark of live) {
    if (mark.start >= frontier) rounds += 1;
    frontier = Math.max(frontier, mark.start + mark.duration);
  }
  return rounds;
}

/** The header value: one `api` entry per call, then the round count and the render total. */
export function serverTimingHeader(marks: readonly ApiMark[], total: number): string {
  const entries = marks.map((mark) => {
    // A path is ASCII by construction, but quotes and backslashes would break the
    // quoted-string, so anything outside the safe set is dropped rather than escaped.
    const label = mark.path.replace(/[^A-Za-z0-9/_:.\-]/g, '');
    return `${mark.cached ? 'cache' : 'api'};desc="${label}";dur=${mark.duration.toFixed(1)}`;
  });
  entries.push(`rounds;desc="${countRounds(marks)}"`);
  entries.push(`total;dur=${total.toFixed(1)}`);
  return entries.join(', ');
}
