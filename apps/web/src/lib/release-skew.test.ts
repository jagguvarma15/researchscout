import { describe, expect, it } from 'vitest';

import { apiTooOld, shortSha, skewMessage, versionStamp } from './release-skew';

describe('an API behind the site', () => {
  it('is too old only when it reports a lower version', () => {
    expect(apiTooOld('0.1.0', '1.0.0')).toBe(true);
    expect(apiTooOld('1.0.0', '1.0.0')).toBe(false);
    expect(apiTooOld('1.2.0', '1.0.0')).toBe(false);
  });

  it('is not accused when it reports nothing readable', () => {
    expect(apiTooOld(undefined, '1.0.0')).toBe(false);
    expect(apiTooOld(null, '1.0.0')).toBe(false);
    expect(apiTooOld('dev', '1.0.0')).toBe(false);
  });

  it('is explained with both numbers', () => {
    expect(skewMessage('0.9.4', '1.0.0')).toBe(
      'The API is on 0.9.4 and this page needs 1.0.0. Some features may be unavailable until the backend finishes deploying.',
    );
  });
});

describe('a build stamp', () => {
  it('shortens a commit to seven characters', () => {
    expect(shortSha('28d89d3149ca65be5485163c9c2dc1314f2d3264')).toBe('28d89d3');
    expect(versionStamp('1.0.0', '28d89d3149ca')).toBe('1.0.0 (28d89d3)');
  });

  it('shows the bare version when there is no commit, or something that is not one', () => {
    expect(versionStamp('1.0.0', null)).toBe('1.0.0');
    expect(versionStamp('1.0.0', '')).toBe('1.0.0');
    expect(shortSha('<script>')).toBe('');
    expect(shortSha('abc')).toBe('');
  });
});
