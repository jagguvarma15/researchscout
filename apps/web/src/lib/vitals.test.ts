import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  flushTimings,
  OTHER_ROUTE,
  queueTiming,
  resetTimings,
  routeTemplate,
  serverNumbers,
  startPageTimings,
  wholeMs,
  type PageTiming,
} from './vitals';

// The shape the API accepts for a route (researchscout/api/schemas.py: PageTimingIn).
const API_ROUTE = /^\/[a-z:/-]{0,47}$/;

describe('routeTemplate', () => {
  it('keeps a fixed page as it is', () => {
    for (const path of ['/', '/about', '/for-you', '/search', '/digests', '/topics']) {
      expect(routeTemplate(path)).toBe(path);
    }
  });

  it('replaces every variable part with its placeholder', () => {
    expect(routeTemplate('/papers/arxiv:2401.00001')).toBe('/papers/:id');
    expect(routeTemplate('/papers/arxiv:cond-mat/0301001')).toBe('/papers/:id');
    expect(routeTemplate('/digests/2026-w49')).toBe('/digests/:slug');
    expect(routeTemplate('/topics/42')).toBe('/topics/:id');
    expect(routeTemplate('/models/org/some-model')).toBe('/models/:id');
  });

  it('ignores a trailing slash', () => {
    expect(routeTemplate('/about/')).toBe('/about');
    expect(routeTemplate('/topics/42/')).toBe('/topics/:id');
  });

  it('files anything it does not know under one name', () => {
    for (const path of ['/nope', '/api/papers', '/feeds/digests.xml', '/topics/1/2', '']) {
      expect(routeTemplate(path)).toBe(OTHER_ROUTE);
    }
  });

  it('never lets what the reader opened into the answer', () => {
    const secret = 'arxiv:2401.00001';
    for (const path of [`/papers/${secret}`, `/models/${secret}`, `/${secret}`, `/x/${secret}`]) {
      const template = routeTemplate(path);
      expect(template).not.toContain('2401');
      expect(template).toMatch(API_ROUTE);
    }
  });

  it('has a template for every page of the site', () => {
    // A page added later must be given a name here, or its load times vanish into "other".
    const pages = join(process.cwd(), 'src/pages');
    const SKIP = new Set(['api', 'partials', 'feeds']);
    const routes: string[] = [];
    const walk = (dir: string, prefix: string) => {
      for (const name of readdirSync(dir)) {
        if (prefix === '' && SKIP.has(name)) continue;
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full, `${prefix}/${name}`);
        else if (name.endsWith('.astro')) {
          const base = name.slice(0, -'.astro'.length);
          const segment = base === 'index' ? '' : `/${base.replace(/^\[.*\]$/, 'sample-id')}`;
          routes.push(`${prefix}${segment}` || '/');
        }
      }
    };
    walk(pages, '');
    expect(routes.length).toBeGreaterThan(15);
    for (const route of routes) {
      expect(routeTemplate(route), route).not.toBe(OTHER_ROUTE);
      expect(routeTemplate(route), route).toMatch(API_ROUTE);
    }
  });
});

describe('wholeMs', () => {
  it('rounds a real duration', () => {
    expect(wholeMs(123.6)).toBe(124);
  });

  it('drops what is not a duration', () => {
    for (const value of [undefined, null, NaN, Infinity, 0, -5, 600_001]) {
      expect(wholeMs(value)).toBeUndefined();
    }
  });
});

describe('serverNumbers', () => {
  const entry = (name: string, duration = 0, description = '') => ({ name, duration, description });

  it('reads the total, the API share and the rounds from the page header', () => {
    expect(
      serverNumbers([
        entry('api', 81.2, '/v1/papers'),
        entry('rounds', 0, '1'),
        entry('app', 34.4),
        entry('total', 95.2),
      ]),
    ).toEqual({ server_ms: 95, api_ms: 34, api_rounds: 1 });
  });

  it('is empty for a page that sent no header', () => {
    expect(serverNumbers(undefined)).toEqual({});
    expect(serverNumbers([])).toEqual({});
  });

  it('ignores a round count that is not one', () => {
    expect(serverNumbers([entry('rounds', 0, 'many')])).toEqual({});
    expect(serverNumbers([entry('rounds', 0, '0')])).toEqual({ api_rounds: 0 });
  });
});

