// @vitest-environment node
//
// First tests for the API client. Node rather than the project-wide jsdom: this module only
// ever runs in Astro frontmatter on the server. The network is a stubbed global fetch - what
// is pinned here is the shape contract pages rely on (CatalogResult tells apart unreachable,
// HTTP error, and data), the derived failure copy, the id encoding, and the digest readers'
// paging contract.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { withServerTiming } from './server-timing';
import {
  catalogMessage,
  clearCatalogCache,
  digestQuery,
  fetchBenchmark,
  fetchBenchmarks,
  fetchCatalogFreshness,
  fetchDigest,
  fetchDigests,
  fetchForYou,
  fetchModels,
  fetchNotableModels,
  fetchPaper,
  fetchPapers,
  fetchProviders,
  fetchRelated,
  fetchSavedEntry,
  fetchSavedIds,
  fetchSavedList,
  fetchSeenIds,
  fetchSystemStatus,
  fetchTopic,
  fetchTopics,
  fetchTrends,
  formatScore,
} from './api';

function respondWith(
  body: unknown,
  ok = true,
  status = 200,
  headers: Record<string, string> = {},
) {
  return vi.fn().mockResolvedValue({
    ok,
    status,
    headers: new Headers(headers),
    json: () => Promise.resolve(body),
  });
}

// Tokenless reads are cached in-process and these cases reuse paths, so every case starts
// with an empty cache; without this the second case to read /v1/topics would be answered
// by the first one's stub.
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  clearCatalogCache();
});

describe('catalogMessage', () => {
  it('reads a null status as an unreachable API', () => {
    expect(catalogMessage({ status: null }, 'reading list')).toBe(
      'The API is unreachable - try again in a moment.'
    );
  });

  it('reads a 404 as a backend older than the page', () => {
    expect(catalogMessage({ status: 404 }, 'topics')).toBe(
      'This backend serves no topics endpoint, so it is older than this page. Rebuild and redeploy it.'
    );
  });

  it('names any other status and where to look', () => {
    expect(catalogMessage({ status: 500 }, 'digests')).toBe(
      'The digests endpoint answered 500. The API log will say why.'
    );
  });
});

describe('the widened list readers', () => {
  it('unwrap the items envelope on success', async () => {
    vi.stubGlobal('fetch', respondWith({ items: [{ id: 1 }] }));
    const result = await fetchTopics();
    expect(result).toEqual({ ok: true, data: [{ id: 1 }] });
  });

  it('carry the account token as a bearer header', async () => {
    const fetchMock = respondWith({ ids: [] });
    vi.stubGlobal('fetch', fetchMock);
    await fetchSavedIds('token-abc');
    const [, init] = fetchMock.mock.calls[0] as [string, { headers: Record<string, string> }];
    expect(init.headers.authorization).toBe('Bearer token-abc');
  });

  it('report an HTTP error with its status', async () => {
    vi.stubGlobal('fetch', respondWith(null, false, 502));
    const result = await fetchTopics();
    expect(result).toEqual({ ok: false, failure: { status: 502 } });
  });

  it('report an unreachable API with a null status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    const result = await fetchTopics();
    expect(result).toEqual({ ok: false, failure: { status: null } });
  });

  it('fetchPapers asks for arrivals since a moment, and for as few rows as a count needs', async () => {
    const fetchMock = respondWith({ items: [], total: 12 });
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchPapers(
      { days: '7', arrivedSince: '2026-12-01T10:00:00.000Z', limit: 1 },
      'token-abc',
    );
    const [url] = fetchMock.mock.calls[0] as [string];
    const asked = new URL(url).searchParams;
    expect(asked.get('arrived_since')).toBe('2026-12-01T10:00:00.000Z');
    expect(asked.get('limit')).toBe('1');
    expect(asked.get('days')).toBe('7');
    expect(result).toEqual({ ok: true, data: { items: [], total: 12 } });
  });

  it('fetchPapers leaves arrived_since out unless asked', async () => {
    const fetchMock = respondWith({ items: [], total: 0 });
    vi.stubGlobal('fetch', fetchMock);
    await fetchPapers({ days: '7' }, 'token-abc');
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(new URL(url).searchParams.has('arrived_since')).toBe(false);
    expect(new URL(url).searchParams.get('limit')).toBe('20');
  });

  it('fetchSeenIds returns the ids the reader opened, with their token', async () => {
    const fetchMock = respondWith({ ids: ['arxiv:2', 'arxiv:1'] });
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchSeenIds('token-abc');
    const [url, init] = fetchMock.mock.calls[0] as [string, { headers: Record<string, string> }];
    expect(url).toContain('/v1/me/seen/ids');
    expect(init.headers.authorization).toBe('Bearer token-abc');
    expect(result).toEqual({ ok: true, data: ['arxiv:2', 'arxiv:1'] });
  });

  it('fetchSeenIds passes a failure through, as an older API would cause', async () => {
    vi.stubGlobal('fetch', respondWith(null, false, 404));
    expect(await fetchSeenIds('token-abc')).toEqual({ ok: false, failure: { status: 404 } });
  });

  it('fetchPapers keeps the page envelope of items and total', async () => {
    vi.stubGlobal('fetch', respondWith({ items: [{ id: 'arxiv:2' }], total: 41 }));
    const result = await fetchPapers({ q: 'attention' });
    expect(result).toEqual({ ok: true, data: { items: [{ id: 'arxiv:2' }], total: 41 } });
  });
});

