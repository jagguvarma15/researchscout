/// <reference types="astro/client" />

interface ImportMetaEnv {
  // The browser Sentry DSN, inlined at build time. Absent (the default) = no reporting;
  // this is the repo's first PUBLIC_ variable, so it is declared rather than implied.
  readonly PUBLIC_SENTRY_DSN?: string;
}

declare namespace App {
  interface Locals {
    // Null when sign-in is configured and nobody is signed in. With sign-in unconfigured this
    // is always the built-in local user, which is what a local install runs as.
    user: { sub: string; username: string } | null;
    // The API access token for this request, for the server-side proxy only. Never rendered.
    accessToken: string | null;
    // The private-site gate's one truthful answer: true when the session has redeemed the
    // entry code, and always true while the gate is off.
    approved: boolean;
    // The signed-in account, already on its way: the middleware starts the read before the
    // page renders so the layout does not wait a second network latency for it. Resolves
    // null when nobody is signed in or the read fails; never rejects.
    account: Promise<import('./lib/api').Account | null>;
    // When this reader's previous visit ended (epoch milliseconds), or null when there was
    // none or nobody is signed in, and their time zone when the browser has told us. What
    // "new since Tuesday" is measured against and named in; see lib/visit.ts.
    visit: { since: number | null; zone: string | null };
  }
}
