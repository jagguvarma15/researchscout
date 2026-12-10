// @ts-check
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'astro/config';

import node from '@astrojs/node';

import vercel from '@astrojs/vercel';

import svelte from '@astrojs/svelte';

import icon from 'astro-icon';

import { THEME_SCRIPT_HASH } from './src/lib/csp.js';
import { usedIcons } from './src/lib/icon-names.js';
import { withAssetCaching } from './src/lib/vercel-routes.js';

// client:ondemand - idle hydration that keeps a click made before the island woke up.
// The directive itself, and why it exists, is in src/directives/ondemand.ts.
/** @type {import('astro').AstroIntegration} */
const ondemand = {
  name: 'client-ondemand',
  hooks: {
    'astro:config:setup': ({ addClientDirective }) => {
      addClientDirective({
        name: 'ondemand',
        entrypoint: fileURLToPath(new URL('./src/directives/ondemand.ts', import.meta.url)),
      });
    },
  },
};

// The Vercel adapter, with its route list corrected once it has been written: the cache
// rule for hashed files belongs before the step that serves them (src/lib/vercel-routes.js
// has the story). Wrapping the adapter's own hook, instead of adding an integration, is
// what guarantees this runs after the file exists whatever order hooks are called in.
function vercelWithAssetCaching() {
  const adapter = vercel();
  const written = adapter.hooks['astro:build:done'];
  adapter.hooks['astro:build:done'] = async (options) => {
    await written?.(options);
    const file = fileURLToPath(new URL('./.vercel/output/config.json', import.meta.url));
    if (!existsSync(file)) throw new Error(`vercel routes: ${file} was not written`);
    const config = JSON.parse(readFileSync(file, 'utf8'));
    config.routes = withAssetCaching(config.routes ?? []);
    writeFileSync(file, JSON.stringify(config, null, '\t'));
  };
  return adapter;
}

// `RS_CHUNK_REPORT=<file> pnpm build` writes which source modules ended up in which browser
// chunk, with each chunk's static and dynamic imports. It is how the groups below were
// chosen and how to check a change to them: the budget script says what a page costs, this
// says why.
/** @type {import('vite').Plugin} */
const chunkReport = {
  name: 'chunk-report',
  apply: 'build',
  generateBundle(_options, bundle) {
    const target = process.env.RS_CHUNK_REPORT;
    if (!target || this.environment?.name !== 'client') return;
    const chunks = Object.values(bundle)
      .filter((file) => file.type === 'chunk')
      .map((chunk) => ({
        file: chunk.fileName,
        entry: chunk.isEntry,
        dynamicEntry: chunk.isDynamicEntry,
        bytes: chunk.code.length,
        imports: chunk.imports,
        dynamicImports: chunk.dynamicImports,
        modules: Object.entries(chunk.modules).map(([id, module]) => [id, module.renderedLength]),
      }));
    writeFileSync(target, JSON.stringify(chunks, null, 1));
  },
};

// The code the layout's islands share, as three files instead of sixteen.
//
// Left alone, the bundler gives every module shared by two islands a chunk of its own, and
// the layout's islands share a great many small ones: an icon, the motion check, the
// preference store. Each was a request of a few hundred bytes, and they were found in
// steps - a page's scripts name the islands, the islands name their helpers, the helpers
// name the runtime - so the last of them started half a second after the first.
//
// - `runtime` is Svelte. It changes when the dependency does, not when the site is released,
//   so it keeps its own name and stays in the browser's cache across releases.
// - `shell` is the site's own code that the layout's eager islands share.
// - the third is the client router, which the bundler already keeps in one piece.
//
// Only modules that every page already loads belong in SHELL_MODULES: a module listed
// here is fetched by every page, before it is usable, whether or not anything on it uses
// it. Nearly all of them were eager already. The last three were not - the layout's idle
// panels share them - and are here because each was a request of its own on every page for
// a few hundred bytes. The budget script (scripts/perf-budget.mjs) counts the requests, the
// steps and the bytes; RS_CHUNK_REPORT shows what landed where.
const SHELL_MODULES = [
  '/src/lib/chat-state.svelte.ts',
  '/src/lib/commands.ts',
  '/src/lib/keyword-match.ts',
  '/src/lib/list-events.ts',
  '/src/lib/motion.ts',
  '/src/lib/overlay.ts',
  '/src/lib/prefs-sync.ts',
  '/src/lib/prefs.ts',
  '/src/lib/releases.ts',
  '/src/lib/scout-dock-state.svelte.ts',
  '/src/lib/scout-send.ts',
  '/src/lib/sse.ts',
  '/src/components/ScoutMascot.svelte',
  '/lucide-svelte/dist/Icon.svelte',
  '/lucide-svelte/dist/defaultAttributes.js',
  '/lucide-svelte/dist/utils/hasA11yProp.js',
  '/lucide-svelte/dist/utils/mergeClasses.js',
  '/lucide-svelte/dist/icons/settings-2.svelte',
  '/lucide-svelte/dist/icons/sparkles.svelte',
  '/lucide-svelte/dist/icons/square.svelte',
  '/lucide-svelte/dist/icons/x.svelte',
  'vite/preload-helper.js',
  '/src/lib/account-live.ts',
  '/src/lib/presets.ts',
  '/lucide-svelte/dist/icons/keyboard.svelte',
];

