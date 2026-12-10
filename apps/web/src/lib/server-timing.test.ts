// @vitest-environment node

import { describe, expect, it } from 'vitest';

import {
  appDuration,
  appTime,
  countRounds,
  recordApiCall,
  serverTimingHeader,
  withServerTiming,
  type ApiMark,
} from './server-timing';

const mark = (start: number, duration: number, cached = false): ApiMark => ({
  path: '/v1/papers',
  start,
  duration,
  cached,
});

describe('countRounds', () => {
  it('counts nothing as zero rounds', () => {
    expect(countRounds([])).toBe(0);
  });

  it('reads overlapping calls as one round', () => {
    expect(countRounds([mark(0, 80), mark(1, 85), mark(2, 79)])).toBe(1);
  });

  it('reads calls that wait on each other as one round apiece', () => {
    expect(countRounds([mark(0, 80), mark(81, 80), mark(162, 80), mark(243, 80)])).toBe(4);
  });

  it('keeps a long call and a short one inside it in the same round', () => {
    expect(countRounds([mark(0, 200), mark(10, 20), mark(50, 20)])).toBe(1);
  });

  it('does not depend on the order the marks were recorded in', () => {
    expect(countRounds([mark(100, 50), mark(0, 50)])).toBe(2);
  });

  it('leaves cached reads out, since they cost no hop', () => {
    expect(countRounds([mark(0, 80), mark(90, 0.1, true)])).toBe(1);
    expect(countRounds([mark(0, 0.1, true)])).toBe(0);
  });
});

describe('serverTimingHeader', () => {
  it('lists each call, then the rounds and the total', () => {
    const header = serverTimingHeader([mark(0, 80.04), mark(1, 12.5)], 95.26);
    expect(header).toBe(
      'api;desc="/v1/papers";dur=80.0, api;desc="/v1/papers";dur=12.5, rounds;desc="1", total;dur=95.3',
    );
  });

  it('names cached reads differently', () => {
    expect(serverTimingHeader([mark(0, 0.2, true)], 3)).toContain('cache;desc="/v1/papers"');
  });

  it('strips characters that would break the quoted description', () => {
    const header = serverTimingHeader(
      [{ path: '/v1/papers/a"b\\c d', start: 0, duration: 1, cached: false }],
      1,
    );
    expect(header).toContain('desc="/v1/papers/abcd"');
  });
});

describe('withServerTiming', () => {
  it('collects calls recorded inside the scope, without their query strings', async () => {
    const { result, marks, total } = await withServerTiming(async () => {
      const startedAt = performance.now();
      await new Promise((resolve) => setTimeout(resolve, 5));
      recordApiCall('/v1/papers?q=private+search', startedAt);
      return 'rendered';
    });
    expect(result).toBe('rendered');
    expect(marks).toHaveLength(1);
    expect(marks[0]?.path).toBe('/v1/papers');
    expect(marks[0]?.duration).toBeGreaterThan(0);
    expect(total).toBeGreaterThanOrEqual(marks[0]?.duration ?? 0);
  });

  it('follows the async chain into nested awaits', async () => {
    const read = async (path: string) => {
      const startedAt = performance.now();
      await Promise.resolve();
      recordApiCall(path, startedAt);
    };
    const { marks } = await withServerTiming(async () => {
      await Promise.all([read('/v1/a'), read('/v1/b')]);
    });
    expect(marks.map((entry) => entry.path).sort()).toEqual(['/v1/a', '/v1/b']);
  });

  it('keeps concurrent scopes apart', async () => {
    const run = (path: string) =>
      withServerTiming(async () => {
        await new Promise((resolve) => setTimeout(resolve, 2));
        recordApiCall(path, performance.now());
      });
    const [first, second] = await Promise.all([run('/v1/one'), run('/v1/two')]);
    expect(first.marks.map((entry) => entry.path)).toEqual(['/v1/one']);
    expect(second.marks.map((entry) => entry.path)).toEqual(['/v1/two']);
  });

  it('is a no-op outside any scope', () => {
    expect(() => recordApiCall('/v1/papers', performance.now())).not.toThrow();
  });
});

describe('the API share of a render', () => {
  const timed = (start: number, duration: number, app?: number): ApiMark => ({
    ...mark(start, duration),
    ...(app === undefined ? {} : { app }),
  });

  it('reads the app duration out of an API response header', () => {
    expect(appDuration('app;dur=12.5')).toBe(12.5);
    expect(appDuration('db;dur=3, app;dur=40.0')).toBe(40);
    expect(appDuration('app;desc="x";dur=7')).toBe(7);
  });

  it('reads nothing from a header without one', () => {
    for (const header of [null, undefined, '', 'total;dur=5', 'app', 'app;dur=abc', 'app;dur=-1']) {
      expect(appDuration(header)).toBeUndefined();
    }
  });

  it('takes the slowest call of a round, since that is what the reader waited for', () => {
    expect(appTime([timed(0, 80, 30), timed(1, 60, 45), timed(2, 70, 10)])).toBe(45);
  });

  it('adds the rounds together', () => {
    expect(appTime([timed(0, 80, 30), timed(100, 50, 20)])).toBe(50);
  });

  it('is unknown when no call said, and skips the ones that did not', () => {
    expect(appTime([timed(0, 80), timed(1, 60)])).toBeNull();
    expect(appTime([])).toBeNull();
    expect(appTime([timed(0, 80, 30), timed(1, 60)])).toBe(30);
  });

  it('never counts a cached answer', () => {
    expect(appTime([{ ...timed(0, 0.1, 30), cached: true }])).toBeNull();
  });

  it('puts the share in the header between the rounds and the total', () => {
    expect(serverTimingHeader([timed(0, 80, 30.04)], 95)).toBe(
      'api;desc="/v1/papers";dur=80.0, rounds;desc="1", app;dur=30.0, total;dur=95.0',
    );
  });

  it('records the share with the call, but not for a cached one', async () => {
    const { marks } = await withServerTiming(async () => {
      recordApiCall('/v1/papers', performance.now(), false, 21.5);
      recordApiCall('/v1/topics', performance.now(), true, 9);
      recordApiCall('/v1/digests', performance.now());
    });
    expect(marks.map((entry) => entry.app)).toEqual([21.5, undefined, undefined]);
  });
});
