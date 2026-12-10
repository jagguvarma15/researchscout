// Cache rules for the static files Vercel serves, put where they take effect.
//
// The Vercel adapter writes a rule that marks everything under /_astro/ immutable for a
// year - right for files whose names carry a hash of their contents - but it writes it
// after the `filesystem` step of the route list. Static files are served by that step, so
// the rule was never reached and every script, stylesheet and font went out as
// `max-age=0, must-revalidate`: a browser asked the server about each of them again on
// every page. Rules that add headers and say `continue` have to come before it.
//
// astro.config.mjs runs this over .vercel/output/config.json once the adapter has written
// it. Pure, so the order is pinned by a test instead of by reading a deployment's headers.
//
// Plain JavaScript, not TypeScript: astro.config.mjs imports it.

const YEAR = 'public, max-age=31536000, immutable';
// The icons and the manifest keep their names from one release to the next, so they get a
// day, not a year. sw.js is not here on purpose: a service worker must be checked for a
// new version on every visit.
const DAY = 'public, max-age=86400';
const PUBLIC_FILES =
  '^/(favicon\\.svg|favicon\\.ico|apple-touch-icon\\.png|icon-[^/]+\\.png|manifest\\.webmanifest)$';

/**
 * @typedef {{ src?: string, handle?: string, headers?: Record<string, string>, continue?: boolean, [key: string]: unknown }} Route
 */

/** @param {Route} route */
function setsCacheOnly(route) {
  const names = Object.keys(route.headers ?? {}).map((name) => name.toLowerCase());
  return route.continue === true && names.length === 1 && names[0] === 'cache-control';
}

/**
 * The route list with the cache rules ahead of the step that serves static files.
 * @param {Route[]} routes
 * @param {string} [assets] the directory hashed files are built into
 * @returns {Route[]}
 */
export function withAssetCaching(routes, assets = '_astro') {
  const hashed = `^/${assets}/(.*)$`;
  // Drop the adapter's own copy of the rule, and ours from an earlier run, wherever they sit.
  const rest = routes.filter(
    (route) => !(setsCacheOnly(route) && (route.src === hashed || route.src === PUBLIC_FILES)),
  );
  return [
    { src: hashed, headers: { 'cache-control': YEAR }, continue: true },
    { src: PUBLIC_FILES, headers: { 'cache-control': DAY }, continue: true },
    ...rest,
  ];
}
