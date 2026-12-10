import { describe, expect, it } from 'vitest';

import { withAssetCaching } from './vercel-routes.js';

// What the adapter writes today: the step that serves files first, its cache rule after.
const WRITTEN = [
  { handle: 'filesystem' },
  {
    src: '^/_astro/(.*)$',
    headers: { 'cache-control': 'public, max-age=31536000, immutable' },
    continue: true,
  },
  { src: '^/about/?$', dest: '_render' },
  { src: '^/.*$', dest: '_render', status: 404 },
];

describe('cache rules in the Vercel route list', () => {
  const routes = withAssetCaching(WRITTEN);
  const filesystem = routes.findIndex((route) => route.handle === 'filesystem');
  const rule = (src: string) => routes.findIndex((route) => route.src === src);

  it('puts the hashed-file rule before the step that serves static files', () => {
    const hashed = rule('^/_astro/(.*)$');
    expect(hashed).toBeGreaterThanOrEqual(0);
    expect(hashed).toBeLessThan(filesystem);
    expect(routes[hashed]).toEqual({
      src: '^/_astro/(.*)$',
      headers: { 'cache-control': 'public, max-age=31536000, immutable' },
      continue: true,
    });
  });

  it('leaves one copy of the rule, not the adapter\'s as well', () => {
    expect(routes.filter((route) => route.src === '^/_astro/(.*)$')).toHaveLength(1);
  });

  it('gives the icons and the manifest a day, ahead of the same step', () => {
    const at = routes.findIndex((route) => route.headers?.['cache-control'] === 'public, max-age=86400');
    expect(at).toBeGreaterThanOrEqual(0);
    expect(at).toBeLessThan(filesystem);
    const pattern = new RegExp(String(routes[at].src));
    for (const path of ['/favicon.svg', '/favicon.ico', '/apple-touch-icon.png', '/icon-192.png', '/icon-maskable-512.png', '/manifest.webmanifest']) {
      expect(pattern.test(path), path).toBe(true);
    }
    // A service worker has to be checked for a new version on every visit.
    for (const path of ['/sw.js', '/', '/about', '/_astro/x.js', '/icon-192.png/extra']) {
      expect(pattern.test(path), path).toBe(false);
    }
  });

  it('keeps every other route, in the order it was written', () => {
    const others = routes.filter((route) => route.continue !== true);
    expect(others).toEqual([
      { handle: 'filesystem' },
      { src: '^/about/?$', dest: '_render' },
      { src: '^/.*$', dest: '_render', status: 404 },
    ]);
  });

  it('gives the same list when run over its own output', () => {
    expect(withAssetCaching(routes)).toEqual(routes);
  });

  it('follows a renamed assets directory', () => {
    const renamed = withAssetCaching([{ handle: 'filesystem' }], 'static');
    expect(renamed[0].src).toBe('^/static/(.*)$');
  });

  it('does not touch a rule that sets other headers on the same paths', () => {
    const cors = { src: '^/_astro/(.*)$', headers: { 'access-control-allow-origin': '*' }, continue: true };
    expect(withAssetCaching([{ handle: 'filesystem' }, cors])).toContainEqual(cors);
  });
});
