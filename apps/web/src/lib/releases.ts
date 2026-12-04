// Versions, compared and remembered. The pure half of the release machinery: nothing here
// imports the release list, so the rail and the footer - which ship on every page - can use
// it without carrying the whole changelog in their bundles. Callers pass the versions in.

/** Where the newest release a reader has opened the changelog at is kept. */
export const SEEN_KEY = 'rs-seen-release';

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

/** MAJOR.MINOR.PATCH as numbers, or null for anything else. */
export function parseVersion(raw: string | null | undefined): [number, number, number] | null {
  const match = VERSION.exec((raw ?? '').trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** Negative when a is older than b, zero when equal, positive when newer. */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return 0;
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

/**
 * The releases a reader has not seen, given the one they last opened the changelog at.
 *
 * Someone with nothing stored has not seen the newest and is told about that one alone -
 * marking two dozen releases "New" on a first visit would mean nothing. A stored value
 * that is not a version is treated the same way, and so is one newer than every release
 * there is: a number that was withdrawn (0.22.0 was first published as 1.0.0) would
 * otherwise read as "seen everything" for as long as the real numbers stayed below it.
 */
export function newSince(seen: string | null, versions: string[]): string[] {
  if (versions.length === 0) return [];
  if (!hasSeen(seen, versions[0])) return [versions[0]];
  return versions.filter((version) => compareVersions(version, seen as string) > 0);
}

/**
 * Whether the stored value is a version this reader can really have opened the changelog
 * at: a version, and not one beyond the newest release.
 */
export function hasSeen(seen: string | null, newest: string): boolean {
  return parseVersion(seen) !== null && compareVersions(seen as string, newest) <= 0;
}

/** Whether the newest release is one this reader has not opened the changelog at. */
export function isUnseen(seen: string | null, newest: string): boolean {
  if (!parseVersion(newest)) return false;
  return !hasSeen(seen, newest) || compareVersions(newest, seen as string) > 0;
}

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

export function readSeen(): string | null {
  try {
    return localStorage.getItem(SEEN_KEY);
  } catch {
    return null;
  }
}

export function markSeen(version: string): void {
  try {
    localStorage.setItem(SEEN_KEY, version);
  } catch {
    // Private mode or a full quota: the dot comes back next visit, which is harmless.
  }
}
