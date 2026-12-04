import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { compareVersions, parseVersion } from '../lib/releases';
import { MIN_API_VERSION, RELEASES, releaseDate, renderChangelog } from './releases';

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');

describe('the release list', () => {
  it('is newest first, by version and by date, with no version twice', () => {
    for (let index = 1; index < RELEASES.length; index += 1) {
      const newer = RELEASES[index - 1];
      const older = RELEASES[index];
      expect(compareVersions(newer.version, older.version), older.version).toBeGreaterThan(0);
      expect(newer.date >= older.date, `${newer.version} is dated before ${older.version}`).toBe(
        true,
      );
    }
  });

  it('holds only real versions, real dates and something to say', () => {
    for (const release of RELEASES) {
      expect(parseVersion(release.version), release.version).not.toBeNull();
      expect(release.date, release.version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isNaN(Date.parse(`${release.date}T00:00:00Z`)), release.version).toBe(false);
      expect(release.title.trim(), release.version).not.toBe('');
      expect(release.highlights.length, release.version).toBeGreaterThan(0);
    }
  });

  it('leads with the version the web package declares', () => {
    const declared = JSON.parse(read('../../package.json')).version;
    expect(RELEASES[0].version).toBe(declared);
  });

  it('leads with the version the API package declares', () => {
    const match = /^version = "([^"]+)"$/m.exec(read('../../../../pyproject.toml'));
    expect(match?.[1]).toBe(RELEASES[0].version);
  });

  it('never needs an API newer than the release it ships in', () => {
    expect(parseVersion(MIN_API_VERSION)).not.toBeNull();
    expect(compareVersions(MIN_API_VERSION, RELEASES[0].version)).toBeLessThanOrEqual(0);
  });
});

describe('a release date in words', () => {
  it('is read off the stored day, whatever the timezone', () => {
    expect(releaseDate('2026-12-03')).toBe('3 December 2026');
    expect(releaseDate('2026-01-31')).toBe('31 January 2026');
  });
});

describe('CHANGELOG.md', () => {
  it('is what the release list generates - run node scripts/changelog.mjs', () => {
    expect(read('../../../../CHANGELOG.md')).toBe(renderChangelog());
  });

  it('gives each release a heading, its title and its highlights', () => {
    const text = renderChangelog([
      { version: '2.0.0', date: '2027-01-02', title: 'Second', highlights: ['One', 'Two'] },
      { version: '1.0.0', date: '2026-12-03', title: 'First', highlights: ['Only'] },
    ]);
    expect(text).toContain('## 2.0.0 - 2 January 2027\n\n**Second**\n\n- One\n- Two\n');
    expect(text.indexOf('## 2.0.0')).toBeLessThan(text.indexOf('## 1.0.0'));
    expect(text.endsWith('- Only\n')).toBe(true);
  });
});