describe('fetchPaper', () => {
  it('encodes the id, which routinely carries a scheme and slashes', async () => {
    const fetchMock = respondWith({ id: 'doi:10.1145/3576915' });
    vi.stubGlobal('fetch', fetchMock);
    await fetchPaper('doi:10.1145/3576915');
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url.endsWith('/v1/papers/doi%3A10.1145%2F3576915')).toBe(true);
  });
});

describe('fetchForYou', () => {
  it('returns the whole envelope, keeping the profile block', async () => {
    const feed = { items: [{ id: 'arxiv:1' }], profile: { interests: 2, saves: 3, reads: 1, centroids: 2 } };
    vi.stubGlobal('fetch', respondWith(feed));
    const result = await fetchForYou('t');
    expect(result).toEqual({ ok: true, data: feed });
  });

  it('builds the days and limit query', async () => {
    const fetchMock = respondWith({ items: [] });
    vi.stubGlobal('fetch', fetchMock);
    await fetchForYou('t', { days: 7, limit: 10 });
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url.endsWith('/v1/me/feed?days=7&limit=10')).toBe(true);
  });

  it('a bare call hits the plain feed path', async () => {
    const fetchMock = respondWith({ items: [] });
    vi.stubGlobal('fetch', fetchMock);
    await fetchForYou('t');
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url.endsWith('/v1/me/feed')).toBe(true);
  });
});

describe('fetchSavedIds', () => {
  it('unwraps the ids envelope', async () => {
    vi.stubGlobal('fetch', respondWith({ ids: ['arxiv:1', 'arxiv:2'] }));
    const result = await fetchSavedIds('t');
    expect(result).toEqual({ ok: true, data: ['arxiv:1', 'arxiv:2'] });
  });

  it('passes the failure through (an old API 404s the route)', async () => {
    vi.stubGlobal('fetch', respondWith(null, false, 404));
    const result = await fetchSavedIds('t');
    expect(result).toEqual({ ok: false, failure: { status: 404 } });
  });
});

