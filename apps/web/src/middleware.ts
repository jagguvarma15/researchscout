import { defineMiddleware } from 'astro:middleware';

import { fetchAccount } from './lib/api';
import {
  SESSION_COOKIE,
  authEnabled,
  isExpired,
  refreshSession,
  sealSession,
  unsealSession,
} from './lib/auth';
import { cachePolicy, PRIVATE_CACHE, rendersShell } from './lib/cache-policy';
import { type GateDecision, gateDecision, gateEnabled } from './lib/gate';
import { captureError } from './lib/sentry-server';
import { serverTimingHeader, withServerTiming } from './lib/server-timing';
import {
  advanceVisit,
  parseVisit,
  parseZone,
  serializeVisit,
  VISIT_COOKIE,
  VISIT_COOKIE_OPTIONS,
  ZONE_COOKIE,
} from './lib/visit';

interface Rendered {
  response: Response;
  /** The Server-Timing value for this render, or null when it made no API calls. */
  timing: string | null;
}

// A reader who still owes a terms acceptance gets the dialog in the page itself. That page
// must never be held, even briefly: a copy reused after they accept would ask them again.
function withhold(response: Response): Response {
  if (!response.headers.has('cache-control')) response.headers.set('cache-control', PRIVATE_CACHE);
  return response;
}

// Every page render passes through here, so this is the one choke point where a thrown
// render can be reported before it becomes the default 500. Rethrown unchanged: the
// response the reader sees is exactly what it was before reporting existed.
//
// It is also where a render's API calls are timed, and where the account read starts. The
// layout needs the account on every page, and used to ask for it only once the page's own
// reads had finished - one more network latency before the first byte, on every page. Asked
// for here, before the page runs, it travels alongside them instead. Nothing awaits the
// promise until the layout does; fetchAccount resolves null on any failure, never rejects.
async function rendered(
  context: { locals: App.Locals; url: URL; request: Request },
  next: () => Promise<Response>,
): Promise<Rendered> {
  try {
    const { result, marks, total } = await withServerTiming(async () => {
      const { user, accessToken } = context.locals;
      context.locals.account =
        user && rendersShell(context.url.pathname, context.request.method)
          ? fetchAccount(accessToken)
          : Promise.resolve(null);
      const response = await next();
      // The layout has not necessarily run yet (the body streams), but it awaits this same
      // promise before emitting anything, so waiting here costs the reader nothing and
      // lets the header below count the account read.
      const account = await context.locals.account;
      return account !== null && !account.terms_accepted ? withhold(response) : response;
    });
    return { response: result, timing: marks.length > 0 ? serverTimingHeader(marks, total) : null };
  } catch (error) {
    await captureError(error);
    throw error;
  }
}

// Response headers a public deployment should always send. The content policy is not here:
// Astro emits it per response from the configuration in lib/csp.js, because only it knows the
// hashes of the island scripts on each page.
const SECURITY_HEADERS: Record<string, string> = {
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
};

// Who the request is acting as. With sign-in configured that is whoever the session cookie
// says, or nobody; without it the site keeps its single built-in local user, so a local
// install behaves exactly as it did before accounts existed.
const LOCAL_USER = { sub: 'local', username: 'local' };

const THIRTY_DAYS = 60 * 60 * 24 * 30;

// Astro appends a hash to style-src for every inline style block it renders, and by the CSP
// spec a hash makes 'unsafe-inline' inert - which blocks style *attributes*, the ones pdf.js
// writes onto every glyph of its text layer. Dropping those hashes is the one edit that lets
// the configured 'unsafe-inline' actually apply. It only widens style-src; script-src keeps
// the hashes Astro maintains, which is where the protection that matters lives.
function relaxInlineStyles(policy: string): string {
  return policy
    .split(';')
    .map((directive) => directive.trim())
    .filter(Boolean)
    .map((directive) =>
      directive.startsWith('style-src') ? "style-src 'self' 'unsafe-inline'" : directive,
    )
    .join('; ');
}

