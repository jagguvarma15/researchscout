// @vitest-environment node
import { fileURLToPath } from 'node:url';

import { icons } from '@iconify-json/lucide';
import { describe, expect, it } from 'vitest';

import { COMPUTED_ICON, sourceFiles, usedIcons } from './icon-names.js';

const SRC = fileURLToPath(new URL('..', import.meta.url));

describe('the icons bundled into the server', () => {
  const used = usedIcons(SRC);

  it('finds the icons the pages draw', () => {
    expect(used).toContain('radar');
    expect(used).toContain('search');
    expect(used.length).toBeGreaterThan(20);
    // The whole set is about 1,800; a list anywhere near that is the bug this prevents.
    expect(used.length).toBeLessThan(120);
  });

  it('names only icons the set has', () => {
    const known = new Set([...Object.keys(icons.icons), ...Object.keys(icons.aliases ?? {})]);
    expect(used.filter((name) => !known.has(name))).toEqual([]);
  });

  it('is never asked for a name built at run time', () => {
    const computed = sourceFiles(SRC)
      .filter(([path]) => !path.endsWith('icon-names.js'))
      .filter(([, text]) => COMPUTED_ICON.test(text))
      .map(([path]) => path.slice(SRC.length));
    expect(computed).toEqual([]);
  });
});
