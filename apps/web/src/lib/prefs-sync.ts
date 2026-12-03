// Keeps a signed-in account's copy of the preference envelope in step with this browser's.
//
// The two directions are separate on purpose. Down - account to browser - is the pre-paint
// script's job (lib/theme-script.js): a signed-in page carries the account's copy on
// <html data-account-prefs>, and the script adopts it before the first frame when it is the
// newer one. Up - browser to account - is this module: a change made here is sent after a
// short pause, and a local envelope that is newer than the page's copy is sent on load,
// which covers the first sync and a send that failed.
//
// "Newer" is always the envelope's own `at` stamp, compared the same way on the server, so
// two devices cannot overwrite each other out of order. The theme and the feed defaults are
// not part of the envelope and stay with the device.

import { PREFS_EVENT, parseEnvelope, readEnvelope } from './prefs';

const ACCOUNT_ATTR = 'data-account-prefs';
// Long enough to fold a run of presses in the settings drawer into one request.
const DEBOUNCE_MS = 800;

let started = false;
let timer: ReturnType<typeof setTimeout> | undefined;
// The stamp of the last envelope the server took, so a page still showing an older account
// copy (a browser-cached render) does not make this send the same thing again.
let lastSent = 0;

/** The account copy's stamp from the page, or null when the page has none: signed out. */
function accountStamp(): number | null {
  const raw = document.documentElement.getAttribute(ACCOUNT_ATTR);
  if (raw === null) return null;
  try {
    return parseEnvelope(JSON.parse(raw))?.at ?? 0;
  } catch {
    return 0;
  }
}

/** True when this page belongs to a signed-in account that keeps a copy. */
export function syncsToAccount(): boolean {
  return document.documentElement.hasAttribute(ACCOUNT_ATTR);
}

async function push(): Promise<void> {
  const envelope = readEnvelope();
  // A version 1 envelope has no stamp; it is sent once the reader next changes something.
  if (envelope.at === 0 || envelope.at <= lastSent) return;
  try {
    const response = await fetch('/api/me', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prefs: envelope }),
      // A change made on the way out of the page still arrives.
      keepalive: true,
    });
    if (response.ok) lastSent = Math.max(lastSent, envelope.at);
  } catch {
    // Offline or the API is down: the next page load sees local is still newer and retries.
  }
}

function schedule(): void {
  if (!syncsToAccount()) return;
  clearTimeout(timer);
  timer = setTimeout(() => void push(), DEBOUNCE_MS);
}

function reconcile(): void {
  const stamp = accountStamp();
  if (stamp === null) return;
  const local = readEnvelope();
  if (local.at > stamp && local.at > lastSent) schedule();
}

/** Start syncing. Safe to call more than once; only the first call does anything. */
export function initPrefsSync(): void {
  if (started) return;
  started = true;
  document.addEventListener(PREFS_EVENT, schedule);
  document.addEventListener('astro:page-load', reconcile);
}

/** Forget what was sent and cancel anything pending. For tests, which share one document. */
export function resetPrefsSync(): void {
  clearTimeout(timer);
  timer = undefined;
  lastSent = 0;
}