// When this reader was last here, for the pages that mark what arrived since (the rule is
// lib/visit.ts). Only for a signed-in reader rendering a page: a signed-out page can be
// held by the edge for everyone and must not carry anyone's cookie, and the proxy, the
// fragments and the auth endpoints are not visits.
function trackVisit(context: {
  locals: App.Locals;
  url: URL;
  request: Request;
  cookies: import('astro').AstroCookies;
}): void {
  context.locals.visit = { since: null, zone: null };
  if (context.locals.user === null) return;
  if (!rendersShell(context.url.pathname, context.request.method)) return;
  const now = Date.now();
  const step = advanceVisit(parseVisit(context.cookies.get(VISIT_COOKIE)?.value, now), now);
  if (step.changed) {
    context.cookies.set(VISIT_COOKIE, serializeVisit(step.visit), {
      ...VISIT_COOKIE_OPTIONS,
      secure: context.url.protocol === 'https:',
    });
  }
  context.locals.visit = {
    since: step.visit.prev,
    zone: parseZone(context.cookies.get(ZONE_COOKIE)?.value),
  };
}

// The response for a request the gate refuses, or null for 'allow'. Both refusals
// pre-set no-store BEFORE harden(): its has-cache-control check is the escape hatch,
// and without it a signed-out redirect would sit in the edge cache for five minutes,
// locking visitors out of even the public pages. Security headers still apply.
function gateRefusal(decision: GateDecision, url: URL): Response | null {
  if (decision === 'allow') return null;
  if (decision === 'unauthorized') {
    const refused = Response.json({ detail: 'sign in required' }, { status: 401 });
    refused.headers.set('cache-control', PRIVATE_CACHE);
    return refused;
  }
  const target = new URL('/welcome', url);
  const wanted = url.pathname + url.search;
  if (wanted !== '/') target.searchParams.set('next', wanted);
  const redirect = new Response(null, {
    status: 302,
    headers: { location: target.pathname + target.search },
  });
  redirect.headers.set('cache-control', PRIVATE_CACHE);
  return redirect;
}

function harden(
  response: Response,
  context: { url: URL; request: Request },
  signedIn: boolean,
  timing: string | null = null,
): Response {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.headers.set(name, value);
  const policy = response.headers.get('content-security-policy');
  if (policy) response.headers.set('content-security-policy', relaxInlineStyles(policy));
  if (!response.headers.has('cache-control')) {
    // The rules live in lib/cache-policy.ts, where they are pinned by tests.
    const { cacheControl, varyCookie } = cachePolicy({
      path: context.url.pathname,
      method: context.request.method,
      status: response.status,
      signedIn,
    });
    response.headers.set('cache-control', cacheControl);
    // One copy per visitor is the point; make that explicit to whatever holds it.
    if (varyCookie) response.headers.set('vary', 'cookie');
  }
  // Timings describe one render for one reader. A response the edge may hand to other
  // visitors would carry numbers that were never theirs, so only private responses get them.
  if (timing && response.headers.get('cache-control')?.startsWith('private')) {
    response.headers.set('server-timing', timing);
  }
  return response;
}

export const onRequest = defineMiddleware(async (context, next) => {
  if (!authEnabled()) {
    context.locals.user = LOCAL_USER;
    context.locals.accessToken = null;
    // gateEnabled() requires authEnabled(), so the gate is off by definition here.
    context.locals.approved = true;
    trackVisit(context);
    const local = await rendered(context, next);
    return harden(local.response, context, true, local.timing);
  }

  const cookie = context.cookies.get(SESSION_COOKIE)?.value;
  let session = cookie ? await unsealSession(cookie) : null;

  if (session && isExpired(session)) {
    const refreshed = await refreshSession(session);
    if (refreshed) {
      session = refreshed;
      context.cookies.set(SESSION_COOKIE, await sealSession(refreshed), {
        httpOnly: true,
        secure: context.url.protocol === 'https:',
        sameSite: 'lax',
        path: '/',
        maxAge: THIRTY_DAYS,
      });
    } else {
      // The refresh token is gone or revoked: signed out, and the stale cookie goes with it.
      session = null;
      context.cookies.delete(SESSION_COOKIE, { path: '/' });
    }
  }

  context.locals.user = session ? { sub: session.sub, username: session.username } : null;
  context.locals.accessToken = session?.accessToken ?? null;
  context.locals.approved = gateEnabled() ? (session?.approved ?? false) : true;

  if (gateEnabled()) {
    const refusal = gateRefusal(
      gateDecision({
        path: context.url.pathname,
        signedIn: session !== null,
        approved: context.locals.approved,
      }),
      context.url,
    );
    if (refusal) return harden(refusal, context, session !== null);
  }
  trackVisit(context);
  const page = await rendered(context, next);
  return harden(page.response, context, session !== null, page.timing);
});
