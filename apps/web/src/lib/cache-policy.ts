// Which cache-control a response gets, and which requests render the site shell. Pure, so
// the rules can be pinned by tests; src/middleware.ts applies them.

// Pages that are the same for everyone can sit in a CDN cache; anything shaped by who you
// are must not. The stale window is what keeps the site readable while the backend is asleep.
export const PUBLIC_CACHE = 'public, s-maxage=300, stale-while-revalidate=86400';
export const PRIVATE_CACHE = 'private, no-store';
// A signed-in reader's catalogue pages, held by their own browser for a few seconds. The
// client router prefetches a link on hover and fetches it again on click; under no-store the
// first render was thrown away and the page was built twice for every navigation. Fifteen
// seconds is long enough for the click to reuse the hover, and short enough that what is
// personal on these pages cannot read as stale for longer than it takes to notice: the name
// and avatar in the header, and the save buttons on a paper or a digest issue. The buttons
// have a second guard - lib/save-controller.ts repaints any button whose paper was toggled
// in the last thirty seconds, so a held copy never shows a fresh save as unsaved.
export const PRIVATE_BRIEF_CACHE = 'private, max-age=15';

const PERSONAL_PATHS = ['/profile', '/saved', '/for-you', '/login', '/callback', '/logout'];

// The public catalogue: the same content for every reader apart from the shell around it.
// The feed and search are deliberately absent - the feed applies the reader's dismissals,
// and both change with every filter, so a held copy would be wrong more often than useful.
// /partials holds the preview pane's fragments: one paper each, the same for every reader.
const CATALOGUE_PATHS = [
  '/topics',
  '/digests',
  '/models',
  '/benchmarks',
  '/trends',
  '/about',
  '/papers',
  '/partials',
];

function under(path: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

export interface CachePolicy {
  cacheControl: string;
  /** True when the copy must be keyed on the cookie: one per visitor, never crossed. */
  varyCookie: boolean;
}

export function cachePolicy(request: {
  path: string;
  method: string;
  status: number;
  signedIn: boolean;
}): CachePolicy {
  const { path, method, status, signedIn } = request;
  // The proxy carries account data and mutations either way; never let anything hold it.
  if (path.startsWith('/api/')) return { cacheControl: PRIVATE_CACHE, varyCookie: false };
  // Prefix match as before, not a segment match: /login-anything stays private too.
  if (PERSONAL_PATHS.some((prefix) => path.startsWith(prefix))) {
    return { cacheControl: PRIVATE_CACHE, varyCookie: false };
  }
  if (!signedIn) return { cacheControl: PUBLIC_CACHE, varyCookie: true };
  // Only a successful read of a catalogue page is worth holding; an error page, a redirect
  // or the answer to a POST must be asked for again.
  const reusable = method === 'GET' && status === 200 && under(path, CATALOGUE_PATHS);
  return reusable
    ? { cacheControl: PRIVATE_BRIEF_CACHE, varyCookie: true }
    : { cacheControl: PRIVATE_CACHE, varyCookie: false };
}

// Requests that render a page inside the site layout, which is what needs the account.
// Everything else - the API proxy, the auth endpoints, the feed XML - never reads it, and
// starting the fetch there would add an API call to every save, beacon and chat stream.
// A fragment has no layout around it, so nothing in it reads the account either.
const SHELL_LESS_PREFIXES = ['/api/', '/feeds/', '/partials/', '/_'];
const SHELL_LESS_PATHS = ['/login', '/callback', '/logout', '/entry'];

export function rendersShell(path: string, method: string): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  if (SHELL_LESS_PATHS.includes(path)) return false;
  return !SHELL_LESS_PREFIXES.some((prefix) => path.startsWith(prefix));
}
