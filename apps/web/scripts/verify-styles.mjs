// Fail the build when a Svelte component's scoped styles are missing from the extracted CSS.
//
// Astro's client build prunes the styles of Svelte components that never render during SSR
// (withastro/astro#9093) - which is how the whole chat surface shipped unstyled while
// `astro build` exited 0. Base.astro carries hidden render anchors as the workaround; this
// check is what turns a regression - an anchor removed, the bug recurring upstream, a new
// island child forgotten - into a red build instead of an unstyled production page.
//
// Sentinels are one distinctive scoped selector per component: present means the component's
// whole style block was extracted somewhere.

import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const dir = fileURLToPath(new URL('../dist/client/_astro', import.meta.url));

const SENTINELS = [
  ['ScoutPanel', '.thread.svelte-'],
  ['ChatMessage', '.msg.svelte-'],
  ['WebHitCard', '.webhit.svelte-'],
  ['SideRail', '.rail.svelte-'],
  ['Omnibox', '.field.svelte-'],
  ['SettingsDrawer', '.prefs-panel.svelte-'],
  ['ShortcutsHelp', '.shortcuts-card.svelte-'],
  ['AvatarArt', '.owl-avatar.svelte-'],
  ['AvatarPicker', '.avatar-grid.svelte-'],
  ['ViewsMenu', '.trigger-label.svelte-'],
  ['LibraryEditor', '.library-card.svelte-'],
];

let css = '';
let files = 0;
try {
  for (const name of readdirSync(dir)) {
    if (name.endsWith('.css')) {
      css += readFileSync(join(dir, name), 'utf8');
      files += 1;
    }
  }
} catch (error) {
  console.error(`verify-styles: cannot read ${dir} - run astro build first (${error.message})`);
  process.exit(1);
}

// The serif is not an island but the same class of silent failure applies: a dropped
// import would fall back to Georgia everywhere without failing the build.
if (!css.includes('Newsreader')) {
  console.error('verify-styles: Newsreader @font-face missing from the built CSS.');
  process.exit(1);
}

// The first-run card has no scoped block: its rules are src/styles/setup.css, imported by
// address (?url) and linked only on the renders that show the card. A sheet nothing
// imports any more builds to nothing, and the card would render bare for the one reader
// who has never seen the site before.
if (!css.includes('.setup .setup-foot')) {
  console.error('verify-styles: the first-run card stylesheet (styles/setup.css) is not in the build.');
  process.exit(1);
}

// The opposite failure: styles meant to load with their code turning up on every page.
// The preview pane's and the phone sheet's rules are imported as text by the modules that
// need them (lib/lazy-styles.ts). Imported the plain way they still work, which is what
// hides it - the build writes them into each page's HTML instead, for every reader, and
// neither this build's exit code nor the performance budget's linked-sheet count notices.
const LAZY = [
  ['styles/preview.css', '.pv-abstract{'],
  ['styles/sheet.css', '.sheet-handle{'],
];
const serverDir = fileURLToPath(new URL('../dist/server/', import.meta.url));
const rendered = [];
const walk = (path) => {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (entry.isDirectory()) walk(join(path, entry.name));
    else if (entry.name.endsWith('.mjs')) rendered.push(readFileSync(join(path, entry.name), 'utf8'));
  }
};
walk(serverDir);
const leaked = LAZY.filter(
  ([, rule]) => css.includes(rule) || rendered.some((source) => source.includes(rule)),
);
if (leaked.length > 0) {
  console.error(
    'verify-styles: styles meant to load on demand are in the page CSS: ' +
      leaked.map(([file]) => file).join(', ') +
      '. Import them with ?inline and hand them to adoptStyles.',
  );
  process.exit(1);
}

const missing = SENTINELS.filter(([, selector]) => !css.includes(selector));
if (missing.length > 0) {
  console.error(
    `verify-styles: ${missing.length} component style block(s) missing from the built CSS ` +
      `(${files} file(s) checked):`,
  );
  for (const [component, selector] of missing) {
    console.error(`  ${component} - no rule matching "${selector}"`);
  }
  console.error('See the CSS-anchor comment in src/layouts/Base.astro.');
  process.exit(1);
}
console.log(`verify-styles: all ${SENTINELS.length} component sentinels present in ${files} CSS file(s).`);
