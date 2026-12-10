// How long the built server takes to answer its first request, from a standing start.
//
// On Vercel a server that has sat idle is started again for the next visitor, who waits
// for everything the entry module imports before the page begins to render. This script
// measures the same thing here: start the built server, time until the first byte of a
// page arrives, stop it, repeat. The number is smaller than Vercel's (this machine is
// faster than a serverless instance), so read it as a ratio between two builds, not as
// what a visitor waits.
//
// Run after `pnpm build`:
//   node scripts/cold-start.mjs            # median and each run, in ms
//   node scripts/cold-start.mjs --json
// COLD_RUNS (default 7), COLD_PATH (default /welcome), COLD_SENTRY=1 to start with a
// reporting address set, which is how production runs.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

const ENTRY = fileURLToPath(new URL('../dist/server/entry.mjs', import.meta.url));
const PORT = 4385;
const RUNS = Number(process.env.COLD_RUNS ?? '7');
const PATH = process.env.COLD_PATH ?? '/welcome';
const asJson = process.argv.includes('--json');

if (!existsSync(ENTRY)) {
  console.error('cold-start: dist/server/entry.mjs not found - run `pnpm build` first.');
  process.exit(1);
}

function portFree(port) {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, '127.0.0.1');
  });
}

if (!(await portFree(PORT))) {
  console.error(`cold-start: port ${PORT} is in use - stop whatever holds it and rerun.`);
  process.exit(1);
}

// No API: port 9 refuses at once, so the run times the server and not a backend.
const env = { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), API_URL: 'http://127.0.0.1:9' };
// An address that parses and reaches nothing: the SDK is set up exactly as in production
// and has nowhere to send.
if (process.env.COLD_SENTRY) env.SENTRY_DSN = 'http://public@127.0.0.1:9/1';
else delete env.SENTRY_DSN;

async function once() {
  const started = performance.now();
  const server = spawn('node', [ENTRY], { env, stdio: 'ignore' });
  try {
    for (;;) {
      try {
        const response = await fetch(`http://127.0.0.1:${PORT}${PATH}`, { redirect: 'manual' });
        await response.arrayBuffer();
        return performance.now() - started;
      } catch {
        if (performance.now() - started > 20_000) throw new Error('the server never answered');
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    }
  } finally {
    const gone = new Promise((resolve) => server.once('exit', resolve));
    server.kill('SIGTERM');
    await gone;
  }
}

const runs = [];
for (let run = 0; run < RUNS; run += 1) runs.push(Math.round(await once()));
const sorted = [...runs].sort((a, b) => a - b);
const median = sorted[Math.floor(sorted.length / 2)];

if (asJson) {
  console.log(JSON.stringify({ path: PATH, sentry: Boolean(process.env.COLD_SENTRY), median, runs }));
} else {
  console.log(`cold-start: ${PATH}${process.env.COLD_SENTRY ? ' with error reporting set up' : ''}`);
  console.log(`  median ${median} ms over ${RUNS} runs (${runs.join(', ')})`);
}
