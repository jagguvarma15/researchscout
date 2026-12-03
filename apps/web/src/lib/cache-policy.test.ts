// @vitest-environment node

import { describe, expect, it } from 'vitest';

import {
  PRIVATE_BRIEF_CACHE,
  PRIVATE_CACHE,
  PUBLIC_CACHE,
  cachePolicy,
  rendersShell,
} from './cache-policy';

const get = (path: string, signedIn: boolean, status = 200) =>
  cachePolicy({ path, method: 'GET', status, signedIn });

describe('cachePolicy, signed out', () => {
  it('lets the edge hold public pages, one copy per visitor', () => {
    for (const path of ['/', '/topics', '/papers/arxiv:2401.00001', '/search', '/welcome']) {
      expect(get(path, false)).toEqual({ cacheControl: PUBLIC_CACHE, varyCookie: true });
    }
  });

  it('keeps the personal paths private even with nobody signed in', () => {
    for (const path of ['/profile', '/saved', '/for-you', '/login', '/callback', '/logout']) {
      expect(get(path, false).cacheControl).toBe(PRIVATE_CACHE);
    }
  });

  it('never lets the proxy be held', () => {
    expect(get('/api/papers', false).cacheControl).toBe(PRIVATE_CACHE);
    expect(get('/api/me', true).cacheControl).toBe(PRIVATE_CACHE);
  });
});

describe('cachePolicy, signed in', () => {
  it('holds catalogue and paper pages briefly so a hover-prefetch is reused by the click', () => {
    for (const path of [
      '/topics',
      '/topics/12',
      '/digests',
      '/digests/2026-w48',
      '/models',
      '/models/some-model',
      '/benchmarks',
      '/trends',
      '/about',
      '/papers/arxiv:2401.00001',
      '/papers/doi:10.1145/3576915',
    ]) {
      expect(get(path, true)).toEqual({ cacheControl: PRIVATE_BRIEF_CACHE, varyCookie: true });
    }
  });

  it('holds a preview fragment the same way, and never a missing one', () => {
    expect(get('/partials/paper/arxiv:2401.00001', true)).toEqual({
      cacheControl: PRIVATE_BRIEF_CACHE,
      varyCookie: true,
    });
    expect(get('/partials/paper/arxiv:0000.00000', true, 404).cacheControl).toBe(PRIVATE_CACHE);
  });

  it('keeps the feed and search uncached: dismissals and filters make a held copy wrong', () => {
    expect(get('/', true).cacheControl).toBe(PRIVATE_CACHE);
    expect(get('/search', true).cacheControl).toBe(PRIVATE_CACHE);
  });

  it('keeps the personal pages uncached', () => {
    for (const path of ['/profile', '/saved', '/for-you']) {
      expect(get(path, true).cacheControl).toBe(PRIVATE_CACHE);
    }
  });

  it('matches whole path segments, not prefixes of longer names', () => {
    expect(get('/topics-archive', true).cacheControl).toBe(PRIVATE_CACHE);
    expect(get('/aboutus', true).cacheControl).toBe(PRIVATE_CACHE);
  });

  it('does not hold an error page or a missing paper', () => {
    expect(get('/papers/arxiv:nope', true, 404).cacheControl).toBe(PRIVATE_CACHE);
    expect(get('/topics', true, 500).cacheControl).toBe(PRIVATE_CACHE);
  });

  it('does not hold the answer to anything but a GET', () => {
    expect(
      cachePolicy({ path: '/topics', method: 'POST', status: 200, signedIn: true }).cacheControl,
    ).toBe(PRIVATE_CACHE);
  });
});

describe('rendersShell', () => {
  it('is true for pages', () => {
    for (const path of ['/', '/topics', '/papers/arxiv:1', '/profile', '/welcome', '/about']) {
      expect(rendersShell(path, 'GET')).toBe(true);
    }
  });

  it('is false for the proxy, the auth endpoints, the feed XML and build assets', () => {
    for (const path of [
      '/api/papers',
      '/api/chat',
      '/feeds/digests.xml',
      '/login',
      '/callback',
      '/logout',
      '/entry',
      '/_astro/Base.css',
      '/_image',
      // A fragment has no layout around it, so the account read would be wasted.
      '/partials/paper/arxiv:2401.00001',
    ]) {
      expect(rendersShell(path, 'GET')).toBe(false);
    }
  });

  it('is false for anything that is not a read', () => {
    expect(rendersShell('/', 'POST')).toBe(false);
    expect(rendersShell('/', 'HEAD')).toBe(true);
  });
});
