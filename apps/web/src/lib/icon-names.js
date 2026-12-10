// The icons the site draws, found by reading its own source.
//
// astro-icon cannot tell which icons a server-rendered site will ask for, so by default it
// puts the whole set in the server bundle: about 1,800 Lucide icons, 700 kB of script that
// every cold start parsed to draw forty of them. Given the names, it bundles only those.
//
// An icon is always written as a literal `lucide:name` somewhere under src/ - in a
// component's markup, or in a table a component looks a name up in - so a scan finds them
// all and the list cannot fall behind the code. A name assembled at run time would be
// missed; icon-names.test.ts fails if one appears.
//
// Plain JavaScript, not TypeScript: astro.config.mjs imports it.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SOURCE = /\.(astro|svelte|ts|js)$/;
const ICON = /lucide:([a-z0-9]+(?:-[a-z0-9]+)*)/g;
/** A name built from pieces, which a scan for literals cannot see. */
export const COMPUTED_ICON = /lucide:(\$\{|['"`]\s*\+)/;

/**
 * Every file under `dir` that can name an icon, as [path, text] pairs.
 * @param {string} dir
 * @returns {[string, string][]}
 */
export function sourceFiles(dir) {
  /** @type {[string, string][]} */
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...sourceFiles(path));
    else if (SOURCE.test(entry.name) && !entry.name.includes('.test.')) {
      found.push([path, readFileSync(path, 'utf8')]);
    }
  }
  return found;
}

/**
 * The Lucide icon names written under `dir`, sorted.
 * @param {string} dir
 * @returns {string[]}
 */
export function usedIcons(dir) {
  const names = new Set();
  for (const [path, text] of sourceFiles(dir)) {
    // This file's own comments spell the pattern out; they are not icons.
    if (path.endsWith('icon-names.js')) continue;
    for (const match of text.matchAll(ICON)) names.add(match[1]);
  }
  return [...names].sort();
}
