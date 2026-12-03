import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { readEnvelope, updatePrefs } from './prefs';
import { initPrefsSync, resetPrefsSync, syncsToAccount } from './prefs-sync';

let store: Map<string, string>;

function signIn(envelope: unknown = { v: 2, at: 0 }) {
  document.documentElement.setAttribute('data-account-prefs', JSON.stringify(envelope));
}

function sentBodies(fetchMock: ReturnType<typeof vi.fn>): unknown[] {
  return fetchMock.mock.calls.map(([, init]) => JSON.parse((init as RequestInit).body as string));
}

beforeAll(() => {
  initPrefsSync();
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-02T12:00:00Z'));
  store = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  document.documentElement.removeAttribute('data-account-prefs');
  resetPrefsSync();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('sending a change', () => {
  it('sends nothing for a signed-out reader', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    expect(syncsToAccount()).toBe(false);
    updatePrefs({ view: 'cards' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the stored envelope to the account after a pause', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    signIn();
    updatePrefs({ view: 'cards' });
    expect(fetchMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/me');
    expect(init.method).toBe('PATCH');
    expect(sentBodies(fetchMock)[0]).toEqual({ prefs: readEnvelope() });
  });

  it('folds a run of presses into one request carrying the last state', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    signIn();
    updatePrefs({ view: 'cards' });
    await vi.advanceTimersByTimeAsync(300);
    updatePrefs({ width: 'focused' });
    await vi.advanceTimersByTimeAsync(300);
    updatePrefs({ view: 'table' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentBodies(fetchMock)[0]).toMatchObject({ prefs: { view: 'table', width: 'focused' } });
  });

  it('sends a reset to defaults too', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    signIn({ v: 2, at: 5, view: 'cards' });
    updatePrefs({ view: null });
    await vi.advanceTimersByTimeAsync(1000);
    const body = sentBodies(fetchMock)[0] as { prefs: Record<string, unknown> };
    expect(Object.keys(body.prefs).sort()).toEqual(['at', 'v']);
  });
});

describe('reconciling on a page load', () => {
  it('sends a local envelope that is newer than the page copy', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    store.set('rs-prefs', JSON.stringify({ v: 2, at: 9000, view: 'table' }));
    signIn({ v: 2, at: 4000, view: 'cards' });
    document.dispatchEvent(new Event('astro:page-load'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(sentBodies(fetchMock)).toEqual([{ prefs: { v: 2, at: 9000, view: 'table' } }]);
  });

  it('sends nothing when the account copy is as new, or the local one has no stamp', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    store.set('rs-prefs', JSON.stringify({ v: 2, at: 4000, view: 'table' }));
    signIn({ v: 2, at: 4000, view: 'table' });
    document.dispatchEvent(new Event('astro:page-load'));
    await vi.advanceTimersByTimeAsync(1000);
    store.set('rs-prefs', JSON.stringify({ v: 1, accent: 'plum' }));
    signIn();
    document.dispatchEvent(new Event('astro:page-load'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not resend what the server already took when a held page shows an old copy', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    signIn();
    updatePrefs({ view: 'cards' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // The next page came from the browser cache and still carries the stamp-zero copy.
    document.dispatchEvent(new Event('astro:page-load'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries on the next load after a failed send', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    signIn();
    updatePrefs({ view: 'cards' });
    await vi.advanceTimersByTimeAsync(1000);
    document.dispatchEvent(new Event('astro:page-load'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
