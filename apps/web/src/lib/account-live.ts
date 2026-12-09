// What the reader just changed about their own account, for the parts of the page that
// were rendered before they changed it.
//
// The header's picture and the profile's identity band come from the server render. When
// the avatar picker, the name field or the interests list saves, those would keep showing
// the old answer until the next navigation. A save announces itself here instead, and
// anything showing the account listens. The state is kept as well as dispatched because
// the header menu wakes when the browser is idle: a choice made before it woke would
// otherwise be an event nobody heard.
//
// It lasts for one page view. The next navigation renders from the account again, which is
// the truth (another tab may have changed it since), so the kept state is dropped there.

export interface AccountChange {
  /** The chosen avatar slug; null for "initials". Absent when the avatar did not change. */
  avatar?: string | null;
  /** The display name as saved. Absent when the name did not change. */
  name?: string;
  /** How many interests the account now lists. Absent when the list did not change. */
  interests?: number;
}

export const ACCOUNT_EVENT = 'rs:accountchange';

let latest: AccountChange = {};
let listening = false;

function listenForNavigation(): void {
  if (listening || typeof document === 'undefined') return;
  listening = true;
  document.addEventListener('astro:after-swap', () => {
    latest = {};
  });
}

/** Everything announced during this page view; empty when nothing was. */
export function latestAccountChange(): AccountChange {
  return latest;
}

/** Record a saved change and tell whoever is showing the account. */
export function announceAccountChange(change: AccountChange): void {
  listenForNavigation();
  latest = { ...latest, ...change };
  document.dispatchEvent(new CustomEvent<AccountChange>(ACCOUNT_EVENT, { detail: latest }));
}

/**
 * Hear every change from now on, and the ones already made on this page straight away.
 * Returns the way to stop listening.
 */
export function onAccountChange(listener: (change: AccountChange) => void): () => void {
  listenForNavigation();
  const handle = (event: Event) => listener((event as CustomEvent<AccountChange>).detail);
  document.addEventListener(ACCOUNT_EVENT, handle);
  if (Object.keys(latest).length > 0) listener(latest);
  return () => document.removeEventListener(ACCOUNT_EVENT, handle);
}

/** For tests: forget everything, as a navigation would. */
export function resetAccountChanges(): void {
  latest = {};
}