describe('fetchSavedEntry', () => {
  const stored = {
    saved: true,
    status: 'reading',
    tags: ['rl'],
    note: 'section 3',
    saved_at: '2026-12-01T00:00:00Z',
    vocabulary: ['rl', 'vision'],
  };

  it('reads what the reader keeps with one paper', async () => {
    vi.stubGlobal('fetch', respondWith(stored));
    const result = await fetchSavedEntry('arxiv:2612.00001', 't');
    expect(result).toEqual({
      ok: true,
      data: {
        saved: true,
        status: 'reading',
        tags: ['rl'],
        note: 'section 3',
        vocabulary: ['rl', 'vision'],
      },
    });
  });

  it('keeps an id with a slash in one path segment', async () => {
    const fetchMock = respondWith(stored);
    vi.stubGlobal('fetch', fetchMock);
    await fetchSavedEntry('doi:10.1145/3.4', 't');
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toContain('/v1/me/saved/paper/doi%3A10.1145%2F3.4');
  });

  it('answers for a paper that is not saved, with the tag vocabulary still there', async () => {
    vi.stubGlobal('fetch', respondWith({ saved: false, vocabulary: ['rl'] }));
    const result = await fetchSavedEntry('arxiv:1', 't');
    expect(result).toEqual({
      ok: true,
      data: { saved: false, status: 'to-read', tags: [], note: null, vocabulary: ['rl'] },
    });
  });

  it('reads a status it does not know as to-read rather than passing it on', async () => {
    vi.stubGlobal('fetch', respondWith({ ...stored, status: 'archived' }));
    const result = await fetchSavedEntry('arxiv:1', 't');
    expect(result.ok && result.data.status).toBe('to-read');
  });

  it('passes the failure through, so a page can tell an older API (404) from an outage', async () => {
    vi.stubGlobal('fetch', respondWith(null, false, 404));
    expect(await fetchSavedEntry('arxiv:1', 't')).toEqual({ ok: false, failure: { status: 404 } });
  });
});

describe('readCatalog timeout', () => {
  it('carries an abort signal so a hung API cannot stall the render', async () => {
    const fetchMock = respondWith({ items: [] });
    vi.stubGlobal('fetch', fetchMock);
    await fetchSavedIds('t');
    const [, init] = fetchMock.mock.calls[0] as [string, { signal?: AbortSignal }];
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
});

describe('digestQuery', () => {
  it('always pins the page size and starts unfiltered', () => {
    expect(digestQuery({})).toBe('limit=20');
  });

  it('carries the kind and turns pages into offsets', () => {
    expect(digestQuery({ kind: 'weekly', page: 3 })).toBe('kind=weekly&limit=20&offset=40');
  });

  it('page one carries no offset', () => {
    expect(digestQuery({ kind: 'daily', page: 1 })).toBe('kind=daily&limit=20');
  });
});

describe('the digest readers', () => {
  it('fetchDigests keeps the page envelope', async () => {
    vi.stubGlobal(
      'fetch',
      respondWith({ items: [{ slug: '2026-w28' }], total: 41, limit: 20, offset: 0 })
    );
    const result = await fetchDigests({ kind: 'weekly' });
    expect(result).toEqual({
      ok: true,
      data: { items: [{ slug: '2026-w28' }], total: 41, limit: 20, offset: 0 },
    });
  });

  it('fetchDigests floors a missing total at the visible page', async () => {
    vi.stubGlobal('fetch', respondWith({ items: [{ slug: '2026-w28' }] }));
    const result = await fetchDigests();
    expect(result.ok && result.data.total).toBe(1);
  });

  it('fetchDigest reports failures instead of collapsing them into null', async () => {
    vi.stubGlobal('fetch', respondWith(null, false, 503));
    const result = await fetchDigest('2026-w28');
    expect(result).toEqual({ ok: false, failure: { status: 503 } });
  });

  it('fetchDigest encodes the slug', async () => {
    const fetchMock = respondWith({ slug: 'a b' });
    vi.stubGlobal('fetch', fetchMock);
    await fetchDigest('a b');
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url.endsWith('/v1/digests/a%20b')).toBe(true);
  });
});

describe('formatScore', () => {
  it('shows a fraction as a one-decimal number (the page adds the percent sign)', () => {
    expect(formatScore(0.947, 'fraction')).toBe('94.7');
  });

  it('groups a large raw score rather than multiplying it (Vending Bench was 1118187.3)', () => {
    expect(formatScore(1118187.3, 'raw')).toBe('1,118,187');
  });

  it('keeps a small raw score to two decimals', () => {
    expect(formatScore(87.5, 'raw')).toBe('87.50');
  });
});

describe('fetchTrends', () => {
  it('returns the sota and releases payload, carrying model ids on frontier points', async () => {
    const body = {
      sota: [
        {
          id: 'gpqa-diamond',
          name: 'GPQA Diamond',
          scale: 'fraction',
          points: [{ on: '2025-01-01', score: 0.5, model_name: 'X', model_id: 'x-1' }],
        },
      ],
      releases: [],
    };
    vi.stubGlobal('fetch', respondWith(body));
    expect(await fetchTrends()).toEqual({ ok: true, data: body });
  });
});

describe('fetchModels', () => {
  it('always pins the page size and omits the default sort', async () => {
    const fetchMock = respondWith({ items: [], total: 0 });
    vi.stubGlobal('fetch', fetchMock);
    await fetchModels({ sort: 'released' });
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url.endsWith('/v1/models?limit=50')).toBe(true);
  });

  it('carries filters and turns a page into an offset', async () => {
    const fetchMock = respondWith({ items: [], total: 0 });
    vi.stubGlobal('fetch', fetchMock);
    await fetchModels({ organization: 'OpenAI', sort: 'downloads', page: 3 });
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toContain('organization=OpenAI');
    expect(url).toContain('sort=downloads');
    expect(url).toContain('offset=100');
  });

  it('keeps the items and total envelope', async () => {
    vi.stubGlobal('fetch', respondWith({ items: [{ id: 'm1' }], total: 7 }));
    expect(await fetchModels()).toEqual({ ok: true, data: { items: [{ id: 'm1' }], total: 7 } });
  });
});

