import { describe, expect, it } from 'vitest';

import { compareVersions, hasSeen, isUnseen, newSince, parseVersion } from './releases';

describe('reading a version', () => {
  it('takes MAJOR.MINOR.PATCH and nothing else', () => {
    expect(parseVersion('1.0.0')).toEqual([1, 0, 0]);
    expect(parseVersion(' 0.21.3 ')).toEqual([0, 21, 3]);
    for (const raw of [null, undefined, '', '1.0', 'v1.0.0', '1.0.0-beta', '1.0.0.0', 'latest']) {
      expect(parseVersion(raw)).toBeNull();
    }
  });

  it('compares by number, not by spelling', () => {
    expect(compareVersions('0.10.0', '0.9.0')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '0.21.0')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '1.0.1')).toBeLessThan(0);
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
  });

  it('calls two things it cannot read equal rather than guessing an order', () => {
    expect(compareVersions('nonsense', '1.0.0')).toBe(0);
  });
});

describe('what a reader has not seen', () => {
  const versions = ['1.1.0', '1.0.0', '0.21.0'];

  it('is everything newer than the release they last opened the page at', () => {
    expect(newSince('0.21.0', versions)).toEqual(['1.1.0', '1.0.0']);
    expect(newSince('1.0.0', versions)).toEqual(['1.1.0']);
    expect(newSince('1.1.0', versions)).toEqual([]);
  });

  it('is the newest alone for someone with nothing stored', () => {
    expect(newSince(null, versions)).toEqual(['1.1.0']);
    expect(newSince('not a version', versions)).toEqual(['1.1.0']);
  });

  it('is the newest alone when the stored number is beyond every release', () => {
    // A number that was published and then withdrawn must not read as "seen it all".
    expect(newSince('2.0.0', versions)).toEqual(['1.1.0']);
  });

  it('answers for the newest release alone, as the rail asks it', () => {
    expect(isUnseen(null, '0.22.1')).toBe(true);
    expect(isUnseen('0.21.0', '0.22.1')).toBe(true);
    expect(isUnseen('0.22.1', '0.22.1')).toBe(false);
    expect(isUnseen('1.0.0', '0.22.1')).toBe(true);
    expect(isUnseen('junk', '0.22.1')).toBe(true);
    expect(isUnseen(null, 'not a version')).toBe(false);
    expect(hasSeen('0.22.1', '0.22.1')).toBe(true);
    expect(hasSeen('1.0.0', '0.22.1')).toBe(false);
  });

  it('is nothing when there are no releases', () => {
    expect(newSince(null, [])).toEqual([]);
  });
});