describe('sending', () => {
  const view: PageTiming = { route: '/', nav: 'hard', device: 'desktop', ttfb_ms: 120 };
  let answers: number[];
  let posts: { url: string; body: { pages: PageTiming[] } }[];
  let beacons: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    resetTimings();
    answers = [];
    posts = [];
    beacons = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        posts.push({ url, body: JSON.parse(String(init.body)) });
        return { status: answers.shift() ?? 202 } as Response;
      }),
    );
    Object.defineProperty(navigator, 'sendBeacon', {
      configurable: true,
      value: (url: string) => {
        beacons.push(url);
        return true;
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('waits a few seconds, then sends what has gathered as one batch', async () => {
    queueTiming(view);
    queueTiming({ ...view, route: '/about', nav: 'soft' });
    expect(posts).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(4000);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.url).toBe('/api/metrics/pages');
    expect(posts[0]?.body.pages.map((page) => page.route)).toEqual(['/', '/about']);
  });

  it('uses a beacon for a page on its way out', () => {
    queueTiming(view);
    flushTimings(true);
    expect(beacons).toEqual(['/api/metrics/pages']);
    expect(posts).toHaveLength(0);
  });

  it('sends nothing when there is nothing', () => {
    flushTimings();
    flushTimings(true);
    expect(posts).toHaveLength(0);
    expect(beacons).toHaveLength(0);
  });

  it.each([404, 401, 422])('stops for the visit once the API answers %i', async (status) => {
    answers = [status];
    queueTiming(view);
    await vi.advanceTimersByTimeAsync(4000);
    expect(posts).toHaveLength(1);

    queueTiming(view);
    flushTimings(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(posts).toHaveLength(1);
    expect(beacons).toHaveLength(0);
    expect(sessionStorage.getItem('rs-vitals-off')).toBe('1');

    // A later full load in the same tab starts from the stored flag, not from scratch.
    resetTimings();
    queueTiming(view);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(posts).toHaveLength(1);
  });

  it('keeps going after a server error or a dropped connection', async () => {
    answers = [503];
    queueTiming(view);
    await vi.advanceTimersByTimeAsync(4000);
    vi.mocked(fetch).mockRejectedValueOnce(new Error('offline'));
    queueTiming(view);
    await vi.advanceTimersByTimeAsync(4000);
    queueTiming(view);
    await vi.advanceTimersByTimeAsync(4000);
    expect(posts).toHaveLength(2);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(3);
    expect(sessionStorage.getItem('rs-vitals-off')).toBeNull();
  });

  it('never sends more than the API takes in one batch', () => {
    for (let index = 0; index < 20; index += 1) queueTiming(view);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body.pages).toHaveLength(20);
  });
});

describe('startPageTimings', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    resetTimings();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ status: 202 }) as Response),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete document.documentElement.dataset.owner;
    delete document.documentElement.dataset.web;
  });

  const sent = () =>
    vi
      .mocked(fetch)
      .mock.calls.flatMap(([, init]) => JSON.parse(String(init?.body)).pages as PageTiming[]);

  it('measures nothing for a signed-out visitor', async () => {
    startPageTimings();
    document.dispatchEvent(new Event('astro:before-preparation'));
    document.dispatchEvent(new Event('astro:page-load'));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('times a move inside the site from the press to the page being shown', async () => {
    document.documentElement.dataset.owner = 'abc123def456';
    document.documentElement.dataset.web = '0.31.0';
    startPageTimings();

    // The page-load that follows a full load is not a move.
    document.dispatchEvent(new Event('astro:page-load'));

    document.dispatchEvent(new Event('astro:before-preparation'));
    await vi.advanceTimersByTimeAsync(180);
    history.replaceState(null, '', '/papers/arxiv:2401.00001?read=1');
    document.dispatchEvent(new Event('astro:page-load'));
    await vi.advanceTimersByTimeAsync(4000);

    const moves = sent().filter((page) => page.nav !== 'hard');
    expect(moves).toHaveLength(1);
    expect(moves[0]).toMatchObject({ route: '/papers/:id', nav: 'soft', web: '0.31.0' });
    expect(moves[0]?.ready_ms).toBeGreaterThanOrEqual(170);
    expect(moves[0]?.ready_ms).toBeLessThan(400);
    expect(JSON.stringify(sent())).not.toContain('2401');
    history.replaceState(null, '', '/');
  });

  it('calls a step back or forward a restore', async () => {
    document.documentElement.dataset.owner = 'abc123def456';
    startPageTimings();
    const back = Object.assign(new Event('astro:before-preparation'), {
      navigationType: 'traverse',
    });
    document.dispatchEvent(back);
    await vi.advanceTimersByTimeAsync(50);
    document.dispatchEvent(new Event('astro:page-load'));
    await vi.advanceTimersByTimeAsync(4000);
    expect(sent().map((page) => page.nav)).toContain('restore');
  });
});