describe('the catalogue readers', () => {
  it('fetchBenchmarks unwraps the items envelope', async () => {
    vi.stubGlobal('fetch', respondWith({ items: [{ id: 'mmlu' }] }));
    expect(await fetchBenchmarks()).toEqual({ ok: true, data: [{ id: 'mmlu' }] });
  });

  it('fetchBenchmark encodes the id and asks for a leaderboard page', async () => {
    const fetchMock = respondWith({ id: 'a b', results: [] });
    vi.stubGlobal('fetch', fetchMock);
    await fetchBenchmark('a b');
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url.endsWith('/v1/benchmarks/a%20b?limit=50')).toBe(true);
  });

  it('fetchProviders returns the columns-and-items table', async () => {
    const table = { columns: [{ id: 'mmlu', name: 'MMLU', scale: 'fraction' }], items: [] };
    vi.stubGlobal('fetch', respondWith(table));
    expect(await fetchProviders()).toEqual({ ok: true, data: table });
  });

  it('fetchNotableModels unwraps the items envelope', async () => {
    vi.stubGlobal('fetch', respondWith({ items: [{ id: 'x' }] }));
    expect(await fetchNotableModels()).toEqual({ ok: true, data: [{ id: 'x' }] });
  });
});

describe('fetchTopic', () => {
  it('returns a result on success, not a bare object', async () => {
    vi.stubGlobal('fetch', respondWith({ id: 5, label: 'Diffusion' }));
    expect(await fetchTopic(5)).toEqual({ ok: true, data: { id: 5, label: 'Diffusion' } });
  });

  it('reports a 404 so a missing topic is not confused with an unreachable API', async () => {
    vi.stubGlobal('fetch', respondWith(null, false, 404));
    expect(await fetchTopic(9)).toEqual({ ok: false, failure: { status: 404 } });
  });

  it('reports an unreachable API with a null status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('down')));
    expect(await fetchTopic(9)).toEqual({ ok: false, failure: { status: null } });
  });
});

