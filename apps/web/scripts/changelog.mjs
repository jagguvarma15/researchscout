// Write CHANGELOG.md at the repository root from src/data/releases.ts, or check that the
// one on disk is current.
//
//   node scripts/changelog.mjs           write it
//   node scripts/changelog.mjs --check   exit 1 if it would change
//
// The release list is TypeScript, loaded as it stands: Node strips the types itself from
// 22.18 on, and the file is kept to erasable syntax for exactly this. CI does not run this
// script - the same comparison is a web test (src/data/releases.test.ts), which is what
// fails a pull request that edits the list and forgets the file.

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const TARGET = fileURLToPath(new URL('../../../CHANGELOG.md', import.meta.url));

let renderChangelog;
try {
  ({ renderChangelog } = await import('../src/data/releases.ts'));
} catch (error) {
  console.error(`changelog: could not load the release list (${error.message}).`);
  console.error('changelog: this needs Node 22.18 or newer, which reads TypeScript directly.');
  process.exit(1);
}

const wanted = renderChangelog();
let current = '';
try {
  current = readFileSync(TARGET, 'utf8');
} catch {
  // no file yet
}

if (process.argv.includes('--check')) {
  if (current !== wanted) {
    console.error('changelog: CHANGELOG.md is out of date - run node scripts/changelog.mjs');
    process.exit(1);
  }
  console.log('changelog: CHANGELOG.md is current.');
} else if (current === wanted) {
  console.log('changelog: CHANGELOG.md is already current.');
} else {
  writeFileSync(TARGET, wanted);
  console.log(`changelog: wrote ${TARGET}`);
}