/** @param {string} id */
const moduleFile = (id) => id.replace(/\\/g, '/').split('?')[0];

/** @type {{ name: string, test: (id: string) => boolean, priority: number }[]} */
const CHUNK_GROUPS = [
  {
    name: 'runtime',
    test: (id) => /\/node_modules\/(svelte|clsx)\//.test(moduleFile(id)),
    priority: 2,
  },
  {
    name: 'shell',
    test: (id) => SHELL_MODULES.some((suffix) => moduleFile(id).endsWith(suffix)),
    priority: 1,
  },
];

// SSR everywhere: the feed reflects the live database, so nothing is prerendered.
//
// Two adapters, chosen by where the build runs. Vercel sets VERCEL=1 in its build
// environment, so its deployments get the serverless adapter and everything local - `make
// start`, `pnpm build`, the production smoke test on a port - keeps the standalone Node
// server. Nobody has to remember to swap a line before deploying, or to swap it back.
export default defineConfig({
  output: 'server',

  adapter: process.env.VERCEL ? vercelWithAssetCaching() : node({ mode: 'standalone' }),

  integrations: [
    svelte(),
    // Only the icons the source names (src/lib/icon-names.js), not the whole set.
    icon({ include: { lucide: usedIcons(fileURLToPath(new URL('./src', import.meta.url))) } }),
    ondemand,
  ],

  vite: {
    plugins: [chunkReport],
    environments: {
      client: {
        build: { rolldownOptions: { output: { codeSplitting: { groups: CHUNK_GROUPS } } } },
      },
    },
  },

  security: {
    // Astro emits this policy per response and hashes the inline scripts it renders for island
    // hydration - the part that cannot be maintained by hand, since those hashes change with
    // component code. The theme script is ours, and is admitted by its own hash.
    //
    // style-src allows inline deliberately: pdf.js positions every glyph of its text layer
    // with a style attribute, and hashes cannot cover attributes, so a stricter style-src
    // breaks the reader. Astro appends style hashes anyway, and by the CSP spec a hash makes
    // 'unsafe-inline' inert - src/middleware.ts drops them so this takes effect. The usual
    // argument against inline styles, exfiltration through a url(), is closed by img-src and
    // connect-src below.
    csp: {
      directives: [
        "default-src 'self'",
        "base-uri 'self'",
        "object-src 'none'",
        // Clickjacking: no framing at all. X-Frame-Options repeats this for older browsers.
        "frame-ancestors 'none'",
        "form-action 'self'",
        // pdf.js renders pages in a worker it builds as a blob.
        "worker-src 'self' blob:",
        "img-src 'self' data: blob:",
        // Inter ships as woff2 files; KaTeX inlines a couple of fonts as data URIs.
        "font-src 'self' data:",
        // The API is same-origin through the proxy; arXiv is where the reader gets PDFs.
        // The Sentry ingest hosts carry browser error reports when a DSN is configured -
        // idle bytes in the policy otherwise (new orgs land on the us host; the bare
        // ingest domain covers legacy DSNs so a pasted one cannot silently drop reports).
        "connect-src 'self' https://arxiv.org https://export.arxiv.org https://*.ingest.us.sentry.io https://*.ingest.sentry.io",
        // Some stored arXiv links are http; upgrade them rather than have a browser block
        // them as mixed content on the deployed site.
        'upgrade-insecure-requests',
      ],
      scriptDirective: { resources: ["'self'", 'blob:'], hashes: [THEME_SCRIPT_HASH] },
      styleDirective: { resources: ["'self'", "'unsafe-inline'"] },
    },
  },
});