describe('fetchCatalogFreshness', () => {
  it('returns the freshness payload', async () => {
    const body = {
      models_at: '2026-09-01T00:00:00Z',
      benchmarks_at: '2026-09-02T00:00:00Z',
      topics_at: null,
      as_of: '2026-09-02T00:00:00Z',
    };
    vi.stubGlobal('fetch', respondWith(body));
    expect(await fetchCatalogFreshness()).toEqual({ ok: true, data: body });
  });
});

describe('fetchPapers and the reader behind it', () => {
  it('carries the token, so the API can leave out that reader\'s dismissed papers', async () => {
    const fetchMock = respondWith({ items: [], total: 0 });
    vi.stubGlobal('fetch', fetchMock);
    await fetchPapers({ days: '7' }, 'token-abc');
    const [, init] = fetchMock.mock.calls[0] as [string, { headers: Record<string, string> }];
    expect(init.headers.authorization).toBe('Bearer token-abc');
  });

  it('never caches the feed, even without a token: the answer depends on who asks', async () => {
    const fetchMock = respondWith({ items: [], total: 0 });
    vi.stubGlobal('fetch', fetchMock);
    await fetchPapers({ days: '7' });
    await fetchPapers({ days: '7' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('caches a search, which dismissals never touch', async () => {
    const fetchMock = respondWith({ items: [], total: 0 });
    vi.stubGlobal('fetch', fetchMock);
    await fetchPapers({ q: 'attention' });
    await fetchPapers({ q: 'attention' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sends a search without the token, so signed-in readers share the cached answer', async () => {
    const fetchMock = respondWith({ items: [], total: 0 });
    vi.stubGlobal('fetch', fetchMock);
    await fetchPapers({ q: 'attention' }, 'token-a');
    await fetchPapers({ q: 'attention' }, 'token-b');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, { headers: Record<string, string> }];
    expect(init.headers.authorization).toBeUndefined();
  });
});

describe('fetchSavedList', () => {
  it('asks for a bounded preview when given a limit', async () => {
    const fetchMock = respondWith({ items: [], tags: [] });
    vi.stubGlobal('fetch', fetchMock);
    await fetchSavedList({ limit: 5 }, 't');
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url.endsWith('/v1/me/saved?limit=5')).toBe(true);
  });
});

describe('the catalog cache', () => {
  beforeEach(() => {
    clearCatalogCache();
  });

  it('answers a repeated tokenless read without a second request', async () => {
    const fetchMock = respondWith({ items: [{ id: 1 }] });
    vi.stubGlobal('fetch', fetchMock);
    const first = await fetchTopics();
    const second = await fetchTopics();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
  });

  it('hands every caller its own copy, so one page cannot edit what the next reads', async () => {
    vi.stubGlobal('fetch', respondWith({ items: [{ id: 2 }, { id: 1 }] }));
    const first = await fetchTopics();
    if (!first.ok) throw new Error('expected data');
    first.data.reverse();
    (first.data[0] as { id: number }).id = 99;
    const second = await fetchTopics();
    expect(second).toEqual({ ok: true, data: [{ id: 2 }, { id: 1 }] });
  });

  it('keys on the whole path, query included', async () => {
    const fetchMock = respondWith({ items: [], total: 0 });
    vi.stubGlobal('fetch', fetchMock);
    await fetchPapers({ q: 'attention' });
    await fetchPapers({ q: 'diffusion' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('never caches a read that carried a token', async () => {
    const fetchMock = respondWith({ ids: [] });
    vi.stubGlobal('fetch', fetchMock);
    await fetchSavedIds('token-a');
    await fetchSavedIds('token-a');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('never caches an account read, even without a token (sign-in off answers them)', async () => {
    const fetchMock = respondWith({ ids: [] });
    vi.stubGlobal('fetch', fetchMock);
    await fetchSavedIds(null);
    await fetchSavedIds(null);
    await fetchSavedList({ limit: 5 }, null);
    await fetchSavedList({ limit: 5 }, null);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('never serves a tokenless answer to a call that carries a token', async () => {
    const fetchMock = respondWith({ ids: [] });
    vi.stubGlobal('fetch', fetchMock);
    await fetchSavedIds(null);
    await fetchSavedIds('token-a');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not remember a failure', async () => {
    vi.stubGlobal('fetch', respondWith(null, false, 503));
    expect(await fetchTopics()).toEqual({ ok: false, failure: { status: 503 } });
    vi.stubGlobal('fetch', respondWith({ items: [] }));
    expect(await fetchTopics()).toEqual({ ok: true, data: [] });
  });

  it('does not remember an unreachable API', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    expect(await fetchTopics()).toEqual({ ok: false, failure: { status: null } });
    vi.stubGlobal('fetch', respondWith({ items: [] }));
    expect(await fetchTopics()).toEqual({ ok: true, data: [] });
  });

  it('expires an entry after the lifetime', async () => {
    vi.useFakeTimers();
    const fetchMock = respondWith({ items: [] });
    vi.stubGlobal('fetch', fetchMock);
    await fetchTopics();
    vi.advanceTimersByTime(29_000);
    await fetchTopics();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2_000);
    await fetchTopics();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('honors CATALOG_CACHE_TTL_MS, and 0 turns it off', async () => {
    vi.stubEnv('CATALOG_CACHE_TTL_MS', '0');
    const fetchMock = respondWith({ items: [] });
    vi.stubGlobal('fetch', fetchMock);
    await fetchTopics();
    await fetchTopics();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('shares one request between concurrent identical reads', async () => {
    let release: (value: unknown) => void = () => {};
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const fetchMock = vi.fn().mockImplementation(async () => {
      await gate;
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: () => Promise.resolve({ items: [{ id: 7 }] }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);
    const both = Promise.all([fetchTopics(), fetchTopics()]);
    release(null);
    const [first, second] = await both;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first).toEqual({ ok: true, data: [{ id: 7 }] });
    expect(second).toEqual(first);
  });

  it('covers the paper page reads that used to bypass the shared reader', async () => {
    const fetchMock = respondWith({ references: [], cited_by: [], similar: [] });
    vi.stubGlobal('fetch', fetchMock);
    await fetchRelated('arxiv:1');
    await fetchRelated('arxiv:1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, { signal?: AbortSignal }];
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('leaves the status read live: it answers "is it fresh right now"', async () => {
    const fetchMock = respondWith({ version: '0.1.0' });
    vi.stubGlobal('fetch', fetchMock);
    await fetchSystemStatus();
    await fetchSystemStatus();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('what the API says it spent', () => {
  beforeEach(() => {
    clearCatalogCache();
  });

  it('is recorded with the call it came from', async () => {
    vi.stubGlobal('fetch', respondWith({ items: [] }, true, 200, { 'server-timing': 'app;dur=18.5' }));
    const { marks } = await withServerTiming(() => fetchTopics());
    expect(marks.map((mark) => [mark.path, mark.app])).toEqual([['/v1/topics', 18.5]]);
  });

  it('is recorded for a failed answer too, and left out when the API does not say', async () => {
    vi.stubGlobal('fetch', respondWith(null, false, 503, { 'server-timing': 'app;dur=4.0' }));
    const failed = await withServerTiming(() => fetchSeenIds('token-abc'));
    expect(failed.marks[0]?.app).toBe(4);

    vi.stubGlobal('fetch', respondWith({ items: [] }));
    const silent = await withServerTiming(() => fetchTopics());
    expect(silent.marks[0]?.app).toBeUndefined();
  });

  it('is not claimed by an answer that came from the cache', async () => {
    vi.stubGlobal('fetch', respondWith({ items: [] }, true, 200, { 'server-timing': 'app;dur=18.5' }));
    await fetchTopics();
    const { marks } = await withServerTiming(() => fetchTopics());
    expect(marks[0]?.cached).toBe(true);
    expect(marks[0]?.app).toBeUndefined();
  });
});
