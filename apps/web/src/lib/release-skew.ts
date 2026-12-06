// What the footer and the about page say about a build: its stamp, and whether the API is
// behind the site. Kept apart from lib/releases.ts because the rail loads that one with
// the page, and none of this is needed until the footer wakes up.

import { compareVersions, parseVersion } from './releases';

/**
 * Whether the API is older than this build of the site needs. An API that reports nothing
 * readable is not called old: the footer would be accusing a backend it simply could not
 * hear from, and the status line already covers that.
 */
export function apiTooOld(apiVersion: string | null | undefined, needed: string): boolean {
  return parseVersion(apiVersion) !== null && compareVersions(apiVersion as string, needed) < 0;
}

export function skewMessage(apiVersion: string, needed: string): string {
  return (
    `The API is on ${apiVersion} and this page needs ${needed}. ` +
    'Some features may be unavailable until the backend finishes deploying.'
  );
}

/** A commit as the seven characters people quote, or '' when there is none. */
export function shortSha(sha: string | null | undefined): string {
  const clean = (sha ?? '').trim();
  return /^[0-9a-f]{7,40}$/i.test(clean) ? clean.slice(0, 7) : '';
}

/** "1.0.0 (a1b2c3d)", or the bare version when the build carries no commit. */
export function versionStamp(version: string, sha: string | null | undefined): string {
  const short = shortSha(sha);
  return short ? `${version} (${short})` : version;
}
